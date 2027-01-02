import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { AgentWorkflowStep } from "@/lib/agent-status";
import { fetchAllRows } from "@/lib/db-helpers";
import { logger } from "@/lib/logger";
import { pickCurrentRunKey } from "@/lib/workflow-current-run";

interface StepRow {
  id: string;
  title: string;
  status: AgentWorkflowStep["status"];
  started_at: string | null;
  completed_at: string | null;
  position: number;
  bot_id: string;
  run_id: string | null;
  task: {
    id: string;
    title: string;
    task_number: number;
    workflow_step_completed: number | null;
    workflow_step_total: number | null;
    last_activity_at: string | null;
    idea: { id: string; title: string };
    steps: Array<{ run_id: string | null; created_at: string }> | null;
  };
}

const COLUMNS =
  "id, title, status, started_at, completed_at, position, bot_id, run_id, task:board_tasks!task_workflow_steps_task_id_fkey!inner(id, title, task_number, workflow_step_completed, workflow_step_total, last_activity_at, idea:ideas!board_tasks_idea_id_fkey(id, title), steps:task_workflow_steps!task_workflow_steps_task_id_fkey(run_id, created_at))";

/**
 * The unfinished workflow steps of each agent, for the dashboard's agent list. Only cards that are
 * not archived, and only each card's live run.
 *
 * Nearly all unfinished steps are waiting ones (thousands on a busy account, 60 under way), and the
 * database silently stops at 1,000 rows. So the steps under way are read first, all of them, and
 * waiting steps only for the agents that have nothing under way, the only ones that show them.
 * `failed` says a read went wrong (already logged) and the steps are incomplete.
 */
export async function fetchAgentSteps(
  supabase: SupabaseClient<Database>,
  botIds: string[]
): Promise<{ steps: Map<string, AgentWorkflowStep[]>; failed: boolean }> {
  const byBot = new Map<string, AgentWorkflowStep[]>();
  let failed = false;

  async function load(ids: string[], statuses: AgentWorkflowStep["status"][]) {
    if (ids.length === 0) return;
    const { data, error } = await fetchAllRows((from, to) =>
      supabase
        .from("task_workflow_steps")
        .select(COLUMNS)
        .in("bot_id", ids)
        .in("status", statuses)
        .eq("task.archived", false)
        .order("id")
        .range(from, to)
    );
    if (error) {
      failed = true;
      logger.error("Agent list steps not loaded", { statuses, error: error.message });
    }
    for (const row of (data ?? []) as unknown as StepRow[]) {
      // Skip steps left behind by an earlier run: only the card's live run counts.
      if ((row.run_id ?? null) !== pickCurrentRunKey(row.task.steps ?? [])) continue;
      const list = byBot.get(row.bot_id) ?? [];
      list.push({
        stepId: row.id,
        stepTitle: row.title,
        status: row.status,
        startedAt: row.started_at,
        lastActivityAt: row.task.last_activity_at,
        completedAt: row.completed_at,
        position: row.position,
        taskId: row.task.id,
        taskTitle: row.task.task_number > 0 ? `#${row.task.task_number} ${row.task.title}` : row.task.title,
        ideaId: row.task.idea.id,
        ideaTitle: row.task.idea.title,
        runStepsCompleted: row.task.workflow_step_completed ?? 0,
        runStepsTotal: row.task.workflow_step_total ?? 0,
      });
      byBot.set(row.bot_id, list);
    }
  }

  await load(botIds, ["in_progress", "failed", "awaiting_approval"]);
  await load(botIds.filter((id) => !byBot.has(id)), ["pending"]);
  return { steps: byBot, failed };
}
