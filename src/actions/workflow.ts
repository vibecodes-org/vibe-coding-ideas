"use server";

import { createClient } from "@/lib/supabase/server";
import { checkAndCompleteRun } from "@/lib/workflow-helpers";
import { sameRole } from "@/lib/role-matching";
import { logger } from "@/lib/logger";
import { raiseBarAfterWebsiteFinish } from "../../mcp-server/src/tools/session-offers";
import { rematchWorkflowAgentsWithClient } from "./workflow-templates";
import {
  validateTitle,
  validateOptionalDescription,
  validateDeliverables,
  MAX_WORKFLOW_ROLE_LENGTH,
} from "@/lib/validation";
import { MODEL_TIER_VALUES } from "@/lib/constants";
import { isStepEffort, STEP_EFFORT_LEVELS } from "@/lib/platform-model-defaults";

// Both token hashes are cleared wherever a step stops being in progress, as the
// MCP tools do. The work token is also the key for "ran in its own agent"
// reports, so an old one must never come back to life after a web reset + start.
const SPENT_TOKENS = { claim_token_hash: null, work_token_hash: null };
// A reset or retry also wipes the previous attempt's agent report and result.
const CLEARED_OWN_AGENT_REPORT = {
  attested_agent_type: null,
  attested_agent_id: null,
  attested_at: null,
  ran_in_own_agent: null,
};

// ─── Workflow Steps ───

export async function createWorkflowStep(
  taskId: string,
  ideaId: string,
  title: string,
  description?: string | null,
  agentRole?: string | null,
  humanCheckRequired?: boolean
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  // Calculate next position as MAX(position) + 1000
  const { data: existing } = await supabase
    .from("task_workflow_steps")
    .select("position")
    .eq("task_id", taskId)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();

  const nextPosition = (existing?.position ?? 0) + 1000;

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .insert({
      task_id: taskId,
      idea_id: ideaId,
      title,
      description: description ?? null,
      agent_role: agentRole ?? null,
      human_check_required: humanCheckRequired ?? false,
      position: nextPosition,
      status: "pending",
    })
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  return data;
}

export async function updateWorkflowStep(
  stepId: string,
  updates: {
    title?: string;
    description?: string | null;
    agent_role?: string | null;
    human_check_required?: boolean;
    expected_deliverables?: string[];
    bot_id?: string | null;
    model_tier?: string | null;
    effort?: string | null;
  }
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  if (Object.keys(updates).length === 0) {
    throw new Error("No fields to update");
  }

  // Validate inputs
  const patch: Record<string, unknown> = {};
  if (updates.title !== undefined) patch.title = validateTitle(updates.title);
  if (updates.description !== undefined) patch.description = validateOptionalDescription(updates.description);
  if (updates.agent_role !== undefined) {
    if (updates.agent_role !== null) {
      const trimmed = updates.agent_role.trim();
      if (trimmed.length > MAX_WORKFLOW_ROLE_LENGTH) {
        throw new Error(`Agent role must be ${MAX_WORKFLOW_ROLE_LENGTH} characters or less`);
      }
      patch.agent_role = trimmed || null;
    } else {
      patch.agent_role = null;
    }
  }
  if (updates.human_check_required !== undefined) patch.human_check_required = updates.human_check_required;
  if (updates.expected_deliverables !== undefined) patch.expected_deliverables = validateDeliverables(updates.expected_deliverables);
  if (updates.bot_id !== undefined) patch.bot_id = updates.bot_id;
  if (updates.model_tier !== undefined) {
    // Model tier: accept a valid tier or null (Auto); reject anything else.
    if (updates.model_tier !== null && !MODEL_TIER_VALUES.has(updates.model_tier)) {
      throw new Error("Invalid model tier — expected frontier, standard, or cheap");
    }
    patch.model_tier = updates.model_tier;
    // Auto promises no model, so it carries no level of its own.
    if (updates.model_tier === null) patch.effort_override = null;
  }
  if (updates.effort !== undefined) {
    if (updates.effort !== null && !isStepEffort(updates.effort)) {
      throw new Error(`Invalid effort — expected ${STEP_EFFORT_LEVELS.join(", ")}`);
    }
    patch.effort_override = updates.effort;
    // An effort needs a tier: Auto promises no model, so it has no level to adjust.
    if (updates.effort !== null) {
      let resultingTier: string | null | undefined = updates.model_tier;
      if (resultingTier === undefined) {
        const { data: current } = await supabase
          .from("task_workflow_steps")
          .select("model_tier")
          .eq("id", stepId)
          .maybeSingle();
        resultingTier = current?.model_tier ?? null;
      }
      if (resultingTier === null) {
        throw new Error("An effort needs a model tier — set a tier on the step first");
      }
    }
  }

  // A new role makes the stored agent (and how it was matched, even a hand-pick)
  // wrong for the step: drop it and rematch below. An unchanged role keeps it,
  // and so does an agent chosen in this same edit.
  let roleChanged = false;
  if (updates.agent_role !== undefined && updates.bot_id === undefined) {
    const { data: before } = await supabase
      .from("task_workflow_steps")
      .select("agent_role")
      .eq("id", stepId)
      .maybeSingle();
    if (before && !sameRole(before.agent_role, patch.agent_role as string | null)) {
      roleChanged = true;
      patch.bot_id = null;
      patch.match_tier = null;
    }
  }

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update(patch)
    .eq("id", stepId)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Step not found or is no longer pending");

  if (roleChanged && data.agent_role) {
    try {
      await rematchWorkflowAgentsWithClient(supabase, user.id, data.task_id);
    } catch (err) {
      // The role edit is saved; the step just has no agent until a rematch runs.
      logger.warn("updateWorkflowStep: rematch after role change failed", {
        stepId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return data;
}

export async function deleteWorkflowStep(stepId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { error } = await supabase
    .from("task_workflow_steps")
    .delete()
    .eq("id", stepId);

  if (error) throw new Error(error.message);
}

export async function startWorkflowStep(stepId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update({
      status: "in_progress",
      started_at: new Date().toISOString(),
      claimed_by: user.id,
    })
    .eq("id", stepId)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Step is no longer pending — it may have been started by another agent");

  // Update the workflow run's status to 'running' and current_step if this step belongs to a run
  if (data.run_id) {
    await supabase
      .from("workflow_runs")
      .update({
        status: "running",
        current_step: data.step_order ?? undefined,
      })
      .eq("id", data.run_id)
      .in("status", ["pending", "running", "failed"]);
  }

  return data;
}

export async function completeWorkflowStep(stepId: string, output?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  // Fetch the step to determine target status. Identity (bot_id) enforcement
  // lives in the MCP `complete_step` tool, not here — this server action is
  // only called from the UI by humans manually advancing a step. RLS already
  // restricts callers to idea team members.
  const { data: existing } = await supabase
    .from("task_workflow_steps")
    .select("human_check_required, idea_id")
    .eq("id", stepId)
    .single();

  const newStatus =
    existing?.human_check_required ? "awaiting_approval" : "completed";

  // P2c: intentionally no model_used/executed_model/tier_honored here — this is
  // the human UI completion path, not the MCP orchestrator path. UI completions
  // have no self-reported model, so they land in the unknown bucket (NULL) by
  // design, same as any pre-P2c row.
  const updateFields: Record<string, unknown> = {
    status: newStatus,
    completed_at: newStatus === "completed" ? new Date().toISOString() : null,
    ...SPENT_TOKENS,
  };
  if (output !== undefined) updateFields.output = output;

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update(updateFields)
    .eq("id", stepId)
    .eq("status", "in_progress")
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Step is no longer in progress — it may have been modified by another agent");

  // If step belongs to a run, check if all steps in that run are completed
  if (data.run_id && newStatus === "completed") {
    // When that finished the whole workflow, show the next-card bar in the
    // terminal tab that ran the card (card 5f769707). Never fails this action.
    if (await checkAndCompleteRun(supabase, data.run_id)) {
      await raiseBarAfterWebsiteFinish(supabase, user.id, data.task_id);
    }
  }

  return data;
}

export async function skipWorkflowStep(stepId: string, reason?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update({
      status: "skipped" as const,
      completed_at: new Date().toISOString(),
      output: reason ?? "Skipped — not applicable to this task",
    })
    .eq("id", stepId)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Step is no longer pending — it may have been claimed by another agent");

  // Check if all steps in the run are now resolved
  if (data.run_id) {
    // When that finished the whole workflow, show the next-card bar in the
    // terminal tab that ran the card (card 5f769707). Never fails this action.
    if (await checkAndCompleteRun(supabase, data.run_id)) {
      await raiseBarAfterWebsiteFinish(supabase, user.id, data.task_id);
    }
  }

  return data;
}

export async function failWorkflowStep(stepId: string, output?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  // Identity (bot_id) enforcement lives in the MCP `fail_step` tool, not here —
  // this server action is only called from the UI by humans manually failing
  // a step. RLS restricts callers to idea team members.
  //
  // P2c: intentionally no model_used/executed_model/tier_honored here — this is
  // the human UI failure path, not the MCP orchestrator path. UI failures have
  // no self-reported model, so they land in the unknown bucket (NULL) by
  // design, same as any pre-P2c row.
  //
  // This is the plain Fail: the step stays failed and the run stops. Sending a
  // step back for rework is requestStepChanges below.
  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update({
      status: "failed",
      completed_at: new Date().toISOString(),
      output: output ?? null,
      ...SPENT_TOKENS,
    })
    .eq("id", stepId)
    .in("status", ["in_progress", "awaiting_approval"])
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Step is not in a state that can be failed (must be in_progress or awaiting_approval)");

  // Auto-create a failure comment so the output is preserved as a comment
  if (output && data.idea_id) {
    await supabase.from("workflow_step_comments").insert({
      step_id: stepId,
      idea_id: data.idea_id,
      author_id: user.id,
      type: "failure",
      content: output,
    });
  }

  if (data.run_id) {
    await supabase.from("workflow_runs").update({ status: "failed" }).eq("id", data.run_id);
  }

  return data;
}

/**
 * Request Changes on a step: send it back with a note and restart the work.
 *
 * With no target (or the step itself) only this step goes back to pending; with
 * an earlier step as the target, that step and every step from it onward do.
 * The run stays running and the note is the step's sent-back feedback, so the
 * next claim_next_step returns the step with the note in rework_instructions.
 *
 * ORDER MATTERS. The database trigger sync_terminal_session_approval fires the
 * moment the step becomes failed, and that live change is what makes the page
 * tell the waiting session to redo it, so the session can claim a second later.
 * A failed step makes claim_next_step answer workflow_stopped. So everything the
 * claim reads (the note, the history snapshot, the run status) is written
 * BEFORE the step becomes failed, and the step goes failed and straight back to
 * pending in the two last writes. Only one write sits between them; closing that
 * last gap needs a database change (see docs/notes/970f0590.md).
 */
export async function requestStepChanges(stepId: string, note: string, resetToStepId?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const text = note.trim() || "Changes requested";
  const targetId = resetToStepId && resetToStepId !== stepId ? resetToStepId : undefined;

  const { data: current, error: readError } = await supabase
    .from("task_workflow_steps")
    .select("id, run_id, idea_id, status, step_order")
    .eq("id", stepId)
    .maybeSingle();
  if (readError) {
    logger.error("requestStepChanges: could not read the step", { stepId, error: readError.message });
    throw new Error("Could not send the step back. Please try again.");
  }
  if (!current || current.status !== "awaiting_approval") {
    throw new Error("This step is no longer waiting for approval, so it can't be sent back.");
  }

  // Where the reset starts: this step only, or every step from an earlier one.
  let fromOrder: number | null = null;
  if (targetId) {
    if (!current.run_id) throw new Error("Step is not part of a workflow run");
    const { data: target, error: targetError } = await supabase
      .from("task_workflow_steps")
      .select("step_order")
      .eq("id", targetId)
      .eq("run_id", current.run_id)
      .maybeSingle();
    if (targetError) {
      logger.error("requestStepChanges: could not read the restart step", { stepId, error: targetError.message });
      throw new Error("Could not send the step back. Please try again.");
    }
    if (!target) throw new Error("The step to restart from was not found in this workflow");
    fromOrder = target.step_order ?? 0;
  }

  // 1. Everything the next claim reads, while the step is still waiting.
  // Snapshot the outputs about to be wiped (this step's own deliverable too,
  // because the sent-back note replaces it) so the work history survives.
  let snapshot = supabase
    .from("task_workflow_steps")
    .select("id, output, claimed_by")
    .not("output", "is", null);
  snapshot = fromOrder !== null
    ? snapshot.eq("run_id", current.run_id!).gte("step_order", fromOrder)
    : snapshot.eq("id", stepId);
  const { data: withOutput, error: snapError } = await snapshot;
  if (snapError) {
    // The history copy must never stop the send-back.
    logger.warn("requestStepChanges: could not read the old write-ups to save as history", { stepId, error: snapError.message });
  }
  // One row at a time: the database refuses a row whose author is not the
  // person, one of their agents or an agent on the board, and one refused row
  // would reject a whole batch. Try the original author, then the person; if
  // both are refused, carry on without that row's history.
  for (const s of snapError ? [] : (withOutput ?? [])) {
    const row = { step_id: s.id, idea_id: current.idea_id, type: "output" as const, content: s.output! };
    const authors = [...new Set([s.claimed_by, user.id].filter((a): a is string => !!a))];
    let saved = false;
    for (const author_id of authors) {
      const { error } = await supabase.from("workflow_step_comments").insert({ ...row, author_id });
      if (!error) { saved = true; break; }
      logger.warn("requestStepChanges: history row refused", { stepId: s.id, error: error.message });
    }
    if (!saved) logger.warn("requestStepChanges: old write-up not kept as history", { stepId: s.id });
  }

  // The failure comment stays on the step that was rejected when another step
  // is the restart point; the note itself is the sent-back feedback on the
  // step that restarts.
  if (targetId) {
    const { error } = await supabase.from("workflow_step_comments").insert({
      step_id: stepId,
      idea_id: current.idea_id,
      author_id: user.id,
      type: "failure",
      content: text,
    });
    if (error) {
      logger.error("requestStepChanges: could not save the failure note", { stepId, error: error.message });
      throw new Error("Could not save your note, so the step was not sent back. Please try again.");
    }
  }
  const { error: noteError } = await supabase.from("workflow_step_comments").insert({
    step_id: targetId ?? stepId,
    idea_id: current.idea_id,
    author_id: user.id,
    type: "changes_requested",
    content: text,
  });
  if (noteError) {
    logger.error("requestStepChanges: could not save the note", { stepId, error: noteError.message });
    throw new Error("Could not save your note, so the step was not sent back. Please try again.");
  }

  // The run keeps running, but a finished run is never reopened.
  if (current.run_id) {
    const { error } = await supabase
      .from("workflow_runs")
      .update({ status: "running" })
      .eq("id", current.run_id)
      .neq("status", "completed");
    if (error) {
      logger.error("requestStepChanges: could not update the run", { stepId, error: error.message });
      throw new Error("Could not send the step back. Please try again.");
    }
  }

  // 2. The step becomes failed: this is what the terminal trigger reacts to.
  const { data: failed, error: failError } = await supabase
    .from("task_workflow_steps")
    .update({
      status: "failed",
      completed_at: new Date().toISOString(),
      output: text,
      ...SPENT_TOKENS,
    })
    .eq("id", stepId)
    .eq("status", "awaiting_approval")
    .select("*")
    .maybeSingle();
  if (failError) {
    logger.error("requestStepChanges: could not stop the step", { stepId, error: failError.message });
    throw new Error("Could not send the step back. Please try again.");
  }
  if (!failed) throw new Error("This step is no longer waiting for approval, so it can't be sent back.");

  // 3. Straight back to pending: the step alone, or every step from the target.
  let reset = supabase
    .from("task_workflow_steps")
    .update({
      status: "pending",
      output: null,
      started_at: null,
      completed_at: null,
      claimed_by: null,
      claim_token_hash: null, // resets invalidate outstanding claim tokens
      work_token_hash: null, // ...and the work token, which is also the attestation key
      claim_count: 0, // card 1160: a person's own send-back (signed in, on the website) starts the count again
      ...CLEARED_OWN_AGENT_REPORT,
    });
  reset = fromOrder !== null
    ? reset.eq("run_id", current.run_id!).gte("step_order", fromOrder)
    : reset.eq("id", stepId);
  const { error: resetError } = await reset;
  if (resetError) {
    logger.error("requestStepChanges: could not restart the step", { stepId, error: resetError.message });
    throw new Error("The step was sent back but could not restart. Press Retry on the step.");
  }

  return failed;
}

export async function approveWorkflowStep(stepId: string, output?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const updateFields: Record<string, unknown> = {
    status: "completed",
    completed_at: new Date().toISOString(),
    ...SPENT_TOKENS,
  };
  // Only overwrite output if the approver explicitly provides one;
  // otherwise preserve the agent's original deliverable.
  if (output !== undefined) updateFields.output = output;

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update(updateFields)
    .eq("id", stepId)
    .eq("status", "awaiting_approval")
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Step is no longer awaiting approval — it may have been modified concurrently");

  // If step belongs to a run, check if all steps are now completed
  if (data.run_id) {
    // When that finished the whole workflow, show the next-card bar in the
    // terminal tab that ran the card (card 5f769707). Never fails this action.
    if (await checkAndCompleteRun(supabase, data.run_id)) {
      await raiseBarAfterWebsiteFinish(supabase, user.id, data.task_id);
    }
  }

  return data;
}

export async function retryWorkflowStep(stepId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("task_workflow_steps")
    .update({
      status: "pending",
      output: null,
      started_at: null,
      completed_at: null,
      claimed_by: null,
      claim_token_hash: null, // resets invalidate outstanding claim tokens
      work_token_hash: null, // ...and the work token, which is also the attestation key
      ...CLEARED_OWN_AGENT_REPORT,
      claim_count: 0, // card 1160: a person's Retry is what allows another round of tries
    })
    .eq("id", stepId)
    .eq("status", "failed")
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  // Restore the run to 'running' status so it can continue
  if (data.run_id) {
    await supabase
      .from("workflow_runs")
      .update({ status: "running" })
      .eq("id", data.run_id)
      .eq("status", "failed");
  }

  return data;
}

// ─── Workflow Reset & Remove ───

export async function resetWorkflow(runId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  // Reset all steps
  const { error: stepsError } = await supabase
    .from("task_workflow_steps")
    .update({
      status: "pending",
      output: null,
      started_at: null,
      completed_at: null,
      claimed_by: null,
      claim_token_hash: null, // resets invalidate outstanding claim tokens
      work_token_hash: null, // ...and the work token, which is also the attestation key
      ...CLEARED_OWN_AGENT_REPORT,
      claim_count: 0, // card 1160: a person's full reset starts the count again
    })
    .eq("run_id", runId);

  if (stepsError) throw new Error(stepsError.message);

  // Reset run
  const { error: resetError } = await supabase
    .from("workflow_runs")
    .update({
      status: "pending",
      current_step: 0,
      completed_at: null,
    })
    .eq("id", runId);

  if (resetError) throw new Error(resetError.message);
}

export async function removeWorkflow(runId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data: run, error: runError } = await supabase
    .from("workflow_runs")
    .select("task_id")
    .eq("id", runId)
    .maybeSingle();
  if (runError) throw new Error(runError.message);
  if (!run) throw new Error("Workflow not found");

  // Delete every run on the card (not just this one) so an earlier run can't
  // reappear as the current one. Steps cascade via FK ON DELETE CASCADE.
  const { error } = await supabase
    .from("workflow_runs")
    .delete()
    .eq("task_id", run.task_id);

  if (error) throw new Error(error.message);
}

// ─── Step Comments ───

export async function addStepComment(
  stepId: string,
  ideaId: string,
  content: string,
  type: "comment" | "output" | "failure" | "approval" | "changes_requested" = "comment"
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("workflow_step_comments")
    .insert({
      step_id: stepId,
      idea_id: ideaId,
      author_id: user.id,
      type,
      content,
    })
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  return data;
}

export async function deleteStepComment(commentId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { error } = await supabase
    .from("workflow_step_comments")
    .delete()
    .eq("id", commentId);

  if (error) throw new Error(error.message);
}
