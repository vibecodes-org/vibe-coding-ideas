import { logger } from "../../../src/lib/logger";
import type { McpContext } from "../context";
import { verifyCallingSession } from "./session-identity";

// --- "Waiting for your approval" bar (card 688) ---
//
// When a step reaches a human approval gate, the board raises a bar under the
// terminal tab that ran it, so the user can open the step, read it in full and
// approve it from there. Only for an in-browser session that proved its own tab
// on the finishing call (from_session, which the Mac helper fills in); nothing
// is shown without that proof. Never throws, never logs titles or the session
// value. Without migration 00221 every call here fails quietly (logged).

export const APPROVAL_SHOWN_SENTENCE =
  "The board has shown a 'Waiting for your approval' bar under your terminal tab: tell the user they can open it there to review and approve, or say approve here.";

type ApprovalStep = { id: string; task_id: string; idea_id: string; title: string };

export async function raiseApprovalNotice(
  ctx: McpContext,
  step: ApprovalStep,
  fromSession: string | undefined
): Promise<{ shown: boolean }> {
  if (!fromSession) return { shown: false };
  try {
    const caller = await verifyCallingSession(ctx, fromSession);
    if (!caller.ok) return { shown: false };
    const { owner, sender } = caller;
    if (sender.idea_id !== step.idea_id) return { shown: false };

    const { data: task, error: taskError } = await ctx.supabase
      .from("board_tasks")
      .select("id, title, task_number, idea_id")
      .eq("id", step.task_id)
      .maybeSingle();
    if (taskError) throw new Error(taskError.message);
    if (!task || task.idea_id !== step.idea_id) return { shown: false };

    const now = new Date().toISOString();
    const { error } = await ctx.supabase.from("terminal_session_approvals").upsert(
      {
        step_id: step.id,
        sid: sender.sid,
        user_id: owner,
        idea_id: step.idea_id,
        task_id: task.id,
        task_number: task.task_number ?? null,
        card_title: task.title,
        step_title: step.title,
        status: "waiting",
        updated_at: now,
      },
      { onConflict: "step_id,user_id" }
    );
    if (error) throw new Error(error.message);
    logger.info("Approval notice raised", { userId: owner });
    return { shown: true };
  } catch (err) {
    logger.error("Session approvals: couldn't raise the notice", {
      stepId: step.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return { shown: false };
  }
}

/**
 * The step was answered from the terminal (approve_step, or a rejection by the
 * session): close the bar BEFORE the step changes, so the trigger (which only
 * touches 'waiting' rows) never turns it into "Approved" for a moment.
 */
export async function closeApprovalNotice(ctx: McpContext, stepId: string): Promise<void> {
  try {
    const { error } = await ctx.supabase
      .from("terminal_session_approvals")
      .update({ status: "done", updated_at: new Date().toISOString() })
      .eq("step_id", stepId)
      .eq("status", "waiting");
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.warn("Session approvals: couldn't close the notice", {
      stepId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
