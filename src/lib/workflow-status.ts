/**
 * The state of a card's workflow, worked out from the counters kept on the card.
 * One rule shared by the website's card pill and the read-only board view shown
 * inside Claude chats, so the two can never disagree.
 */

export const STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** "45m", "21h", "2d". Empty under a minute, or when the clock is behind the start. */
function elapsedLabel(ms: number): string {
  if (ms < MINUTE_MS) return "";
  if (ms < HOUR_MS) return `${Math.floor(ms / MINUTE_MS)}m`;
  const hours = Math.floor(ms / HOUR_MS);
  return hours >= 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
}

/** When the work last showed a sign of life: activity from before it started doesn't count. */
export function lastSignOfLife(startedAt: string, lastActivityAt: string | null): number {
  const start = new Date(startedAt).getTime();
  return lastActivityAt ? Math.max(start, new Date(lastActivityAt).getTime()) : start;
}

/**
 * The one rule for "working" and "stale", used wherever either is shown: a card's
 * step, a card without a workflow, the dashboard's agent list and the board view in
 * Claude chats. Work is stale after 2 hours with no sign of life, however long ago
 * it started. Working time counts from the start; stale time from the last sign of life.
 */
export function getWorkState(
  startedAt: string,
  lastActivityAt: string | null,
  now: number
): { stale: boolean; timeLabel: string } {
  const quietFor = now - lastSignOfLife(startedAt, lastActivityAt);
  if (quietFor >= STALE_THRESHOLD_MS) return { stale: true, timeLabel: elapsedLabel(quietFor) };
  return { stale: false, timeLabel: elapsedLabel(now - new Date(startedAt).getTime()) };
}

export interface WorkflowCounters {
  workflow_step_total: number;
  workflow_step_completed: number;
  workflow_step_failed: number;
  workflow_step_awaiting_approval: number;
  workflow_step_in_progress: number;
  workflow_step_started_at: string | null;
  last_activity_at: string | null;
  workflow_active_step_title: string | null;
  workflow_active_agent_name: string | null;
}

export type WorkflowStatus =
  | { type: "failed"; title: string | null }
  | { type: "approval"; title: string | null }
  | { type: "stale"; title: string | null; timeLabel: string; agent: string | null }
  | { type: "active"; title: string | null; timeLabel: string; agent: string | null }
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
    last_activity_at,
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
    const { stale, timeLabel } = getWorkState(workflow_step_started_at, last_activity_at, now);
    return {
      type: stale ? "stale" : "active",
      title: workflow_active_step_title,
      timeLabel,
      agent: workflow_active_agent_name,
    };
  }
  if (workflow_step_completed === workflow_step_total) {
    return { type: "complete", title: null };
  }
  return { type: "idle", title: null };
}
