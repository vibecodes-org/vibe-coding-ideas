/**
 * Resolves an agent's current status for the dashboard "My Agents" panel.
 *
 * An agent can have many cards but the panel shows one, so the order is: working,
 * needs approval, stale, failed, up next, assigned, nothing. Current work comes first,
 * and a failed card shows only when nothing is under way, so an old failure can't hide
 * what the agent is doing now. This differs on purpose from the board's
 * getWorkflowStatus(), which puts a failure first because it describes one card.
 */

import { getWorkState, lastSignOfLife } from "@/lib/workflow-status";

export interface AgentWorkflowStep {
  stepId: string;
  stepTitle: string;
  status: "pending" | "in_progress" | "failed" | "awaiting_approval";
  startedAt: string | null;
  /** Last sign of life on the step's card (board_tasks.last_activity_at). */
  lastActivityAt: string | null;
  completedAt: string | null;
  position: number;
  taskId: string;
  taskTitle: string;
  ideaId: string;
  ideaTitle: string;
  runStepsCompleted: number;
  runStepsTotal: number;
}

export interface AgentFallbackTask {
  taskId: string;
  taskTitle: string;
  ideaId: string;
  ideaTitle: string;
  columnTitle: string;
}

interface BaseStatus {
  taskId: string;
  taskTitle: string;
  ideaId: string;
  ideaTitle: string;
}

interface StatusWithStep extends BaseStatus {
  stepId: string;
  stepTitle: string;
  fraction: { completed: number; total: number };
}

export type AgentStatus =
  | (StatusWithStep & { type: "failed"; failedAt: string | null })
  | (StatusWithStep & { type: "approval"; submittedAt: string | null })
  | (StatusWithStep & { type: "stale"; startedAt: string; timeLabel: string })
  | (StatusWithStep & { type: "active"; startedAt: string; timeLabel: string })
  | (StatusWithStep & { type: "pending" })
  | (BaseStatus & { type: "assigned"; columnTitle: string })
  | { type: "none" };

export function getAgentStatus(
  steps: AgentWorkflowStep[],
  fallback: AgentFallbackTask | null,
  now: Date = new Date(),
): AgentStatus {
  const stepBase = (s: AgentWorkflowStep): StatusWithStep => ({
    stepId: s.stepId,
    stepTitle: s.stepTitle,
    taskId: s.taskId,
    taskTitle: s.taskTitle,
    ideaId: s.ideaId,
    ideaTitle: s.ideaTitle,
    fraction: { completed: s.runStepsCompleted, total: s.runStepsTotal },
  });

  // Within a status, the most recently active card comes first. A card with no recorded
  // activity counts from the step's own time; one with neither comes last.
  const lastActive = (s: AgentWorkflowStep) =>
    lastSignOfLife((s.status === "failed" ? s.completedAt : s.startedAt) ?? new Date(0).toISOString(), s.lastActivityAt);
  const byLastActive = (a: AgentWorkflowStep, b: AgentWorkflowStep) => lastActive(b) - lastActive(a);

  // Most recent sign of life first, so a newer step that went quiet can't hide the
  // one this agent is still working on.
  const inProgress = steps
    .flatMap((s) => (s.status === "in_progress" && s.startedAt ? [{ ...s, startedAt: s.startedAt }] : []))
    .sort(byLastActive);
  const current = inProgress[0];
  const work = current && getWorkState(current.startedAt, current.lastActivityAt, now.getTime());
  if (work && !work.stale) {
    return { ...stepBase(current), type: "active", startedAt: current.startedAt, timeLabel: work.timeLabel };
  }

  const approval = steps
    .filter((s) => s.status === "awaiting_approval")
    .sort(byLastActive);
  if (approval[0]) {
    return { ...stepBase(approval[0]), type: "approval", submittedAt: approval[0].startedAt };
  }

  if (work) {
    return { ...stepBase(current), type: "stale", startedAt: current.startedAt, timeLabel: work.timeLabel };
  }

  const failed = steps
    .filter((s) => s.status === "failed")
    .sort(byLastActive);
  if (failed[0]) {
    return { ...stepBase(failed[0]), type: "failed", failedAt: failed[0].completedAt };
  }

  // For pending we want the next thing this agent will pick up: the lowest-position
  // step of its most recently active card.
  const pending = steps
    .filter((s) => s.status === "pending")
    .sort((a, b) => byLastActive(a, b) || a.position - b.position);
  if (pending[0]) {
    return { ...stepBase(pending[0]), type: "pending" };
  }

  if (fallback) {
    return {
      type: "assigned",
      taskId: fallback.taskId,
      taskTitle: fallback.taskTitle,
      ideaId: fallback.ideaId,
      ideaTitle: fallback.ideaTitle,
      columnTitle: fallback.columnTitle,
    };
  }

  return { type: "none" };
}
