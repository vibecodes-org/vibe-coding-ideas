import { describe, it, expect, vi } from "vitest";
import type { McpContext } from "../context";

vi.mock("../../../src/lib/ai-role-matching", () => ({
  matchRolesWithAiOrFuzzy: vi.fn().mockResolvedValue([]),
}));

import {
  resolveWorkflowSuggestion,
  resolveWorkflowSuggestionSchema,
} from "./workflows";
import { registerTools } from "../register-tools";

const TASK = "11111111-1111-4111-8111-111111111111";
const IDEA = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const SUG = "44444444-4444-4444-8444-444444444444";
const SUG2 = "44444444-4444-4444-8444-444444444445";
const TPL = "55555555-5555-4555-8555-555555555555";
const TPL2 = "66666666-6666-4666-8666-666666666666";

type Op = "select" | "update" | "insert";
interface Call {
  table: string;
  op: Op;
  payload?: Record<string, unknown>;
  eqs: Record<string, unknown>;
}

interface Config {
  isBot?: boolean;
  callerMissing?: boolean;
  open?: Array<Record<string, unknown>>;
  closed?: Array<Record<string, unknown>>;
  activeRun?: boolean;
  tplInIdea?: boolean;
  claimWins?: boolean;
  applyFails?: boolean;
}

function suggestionRow(over: Record<string, unknown> = {}) {
  return {
    id: SUG,
    label_id: null,
    rule_id: null,
    suggested_template_id: TPL,
    recommended_template_id: null,
    source: "agent",
    ai_confidence: null,
    reason: "fits",
    detected_categories: null,
    status: "suggested",
    adjudication_started_at: null,
    ...over,
  };
}

function setup(cfg: Config = {}) {
  const calls: Call[] = [];
  const c: Required<Pick<Config, "open" | "closed">> & Config = {
    open: [suggestionRow()],
    closed: [],
    tplInIdea: true,
    claimWins: true,
    ...cfg,
  };

  const from = (table: string) => {
    const call: Call = { table, op: "select", eqs: {} };
    const result = (op: "maybe" | "list") => {
      calls.push({ ...call, eqs: { ...call.eqs } });
      const none = { data: null, error: null };
      switch (table) {
        case "users":
          return c.callerMissing ? none : { data: { is_bot: !!c.isBot }, error: null };
        case "board_tasks":
          return call.op === "select" ? { data: { id: TASK, idea_id: IDEA, title: "T" }, error: null } : none;
        case "workflow_suggestions":
          if (call.op === "update") {
            if (call.payload?.status === "suggested") return { data: { id: SUG }, error: null }; // reopen
            return c.claimWins ? { data: { id: SUG }, error: null } : none;
          }
          if (op === "list") {
            return { data: call.eqs.status === undefined ? c.closed : c.open, error: null };
          }
          return { data: c.closed[0] ?? null, error: null };
        case "workflow_templates":
          if (op === "list") return { data: [{ id: TPL, name: "Feature Development" }], error: null };
          if (call.eqs.idea_id && !c.tplInIdea) return none;
          return { data: { id: TPL2, name: "Bug Fix", steps: [], idea_id: IDEA, usage_count: 0 }, error: null };
        case "workflow_runs":
          if (call.op === "insert") {
            return c.applyFails
              ? { data: null, error: { message: "insert failed" } }
              : { data: { id: "run-1", task_id: TASK, status: "pending" }, error: null };
          }
          return c.activeRun ? { data: { id: "run-9" }, error: null } : none;
        default:
          return op === "list" ? { data: [], error: null } : none;
      }
    };
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    chain.select = vi.fn(self);
    chain.insert = vi.fn((p: Record<string, unknown>) => {
      call.op = "insert";
      call.payload = p;
      return chain;
    });
    chain.update = vi.fn((p: Record<string, unknown>) => {
      call.op = "update";
      call.payload = p;
      return chain;
    });
    chain.eq = vi.fn((col: string, val: unknown) => {
      call.eqs[col] = val;
      return chain;
    });
    for (const m of ["neq", "gte", "not", "in", "order", "limit", "is"]) chain[m] = vi.fn(self);
    chain.maybeSingle = vi.fn(() => Promise.resolve(result("maybe")));
    chain.single = vi.fn(() => Promise.resolve(result("maybe")));
    chain.then = (resolve: (v: unknown) => void) => Promise.resolve(result("list")).then(resolve);
    return chain;
  };

  const ctx = { supabase: { from }, userId: USER } as unknown as McpContext;
  return { ctx, calls };
}

const updatesTo = (calls: Call[], table: string) =>
  calls.filter((x) => x.table === table && x.op === "update");

describe("resolveWorkflowSuggestion", () => {
  it("keep: claims the suggestion as accepted and attaches the suggested workflow", async () => {
    const { ctx, calls } = setup({});
    const res = (await resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "keep" })) as Record<string, unknown>;

    expect(res.status).toBe("accepted");
    const claim = updatesTo(calls, "workflow_suggestions")[0];
    expect(claim.payload).toMatchObject({ status: "accepted", resolved_by: USER });
    expect(claim.payload?.resolved_at).toBeTruthy();
    const runInsert = calls.find((x) => x.table === "workflow_runs" && x.op === "insert");
    expect(runInsert?.payload).toMatchObject({ task_id: TASK, template_id: TPL });
  });

  it("replace: records the replacement and attaches it, not the suggested one", async () => {
    const { ctx, calls } = setup({});
    const res = (await resolveWorkflowSuggestion(ctx, {
      task_id: TASK,
      decision: "replace",
      replacement_template_id: TPL2,
    })) as Record<string, unknown>;

    expect(res.status).toBe("replaced");
    expect(updatesTo(calls, "workflow_suggestions")[0].payload).toMatchObject({
      status: "replaced",
      replacement_template_id: TPL2,
    });
    const runInsert = calls.find((x) => x.table === "workflow_runs" && x.op === "insert");
    expect(runInsert?.payload).toMatchObject({ template_id: TPL2 });
  });

  it("remove: dismisses and attaches nothing", async () => {
    const { ctx, calls } = setup({});
    const res = (await resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "remove" })) as Record<string, unknown>;

    expect(res.status).toBe("dismissed");
    expect(updatesTo(calls, "workflow_suggestions")[0].payload).toMatchObject({ status: "dismissed" });
    expect(updatesTo(calls, "workflow_suggestions")[0].payload).not.toHaveProperty("replacement_template_id");
    expect(calls.some((x) => x.table === "workflow_runs" && x.op === "insert")).toBe(false);
  });

  it("refuses a bot caller and changes nothing", async () => {
    const { ctx, calls } = setup({ isBot: true });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "remove" })).rejects.toThrow(
      /Only humans can resolve workflow suggestions/
    );
    expect(updatesTo(calls, "workflow_suggestions")).toHaveLength(0);
  });

  it("fails closed when the caller's row can't be found", async () => {
    const { ctx, calls } = setup({ callerMissing: true });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "remove" })).rejects.toThrow(
      /Only humans/
    );
    expect(updatesTo(calls, "workflow_suggestions")).toHaveLength(0);
  });

  it("replace without a template is refused; keep/remove with one is refused", async () => {
    const a = setup({});
    await expect(resolveWorkflowSuggestion(a.ctx, { task_id: TASK, decision: "replace" })).rejects.toThrow(
      /replacement_template_id is required/
    );
    const b = setup({});
    await expect(
      resolveWorkflowSuggestion(b.ctx, { task_id: TASK, decision: "keep", replacement_template_id: TPL2 })
    ).rejects.toThrow(/only allowed when decision is replace/);
    expect(updatesTo(a.calls, "workflow_suggestions")).toHaveLength(0);
    expect(updatesTo(b.calls, "workflow_suggestions")).toHaveLength(0);
  });

  it("refuses a replacement template from another board", async () => {
    const { ctx, calls } = setup({ tplInIdea: false });
    await expect(
      resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "replace", replacement_template_id: TPL2 })
    ).rejects.toThrow(/isn't available for this idea/);
    expect(updatesTo(calls, "workflow_suggestions")).toHaveLength(0);
  });

  it("no open suggestion: names the earlier outcome", async () => {
    const { ctx } = setup({ open: [], closed: [{ status: "dismissed", resolved_at: "2026-12-04T09:51:00Z" }] });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "keep" })).rejects.toThrow(
      /already removed on 2026-12-04/
    );
  });

  it("no suggestion ever: says there is none", async () => {
    const { ctx } = setup({ open: [] });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "keep" })).rejects.toThrow(
      /no open suggestion/
    );
  });

  it("two open suggestions and no id: refuses and lists both", async () => {
    const { ctx, calls } = setup({ open: [suggestionRow(), suggestionRow({ id: SUG2, source: "ai" })] });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "remove" })).rejects.toThrow(
      new RegExp(`${SUG}.*Feature Development.*${SUG2}`)
    );
    expect(updatesTo(calls, "workflow_suggestions")).toHaveLength(0);
  });

  it("AI fit check still running: returns pending and changes nothing", async () => {
    const { ctx, calls } = setup({
      open: [suggestionRow({ adjudication_started_at: new Date().toISOString() })],
    });
    const res = (await resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "keep" })) as Record<string, unknown>;
    expect(res.adjudication_pending).toBe(true);
    expect(res.retry_after_seconds).toBe(10);
    expect(updatesTo(calls, "workflow_suggestions")).toHaveLength(0);
  });

  it("running workflow: keep and replace are refused with the suggestion left open; remove still works", async () => {
    const keep = setup({ activeRun: true });
    await expect(resolveWorkflowSuggestion(keep.ctx, { task_id: TASK, decision: "keep" })).rejects.toThrow(
      /already has a workflow running/
    );
    expect(updatesTo(keep.calls, "workflow_suggestions")).toHaveLength(0);

    const rep = setup({ activeRun: true });
    await expect(
      resolveWorkflowSuggestion(rep.ctx, { task_id: TASK, decision: "replace", replacement_template_id: TPL2 })
    ).rejects.toThrow(/already has a workflow running/);
    expect(updatesTo(rep.calls, "workflow_suggestions")).toHaveLength(0);

    const rem = setup({ activeRun: true });
    const res = (await resolveWorkflowSuggestion(rem.ctx, { task_id: TASK, decision: "remove" })) as Record<string, unknown>;
    expect(res.status).toBe("dismissed");
  });

  it("lost race: says already resolved and attaches nothing", async () => {
    const { ctx, calls } = setup({ claimWins: false });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "keep" })).rejects.toThrow(
      /already been resolved/
    );
    expect(calls.some((x) => x.table === "workflow_runs" && x.op === "insert")).toBe(false);
  });

  it("attach fails: the suggestion is put back to open and the error is returned", async () => {
    const { ctx, calls } = setup({ applyFails: true });
    await expect(resolveWorkflowSuggestion(ctx, { task_id: TASK, decision: "keep" })).rejects.toThrow(
      /Nothing was attached; the suggestion is still open/
    );
    const reopen = updatesTo(calls, "workflow_suggestions").find((x) => x.payload?.status === "suggested");
    expect(reopen?.payload).toMatchObject({ resolved_at: null, resolved_by: null, replacement_template_id: null });
    expect(reopen?.eqs.status).toBe("accepted");
  });
});

describe("resolve_workflow_suggestion registration", () => {
  it("is registered with a HUMAN-ONLY description", () => {
    const registered: Record<string, { description?: string }> = {};
    const server = {
      registerTool: vi.fn((name: string, config: { description?: string }) => {
        registered[name] = config;
      }),
    };
    registerTools(server as never, vi.fn());
    expect(registered.resolve_workflow_suggestion.description).toMatch(/^HUMAN-ONLY/);
  });

  it("schema requires a uuid task id and a known decision", () => {
    expect(resolveWorkflowSuggestionSchema.safeParse({ task_id: TASK, decision: "maybe" }).success).toBe(false);
    expect(resolveWorkflowSuggestionSchema.safeParse({ task_id: TASK, decision: "keep" }).success).toBe(true);
  });
});
