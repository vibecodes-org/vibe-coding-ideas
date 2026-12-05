/**
 * The state of a card's workflow, worked out from the counters kept on the card.
 * One rule shared by the website's card pill and the read-only board view shown
 * inside Claude chats, so the two can never disagree.
 */

export const STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface WorkflowCounters {
  workflow_step_total: number;
  workflow_step_completed: number;
  workflow_step_failed: number;
  workflow_step_awaiting_approval: number;
  workflow_step_in_progress: number;
  workflow_step_started_at: string | null;
  workflow_active_step_title: string | null;
  workflow_active_agent_name: string | null;
}

export type WorkflowStatus =
  | { type: "failed"; title: string | null }
  | { type: "approval"; title: string | null }
  | { type: "stale"; title: string | null; timeLabel: string; agent: string | null }
  | { type: "active"; title: string | null; agent: string | null }
  | { type: "complete"; title: null }
  | { type: "idle"; title: null };

/** Priority: Failed > Approval > Stale > Active > Complete > Idle. Null when the card has no workflow. */
export function getWorkflowStatus(task: WorkflowCounters, now: number): WorkflowStatus | null {
  const {
    workflow_step_total,
    workflow_step_completed,
    workflow_step_failed,
    workflow_step_awaiting_approval,
    workflow_step_in_progress,
    workflow_step_started_at,
    workflow_active_step_title,
    workflow_active_agent_name,
  } = task;
  if (workflow_step_total === 0) return null;

  if (workflow_step_failed > 0) {
    return { type: "failed", title: workflow_active_step_title };
  }
  if (workflow_step_awaiting_approval > 0) {
    return { type: "approval", title: workflow_active_step_title };
  }
  if (workflow_step_in_progress > 0 && workflow_step_started_at) {
    const elapsed = now - new Date(workflow_step_started_at).getTime();
    if (elapsed >= STALE_THRESHOLD_MS) {
      const hours = Math.floor(elapsed / (60 * 60 * 1000));
      const timeLabel = hours >= 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
      return { type: "stale", title: workflow_active_step_title, timeLabel, agent: workflow_active_agent_name };
    }
    return { type: "active", title: workflow_active_step_title, agent: workflow_active_agent_name };
  }
  if (workflow_step_completed === workflow_step_total) {
    return { type: "complete", title: null };
  }
  return { type: "idle", title: null };
}
