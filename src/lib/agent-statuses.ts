import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { getAgentStatus, type AgentFallbackTask, type AgentStatus } from "@/lib/agent-status";
import { fetchAgentSteps } from "@/lib/agent-steps";
import { logger } from "@/lib/logger";

// What each agent is doing, for the dashboard's agent list. The page works it out when it is made
// and the list works it out again when you come back to it, so both use the pieces here.

export interface AssignedTaskRow {
  id: string;
  title: string;
  task_number: number;
  assignee_id: string;
  updated_at: string;
  column: { title: string; is_done_column: boolean };
  idea: { id: string; title: string };
}

/** The cards assigned to these agents that are not archived, newest change first. */
export async function fetchAssignedTasks(supabase: SupabaseClient<Database>, botIds: string[]) {
  const { data, error } = await supabase
    .from("board_tasks")
    .select(
      "id, title, task_number, assignee_id, updated_at, column:board_columns!board_tasks_column_id_fkey(title, is_done_column), idea:ideas!board_tasks_idea_id_fkey(id, title)"
    )
    .in("assignee_id", botIds)
    .eq("archived", false)
    .order("updated_at", { ascending: false })
    .range(0, 999);
  if (error) logger.error("Agent list assigned cards not loaded", { error: error.message });
  return { rows: (data ?? []) as unknown as AssignedTaskRow[], failed: !!error };
}

/** Each agent's most recently changed card that is not in a finished column. */
export function pickAssignedTasks(rows: AssignedTaskRow[]): Map<string, AssignedTaskRow> {
  const byBot = new Map<string, AssignedTaskRow>();
  for (const row of rows) {
    if (!row.column.is_done_column && !byBot.has(row.assignee_id)) byBot.set(row.assignee_id, row);
  }
  return byBot;
}

export function toFallbackTask(row: AssignedTaskRow | undefined): AgentFallbackTask | null {
  if (!row) return null;
  return {
    taskId: row.id,
    taskTitle: row.task_number > 0 ? `#${row.task_number} ${row.title}` : row.title,
    ideaId: row.idea.id,
    ideaTitle: row.idea.title,
    columnTitle: row.column.title,
  };
}

/**
 * Every agent's status now. Null when any part could not be read, so the caller can keep what it
 * shows: a partial answer would read as "No current task" for an agent that is working.
 */
export async function fetchAgentStatuses(
  supabase: SupabaseClient<Database>,
  botIds: string[]
): Promise<Map<string, AgentStatus> | null> {
  const { steps, failed } = await fetchAgentSteps(supabase, botIds);
  if (failed) return null;
  // An assigned card only shows for an agent with no unfinished steps.
  const withoutSteps = botIds.filter((id) => !steps.has(id));
  const assigned = withoutSteps.length > 0 ? await fetchAssignedTasks(supabase, withoutSteps) : { rows: [], failed: false };
  if (assigned.failed) return null;
  const tasks = pickAssignedTasks(assigned.rows);
  return new Map(botIds.map((id) => [id, getAgentStatus(steps.get(id) ?? [], toFallbackTask(tasks.get(id)))]));
}
