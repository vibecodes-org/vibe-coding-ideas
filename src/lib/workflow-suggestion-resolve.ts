import { logger } from "@/lib/logger";

/**
 * Shared marking logic for resolving a workflow suggestion. Used by the board
 * buttons (`src/actions/workflow-suggestions.ts`) and by the MCP tool
 * `resolve_workflow_suggestion`, so both write identical rows.
 * Plain module (no "use server") so `mcp-server/` can import it too.
 */

export type SuggestionDecision = "keep" | "replace" | "remove";
export type ResolvedStatus = "accepted" | "replaced" | "dismissed";

const STATUS_FOR: Record<SuggestionDecision, ResolvedStatus> = {
  keep: "accepted",
  replace: "replaced",
  remove: "dismissed",
};

export function suggestionStatusFor(decision: SuggestionDecision): ResolvedStatus {
  return STATUS_FOR[decision];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/**
 * Claim an open suggestion with a guarded update. Returns true when this call
 * closed it, false when it was already resolved. Throws on a database error.
 */
export async function markSuggestionResolved(
  supabase: Db,
  args: {
    suggestionId: string;
    decision: SuggestionDecision;
    replacementTemplateId?: string;
    resolvedBy: string;
  }
): Promise<boolean> {
  const update: Record<string, unknown> = {
    status: STATUS_FOR[args.decision],
    resolved_at: new Date().toISOString(),
    resolved_by: args.resolvedBy,
  };
  if (args.decision === "replace") {
    update.replacement_template_id = args.replacementTemplateId;
  }
  const { data, error } = await supabase
    .from("workflow_suggestions")
    .update(update)
    .eq("id", args.suggestionId)
    .eq("status", "suggested")
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return !!data;
}

/**
 * Put a suggestion back to open after attaching the workflow failed, so the
 * question doesn't vanish. Never throws; logs on failure.
 */
export async function reopenSuggestion(
  supabase: Db,
  args: { suggestionId: string; fromStatus: ResolvedStatus }
): Promise<void> {
  const { error } = await supabase
    .from("workflow_suggestions")
    .update({
      status: "suggested",
      resolved_at: null,
      resolved_by: null,
      replacement_template_id: null,
    })
    .eq("id", args.suggestionId)
    .eq("status", args.fromStatus)
    .select("id")
    .maybeSingle();
  if (error) {
    logger.error("Workflow suggestion: failed to reopen after apply failure", {
      error: error.message,
      suggestionId: args.suggestionId,
    });
  }
}

/** The card's running workflow, if any (same filter the apply paths use). */
export async function findActiveRun(
  supabase: Db,
  taskId: string
): Promise<{ id: string } | null> {
  const { data, error } = await supabase
    .from("workflow_runs")
    .select("id")
    .eq("task_id", taskId)
    .not("status", "in", '("completed","failed")')
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { id: string } | null) ?? null;
}

export const RUNNING_WORKFLOW_MESSAGE =
  "This card already has a workflow running. Remove that workflow first, or choose Remove.";
