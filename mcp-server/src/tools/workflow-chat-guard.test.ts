import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "../../../src/test/fake-supabase";
import type { McpContext } from "../context";

const guard = vi.hoisted(() => vi.fn());
vi.mock("./session-identity", async (orig) => ({ ...(await orig<typeof import("./session-identity")>()), chatHandoverBlocksApproval: guard }));

import { skipStep, updateStep, approveStep } from "./workflows";

const STEP = "00000000-0000-4000-8000-000000000001";
const IDEA = "11111111-1111-4111-8111-111111111111";
const REFUSAL = "Can't approve this step yet: a chat message is never an approval.";

function ctxWith(step: Record<string, unknown>, stepError?: { message: string }) {
  const fake = fakeSupabase({
    tables: {
      task_workflow_steps: () => (stepError ? { data: null, error: stepError } : { data: step, error: null }),
      board_tasks: () => ({ data: null }),
      users: () => ({ data: { is_bot: false }, error: null }),
    },
  });
  return { ctx: { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "u1" } as unknown as McpContext, fake };
}

beforeEach(() => guard.mockReset());

describe("a chat message can never skip or switch off a step that needs the person's OK", () => {
  it("skip_step on a step needing approval is refused while the guard blocks", async () => {
    guard.mockResolvedValue(REFUSAL);
    const { ctx, fake } = ctxWith({ id: STEP, idea_id: IDEA, run_id: null, status: "pending", human_check_required: true });
    await expect(skipStep(ctx, { step_id: STEP })).rejects.toThrow(REFUSAL);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
    expect(guard).toHaveBeenCalledWith(ctx, IDEA, undefined);
  });
  it("skip_step on an ordinary step does not ask the guard", async () => {
    guard.mockResolvedValue(REFUSAL);
    const { ctx } = ctxWith({ id: STEP, idea_id: IDEA, run_id: null, status: "pending", human_check_required: false, task_id: "T1", title: "t", agent_role: null, output: "x", completed_at: "now" });
    await skipStep(ctx, { step_id: STEP });
    expect(guard).not.toHaveBeenCalled();
  });
  it("update_step cannot switch the approval off while the guard blocks", async () => {
    guard.mockResolvedValue(REFUSAL);
    const { ctx, fake } = ctxWith({ id: STEP, idea_id: IDEA, status: "pending", human_check_required: true });
    await expect(updateStep(ctx, { step_id: STEP, human_check_required: false, from_session: "sess" })).rejects.toThrow(REFUSAL);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
    expect(guard).toHaveBeenCalledWith(ctx, IDEA, "sess");
  });
  it("update_step switching approval ON is not guarded", async () => {
    guard.mockResolvedValue(REFUSAL);
    const { ctx } = ctxWith({ id: STEP, idea_id: IDEA, status: "pending", human_check_required: false });
    await updateStep(ctx, { step_id: STEP, human_check_required: true }).catch(() => undefined);
    expect(guard).not.toHaveBeenCalled();
  });
  it("update_step refuses and writes nothing when the read of the step fails", async () => {
    guard.mockResolvedValue(null);
    const { ctx, fake } = ctxWith({}, { message: "boom" });
    await expect(updateStep(ctx, { step_id: STEP, human_check_required: false })).rejects.toThrow(/Couldn't read the step/);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
  });
});

describe("approve_step is held by the same guard", () => {
  it("is refused while the guard blocks: nothing written, the approval notice not closed", async () => {
    guard.mockResolvedValue(REFUSAL);
    const { ctx, fake } = ctxWith({ id: STEP, idea_id: IDEA, task_id: "T1", status: "awaiting_approval", human_check_required: true });
    await expect(approveStep(ctx, { step_id: STEP, from_session: "sess" })).rejects.toThrow(REFUSAL);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
    expect(fake.calls.filter((c) => c.op !== "select" && c.table !== "task_workflow_steps")).toHaveLength(0);
    expect(guard).toHaveBeenCalledWith(ctx, IDEA, "sess");
  });
});
