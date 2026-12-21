import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { fakeSupabase } from "../../../src/test/fake-supabase";
import { RETRY_STEP_RESET } from "../../../src/lib/workflow-step-retry";
import type { McpContext } from "../context";
import { retryStep } from "./retry-step";

const STEP = "00000000-0000-4000-8000-000000000001";
const IDEA = "11111111-1111-4111-8111-111111111111";

function setup(opts: { status?: string; isBot?: boolean; userRow?: unknown; commentError?: boolean } = {}) {
  const status = opts.status ?? "failed";
  const fake = fakeSupabase({
    tables: {
      users: () => ({ data: opts.userRow === undefined ? { is_bot: opts.isBot ?? false, full_name: "Nick" } : opts.userRow, error: null }),
      task_workflow_steps: (c) =>
        c.op === "update"
          ? { data: { id: STEP, task_id: "T1", run_id: "R1", idea_id: IDEA, title: "Build", status: "pending" }, error: null }
          : { data: { id: STEP, task_id: "T1", run_id: "R1", idea_id: IDEA, title: "Build", status, claim_count: 2 }, error: null },
      workflow_runs: () => ({ data: null, error: null }),
      workflow_step_comments: () => (opts.commentError ? { data: null, error: { message: "nope" } } : { data: null, error: null }),
      board_tasks: () => ({ data: null, error: null }),
    },
  });
  const ctx = { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "u1" } as unknown as McpContext;
  return { ctx, fake };
}

describe("retry_step (card 1175)", () => {
  it("resets a failed step exactly as the website Retry does, including claim_count 0", async () => {
    const { ctx, fake } = setup();
    await retryStep(ctx, { step_id: STEP });
    const [update] = fake.writesTo("task_workflow_steps", "update");
    expect(update.payload).toEqual(RETRY_STEP_RESET);
    expect((update.payload as { claim_count: number }).claim_count).toBe(0);
    expect(update.filters).toEqual(expect.arrayContaining([["eq", ["status", "failed"]]]));
  });

  it("puts a failed run back to running, guarded on the run having failed", async () => {
    const { ctx, fake } = setup();
    await retryStep(ctx, { step_id: STEP });
    const [run] = fake.writesTo("workflow_runs", "update");
    expect(run.payload).toEqual({ status: "running" });
    expect(run.filters).toEqual(expect.arrayContaining([["eq", ["status", "failed"]]]));
  });

  it("posts a plain comment on the step naming the person", async () => {
    const { ctx, fake } = setup();
    const res = await retryStep(ctx, { step_id: STEP });
    const [c] = fake.writesTo("workflow_step_comments", "insert");
    expect(c.payload).toMatchObject({ step_id: STEP, idea_id: IDEA, author_id: "u1", type: "comment" });
    expect((c.payload as { content: string }).content).toMatch(/Nick/);
    expect((c.payload as { content: string }).content).toMatch(/Claude/);
    expect(res.comment_posted).toBe(true);
  });

  it("says so when the comment could not be saved", async () => {
    const { ctx } = setup({ commentError: true });
    const res = await retryStep(ctx, { step_id: STEP });
    expect(res.comment_posted).toBe(false);
  });

  it("is refused for an agent connection and writes nothing", async () => {
    const { ctx, fake } = setup({ isBot: true });
    await expect(retryStep(ctx, { step_id: STEP })).rejects.toThrow(/Only humans/);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
  });

  it("is refused when the caller cannot be read", async () => {
    const { ctx, fake } = setup({ userRow: null });
    await expect(retryStep(ctx, { step_id: STEP })).rejects.toThrow();
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
  });

  it("is refused for a step that has not failed", async () => {
    for (const status of ["pending", "in_progress", "completed", "awaiting_approval", "skipped"]) {
      const { ctx, fake } = setup({ status });
      await expect(retryStep(ctx, { step_id: STEP })).rejects.toThrow(/not failed/);
      expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
    }
  });
});

describe("only retry_step can zero the try count over MCP (card 1160, 1175)", () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  it("no MCP file other than retry-step.ts writes claim_count to zero or uses the retry reset", () => {
    const offenders = files
      .filter((f) => f !== "retry-step.ts")
      .filter((f) => {
        const src = readFileSync(join(dir, f), "utf8");
        return /claim_count\s*:\s*0\b/.test(src) || /RETRY_STEP_RESET/.test(src);
      });
    expect(offenders).toEqual([]);
  });
  it("retry-step.ts does use the shared reset", () => {
    expect(readFileSync(join(dir, "retry-step.ts"), "utf8")).toContain("RETRY_STEP_RESET");
  });
});
