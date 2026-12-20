import { describe, it, expect, vi, beforeEach } from "vitest";

// A small recording fake: every write is logged in the order it happens, with
// its table, payload and filters, so the tests can check the ORDER of events.
type Op = { table: string; kind: "select" | "insert" | "update"; payload?: Record<string, unknown>; filters: [string, string, unknown][]; selected?: boolean };
let ops: Op[] = [];
// Return an error for a write, like the real database refusing it. Null = no error.
let failWhen: (op: Op) => { message: string } | null = () => null;
let runs: Record<string, { id: string; status: string }>;
let steps: Record<string, { id: string; run_id: string; idea_id: string; status: string; step_order: number; output: string | null; claimed_by: string | null; claim_count?: number }>;

function builder(table: string) {
  const op: Op = { table, kind: "select", filters: [] };
  const run = () => {
    ops.push(op);
    const error = op.kind === "select" ? null : failWhen(op);
    if (error) return { data: null, error };
    if (table === "workflow_runs" && op.kind === "update") {
      const hit = Object.values(runs).filter((r) => op.filters.every(([k, f, v]) => (f === "eq" ? (r as Record<string, unknown>)[k] === v : (r as Record<string, unknown>)[k] !== v)));
      for (const r of hit) Object.assign(runs[r.id], op.payload);
      return { data: op.selected ? hit : null, error: null };
    }
    const matches = Object.values(steps).filter((s) =>
      op.filters.every(([k, f, v]) => {
        const val = (s as Record<string, unknown>)[k];
        if (f === "eq") return val === v;
        if (f === "gte") return (val as number) >= (v as number);
        if (f === "in") return (v as unknown[]).includes(val);
        if (f === "not") return val !== null;
        if (f === "neq") return val !== v;
        return true;
      })
    );
    if (table === "task_workflow_steps" && op.kind === "update") {
      for (const m of matches) Object.assign(steps[m.id], op.payload);
    }
    // Like the real client: a write returns rows only when .select() was chained.
    if (op.kind !== "select" && !op.selected) return { data: null, error: null };
    return { data: table === "task_workflow_steps" ? matches : [], error: null };
  };
  const b: Record<string, unknown> = {
    select: () => { op.selected = true; return b; },
    insert: (p: Record<string, unknown>) => { op.kind = "insert"; op.payload = p; return b; },
    update: (p: Record<string, unknown>) => { op.kind = "update"; op.payload = p; return b; },
    eq: (k: string, v: unknown) => { op.filters.push([k, "eq", v]); return b; },
    neq: (k: string, v: unknown) => { op.filters.push([k, "neq", v]); return b; },
    in: (k: string, v: unknown) => { op.filters.push([k, "in", v]); return b; },
    gte: (k: string, v: unknown) => { op.filters.push([k, "gte", v]); return b; },
    not: (k: string) => { op.filters.push([k, "not", null]); return b; },
    maybeSingle: () => { const r = run(); return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : null, error: r.error }); },
    then: (res: (v: unknown) => void) => res(run()),
  };
  return b;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: (t: string) => builder(t),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "owner" } } }) },
  }),
}));
vi.mock("@/lib/workflow-helpers", () => ({ checkAndCompleteRun: vi.fn() }));
vi.mock("../../mcp-server/src/tools/session-offers", () => ({ raiseBarAfterWebsiteFinish: vi.fn() }));
vi.mock("./workflow-templates", () => ({ rematchWorkflowAgentsWithClient: vi.fn() }));

import { requestStepChanges, failWorkflowStep } from "./workflow";

const mk = (id: string, order: number, status: string, output: string | null = null, claimed_by: string | null = null) => ({
  id, run_id: "run", idea_id: "idea", status, step_order: order, output, claimed_by,
});
const stepWrites = () => ops.filter((o) => o.table === "task_workflow_steps" && o.kind === "update");
const idx = (pred: (o: Op) => boolean) => ops.findIndex(pred);
const failedIdx = () => idx((o) => o.table === "task_workflow_steps" && o.payload?.status === "failed");
const pendingIdx = () => idx((o) => o.table === "task_workflow_steps" && o.payload?.status === "pending");

beforeEach(() => {
  ops = [];
  failWhen = () => null;
  runs = { run: { id: "run", status: "running" } };
  steps = {
    s1: mk("s1", 1, "completed", "plan"),
    s2: mk("s2", 2, "awaiting_approval", "build output"),
    s3: mk("s3", 3, "pending"),
  };
});

describe("requestStepChanges - the try count (card 1160)", () => {
  it("a person's send-back on the website sets the step's count back to 0", async () => {
    steps.s2.claim_count = 3;
    await requestStepChanges("s2", "fix the button");
    expect(ops[pendingIdx()].payload).toMatchObject({ claim_count: 0 });
    expect(steps.s2.claim_count).toBe(0);
  });

  it("sending back to an earlier step zeroes every step that restarts, and only those", async () => {
    steps.s1.claim_count = 2;
    steps.s2.claim_count = 3;
    await requestStepChanges("s2", "redo the plan", "s1");
    expect(steps.s1.claim_count).toBe(0);
    expect(steps.s2.claim_count).toBe(0);
  });
});

describe("requestStepChanges - this step only", () => {
  it("puts the same step back to pending, leaves the others, keeps the run running", async () => {
    await requestStepChanges("s2", "fix the button");
    expect(steps.s2.status).toBe("pending");
    expect(steps.s2.output).toBeNull();
    expect(steps.s1.status).toBe("completed");
    expect(steps.s1.output).toBe("plan");
    expect(steps.s3.status).toBe("pending");
    const run = ops.find((o) => o.table === "workflow_runs");
    expect(run?.payload).toEqual({ status: "running" });
    // the restart clears both claim tokens, like every other reset
    expect(ops[pendingIdx()].payload).toMatchObject({ claim_token_hash: null, work_token_hash: null, ran_in_own_agent: null });
  });

  it("records the note as sent-back feedback on that step, and saves its old output", async () => {
    await requestStepChanges("s2", "  fix the button ");
    const comments = ops.filter((o) => o.table === "workflow_step_comments" && o.kind === "insert");
    const note = comments.find((c) => (c.payload as { type: string }).type === "changes_requested");
    expect(note?.payload).toMatchObject({ step_id: "s2", content: "fix the button" });
    expect(comments.some((c) => (c.payload as { type: string }).type === "failure")).toBe(false);
    const saved = comments.flatMap((c) => (Array.isArray(c.payload) ? c.payload : [c.payload]));
    expect(saved).toContainEqual(expect.objectContaining({ step_id: "s2", type: "output", content: "build output" }));
  });

  it("works on a first step (no earlier step to pick)", async () => {
    steps = { s1: mk("s1", 1, "awaiting_approval", "first"), s2: mk("s2", 2, "pending") };
    await requestStepChanges("s1", "again");
    expect(steps.s1.status).toBe("pending");
    expect(steps.s2.status).toBe("pending");
  });

  it("uses a default note when none is typed", async () => {
    await requestStepChanges("s2", "   ");
    const note = ops.find((o) => (o.payload as { type?: string })?.type === "changes_requested");
    expect(note?.payload).toMatchObject({ content: "Changes requested" });
  });
});

describe("requestStepChanges - an earlier step picked", () => {
  it("resets that step and every step after it, with the note on the picked step", async () => {
    steps.s3 = mk("s3", 3, "pending");
    await requestStepChanges("s2", "plan was wrong", "s1");
    expect(steps.s1.status).toBe("pending");
    expect(steps.s1.output).toBeNull();
    expect(steps.s2.status).toBe("pending");
    const comments = ops.filter((o) => o.table === "workflow_step_comments" && o.kind === "insert");
    expect(comments.find((c) => (c.payload as { type: string }).type === "changes_requested")?.payload)
      .toMatchObject({ step_id: "s1", content: "plan was wrong" });
    expect(comments.find((c) => (c.payload as { type: string }).type === "failure")?.payload)
      .toMatchObject({ step_id: "s2" });
    expect(ops.find((o) => o.table === "workflow_runs")?.payload).toEqual({ status: "running" });
  });

  it("refuses a target that is not in this run, before writing anything", async () => {
    await expect(requestStepChanges("s2", "x", "nope")).rejects.toThrow(/not found/);
    expect(ops.filter((o) => o.kind !== "select")).toHaveLength(0);
  });
});

describe("requestStepChanges - order of events (the waiting session claims about a second after the step fails)", () => {
  it.each([
    ["this step only", undefined],
    ["an earlier step picked", "s1"],
  ])("%s: note, snapshot and run status are written before the step fails; pending is the very next step write", async (_n, target) => {
    await requestStepChanges("s2", "redo", target);
    const failed = failedIdx();
    const pending = pendingIdx();
    expect(failed).toBeGreaterThan(-1);
    expect(pending).toBeGreaterThan(failed);
    // nothing but the failed write and the pending write touch steps after the checks
    const before = ops.slice(0, failed);
    expect(before.some((o) => (o.payload as { type?: string })?.type === "changes_requested")).toBe(true);
    expect(before.some((o) => o.table === "workflow_runs" && o.payload?.status === "running")).toBe(true);
    // between failed and pending there is no other write at all
    expect(ops.slice(failed + 1, pending).filter((o) => o.kind !== "select")).toHaveLength(0);
    // nothing is written after the step is back to pending
    expect(ops.slice(pending + 1).filter((o) => o.kind !== "select")).toHaveLength(0);
  });
});

describe("requestStepChanges - failures and late presses", () => {
  const historyRows = () => ops.filter((o) => o.table === "workflow_step_comments" && o.kind === "insert" && (o.payload as { type: string }).type === "output");

  it("keeps going when the database refuses the history row for the original author; retries as the person", async () => {
    steps.s2 = mk("s2", 2, "awaiting_approval", "build output", "gone-agent");
    failWhen = (o) => (o.table === "workflow_step_comments" && (o.payload as { author_id?: string }).author_id === "gone-agent" ? { message: "new row violates row-level security policy" } : null);
    await requestStepChanges("s2", "fix it");
    expect(steps.s2.status).toBe("pending");
    const saved = historyRows().filter((o) => (o.payload as { author_id: string }).author_id === "owner");
    expect(saved).toHaveLength(1);
  });

  it("still sends back when every history attempt is refused, and one refused row does not lose the others", async () => {
    steps.s1 = mk("s1", 1, "completed", "plan", "agent-a");
    steps.s2 = mk("s2", 2, "awaiting_approval", "build output", "agent-b");
    failWhen = (o) => (o.table === "workflow_step_comments" && (o.payload as { type?: string }).type === "output" && (o.payload as { step_id: string }).step_id === "s1" ? { message: "refused" } : null);
    await requestStepChanges("s2", "redo all", "s1");
    expect(steps.s1.status).toBe("pending");
    expect(steps.s2.status).toBe("pending");
    const kept = historyRows().filter((o) => (o.payload as { step_id: string }).step_id === "s2");
    expect(kept.length).toBeGreaterThan(0);
  });

  it("throws a plain message, and changes nothing on the step, when the note itself can't be saved", async () => {
    failWhen = (o) => (o.table === "workflow_step_comments" && (o.payload as { type?: string }).type === "changes_requested" ? { message: "new row violates row-level security policy" } : null);
    await expect(requestStepChanges("s2", "fix")).rejects.toThrow(/Could not save your note/);
    await expect(requestStepChanges("s2", "fix")).rejects.not.toThrow(/row-level/);
    expect(steps.s2.status).toBe("awaiting_approval");
    expect(stepWrites()).toHaveLength(0);
  });

  it("a late second press does nothing: the step is already pending, so nothing is written", async () => {
    await requestStepChanges("s2", "first");
    ops = [];
    await expect(requestStepChanges("s2", "second")).rejects.toThrow(/no longer waiting for approval/);
    expect(ops.filter((o) => o.kind !== "select")).toHaveLength(0);
  });

  it("refuses a step that is in progress (a session's new claim)", async () => {
    steps.s2.status = "in_progress";
    await expect(requestStepChanges("s2", "x")).rejects.toThrow(/no longer waiting/);
    expect(steps.s2.status).toBe("in_progress");
  });

  it("the failed write itself only matches a step still awaiting approval", async () => {
    await requestStepChanges("s2", "x");
    const failed = ops[failedIdx()];
    expect(failed.filters).toContainEqual(["status", "eq", "awaiting_approval"]);
  });

  it("never reopens a completed run", async () => {
    runs.run.status = "completed";
    await requestStepChanges("s2", "x");
    expect(runs.run.status).toBe("completed");
  });

  it("puts a failed run back to running", async () => {
    runs.run.status = "failed";
    await requestStepChanges("s2", "x");
    expect(runs.run.status).toBe("running");
  });
});

describe("plain Fail still stops the run", () => {
  it("leaves the step failed and marks the run failed", async () => {
    await failWorkflowStep("s2", "broken");
    expect(steps.s2.status).toBe("failed");
    expect(pendingIdx()).toBe(-1);
    expect(ops.find((o) => o.table === "workflow_runs")?.payload).toEqual({ status: "failed" });
    expect(stepWrites()).toHaveLength(1);
  });
});
