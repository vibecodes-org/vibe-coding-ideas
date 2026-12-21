import { z } from "zod";
import { logger } from "../../../src/lib/logger";
import { RETRY_STEP_RESET } from "../../../src/lib/workflow-step-retry";
import type { McpContext } from "../context";

// --- Retry Step (card 1175) ---
// The MCP twin of the website's Retry button. Card 1160's hard stop marks a step
// failed once it has used its tries; the person used to have to open the card and
// press Retry. Now they can say "retry it" in chat. Both paths write the same
// fields (RETRY_STEP_RESET). This is the ONLY MCP code that zeroes claim_count;
// a test pins that.

export const retryStepSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID (must be in failed status)"),
});

export async function retryStep(ctx: McpContext, params: z.infer<typeof retryStepSchema>) {
  // Human-only, like approve_step. Fails closed if the caller's row can't be read.
  const { data: caller } = await ctx.supabase
    .from("users")
    .select("is_bot, full_name")
    .eq("id", ctx.userId)
    .maybeSingle();
  if (!caller) throw new Error("Couldn't check who is calling, so the step was not retried. Try again.");
  if (caller.is_bot) {
    throw new Error(
      "Only humans can retry a stopped workflow step. This connection is authenticated as an agent " +
        "(a stdio install configured with VIBECODES_BOT_ID). Ask the human to press Retry on the step on the " +
        "card, or run retry_step from a connection authenticated as the human account. " +
        "Do NOT retry without explicit human instruction."
    );
  }

  const { data: step, error: fetchError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, task_id, run_id, idea_id, title, status")
    .eq("id", params.step_id)
    .maybeSingle();
  if (fetchError) throw new Error(`Couldn't read the step: ${fetchError.message}`);
  if (!step) throw new Error(`Step not found: ${params.step_id}`);
  if (step.status !== "failed") {
    throw new Error(`Step has not failed (current status: ${step.status}). Only a failed or stopped step can be retried.`);
  }

  const { data: updated, error: updateError } = await ctx.supabase
    .from("task_workflow_steps")
    .update({ ...RETRY_STEP_RESET })
    .eq("id", params.step_id)
    .eq("status", "failed")
    .select("id, task_id, run_id, idea_id, title, status")
    .maybeSingle();
  if (updateError) throw new Error(`Failed to retry step: ${updateError.message}`);
  if (!updated) throw new Error("Step is no longer failed: it may have been changed at the same moment. Check it and try again.");

  // Put the run back to running so the workflow can carry on (same guard as the website).
  if (updated.run_id) {
    const { error: runError } = await ctx.supabase
      .from("workflow_runs")
      .update({ status: "running" })
      .eq("id", updated.run_id)
      .eq("status", "failed");
    if (runError) logger.warn("retry_step: could not put the run back to running", { stepId: params.step_id, error: runError.message });
  }

  // Say on the card that this was done from chat, and by whom.
  let commentPosted = false;
  if (updated.idea_id) {
    const who = caller.full_name?.trim() || "the signed-in person";
    const { error: commentError } = await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: updated.idea_id,
      author_id: ctx.userId,
      type: "comment",
      content: `Restarted on ${who}'s say-so through Claude (the retry_step tool, the same as pressing Retry). The step has a fresh set of tries.`,
    });
    if (commentError) {
      logger.warn("retry_step: could not post the restart comment", { stepId: params.step_id, error: commentError.message });
    } else {
      commentPosted = true;
    }
  }

  await ctx.supabase.from("board_tasks").update({ updated_at: new Date().toISOString() }).eq("id", updated.task_id);

  return {
    step: { id: updated.id, title: updated.title, status: updated.status },
    claim_count: 0,
    comment_posted: commentPosted,
    ...(commentPosted ? {} : { warning: "The step was restarted, but the note on the card could not be saved. Tell the person." }),
    instruction: "The step is back to pending with a fresh set of tries. Carry on with claim_next_step for this task.",
  };
}
