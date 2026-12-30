import { describe, it, expect, vi } from "vitest";
import { fakeSupabase } from "../../../src/test/fake-supabase";
import type { McpContext } from "../context";

vi.mock("../../../src/lib/terminal/session-reap", () => ({ reapExpiredSessions: vi.fn() }));

import { skipStep, updateStep, approveStep } from "./workflows";
import { CHAT_APPROVAL_UNKNOWN_CALLER } from "./session-identity";

// The real guard, no stand-in: a resumed conversation (old session ended with an unanswered chat
// message, new session open, same tool and conversation) must not get a step's OK past it, whichever
// tool it uses and however little it says about who it is.
const STEP = "00000000-0000-4000-8000-000000000001";
const IDEA = "11111111-1111-4111-8111-111111111111";

function resumedCtx(status = "awaiting_approval") {
  const fake = fakeSupabase({
    tables: {
      task_workflow_steps: () => ({ data: { id: STEP, idea_id: IDEA, run_id: null, task_id: "T1", status, human_check_required: true }, error: null }),
      users: () => ({ data: { is_bot: false }, error: null }),
      board_tasks: () => ({ data: null }),
      team_chat_handovers: () => ({ data: [{ target_sid: "old" }] }),
      terminal_sessions: (call) => {
        const inCol = call.filters.find(([k]) => k === "in")?.[1] as unknown[] | undefined;
        if (inCol) return { data: [{ sid: "old", agent: "codex", chat_conversation_id: "c1" }, { sid: "new", agent: "codex", chat_conversation_id: "c1" }] };
        return { data: [{ sid: "new", agent: "codex", idea_id: IDEA, expires_at: "2099-01-01T00:00:00Z", e2ee_session_key: null }] };
      },
    },
  });
  return { ctx: { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "u1" } as unknown as McpContext, fake };
}

describe("a resumed agent that does not say who it is cannot get a step's OK past the block", () => {
  it("update_step switching the OK off is refused", async () => {
    const { ctx, fake } = resumedCtx();
    await expect(updateStep(ctx, { step_id: STEP, human_check_required: false })).rejects.toThrow(CHAT_APPROVAL_UNKNOWN_CALLER);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
  });
  it("approve_step without its session value is refused", async () => {
    const { ctx, fake } = resumedCtx();
    await expect(approveStep(ctx, { step_id: STEP })).rejects.toThrow(CHAT_APPROVAL_UNKNOWN_CALLER);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
  });
  it("skip_step without its session value is refused", async () => {
    const { ctx, fake } = resumedCtx("pending");
    await expect(skipStep(ctx, { step_id: STEP })).rejects.toThrow(CHAT_APPROVAL_UNKNOWN_CALLER);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
  });
});
