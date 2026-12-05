import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { writeStarterTasks } from "@/lib/starter-tasks-run";
import { StarterTaskError, type StarterErrorCode } from "@/lib/starter-tasks";
import type { Database } from "@/types/database";

function errorCodeOf(err: unknown): StarterErrorCode {
  if (err instanceof StarterTaskError) return err.code;
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "timeout";
  }
  return "error";
}

/**
 * The background part of a starter-tasks run. Never throws: whatever happens, the
 * run row ends up 'done' or 'failed' (unless the process is killed, which the
 * five-minute lost-run rule covers).
 *
 * `getSupabase` makes the signed-in client (the task and workflow code runs under normal
 * row rules); `admin` is the service-role client that writes the status row.
 */
export async function runStarterTasksJob(
  getSupabase: () => Promise<SupabaseClient<Database>>,
  admin: SupabaseClient<Database>,
  args: { userId: string; ideaId: string; attempt: number }
): Promise<void> {
  const { userId, ideaId, attempt } = args;
  let outcome: { status: "done"; count: number } | { status: "failed"; code: StarterErrorCode };
  try {
    const supabase = await getSupabase();
    const { count } = await writeStarterTasks(supabase, userId, ideaId);
    outcome = { status: "done", count };
  } catch (err) {
    const code = errorCodeOf(err);
    logger.error("Starter tasks run failed", {
      ideaId,
      attempt,
      code,
      error: err instanceof Error ? err.message : String(err),
    });
    outcome = { status: "failed", code };
  }

  try {
    const { error } = await admin.rpc("finish_starter_task_run", {
      p_idea_id: ideaId,
      p_attempt: attempt,
      p_status: outcome.status,
      p_task_count: outcome.status === "done" ? outcome.count : null,
      p_error: outcome.status === "failed" ? outcome.code : null,
    });
    if (error) {
      logger.error("Starter tasks run: could not record the outcome", {
        ideaId,
        attempt,
        error: error.message,
      });
    }
  } catch (err) {
    logger.error("Starter tasks run: could not record the outcome", {
      ideaId,
      attempt,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
