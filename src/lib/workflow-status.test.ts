import { describe, it, expect } from "vitest";
import { getWorkflowStatus, STALE_THRESHOLD_MS, type WorkflowCounters } from "./workflow-status";

const NOW = new Date("2026-12-04T12:00:00Z").getTime();

function counters(over: Partial<WorkflowCounters> = {}): WorkflowCounters {
  return {
    workflow_step_total: 4,
    workflow_step_completed: 0,
    workflow_step_failed: 0,
    workflow_step_awaiting_approval: 0,
    workflow_step_in_progress: 0,
    workflow_step_started_at: null,
    workflow_active_step_title: "Build",
    workflow_active_agent_name: "Atlas",
    ...over,
  };
}

describe("getWorkflowStatus", () => {
  it("is null for a card with no workflow", () => {
    expect(getWorkflowStatus(counters({ workflow_step_total: 0 }), NOW)).toBeNull();
  });

  it("puts failed first, then approval", () => {
    expect(getWorkflowStatus(counters({ workflow_step_failed: 1, workflow_step_awaiting_approval: 1 }), NOW)?.type).toBe("failed");
    expect(getWorkflowStatus(counters({ workflow_step_awaiting_approval: 1, workflow_step_in_progress: 1 }), NOW)?.type).toBe("approval");
  });

  it("is active when recent and stale once past the threshold", () => {
    const recent = new Date(NOW - 60_000).toISOString();
    expect(getWorkflowStatus(counters({ workflow_step_in_progress: 1, workflow_step_started_at: recent }), NOW)?.type).toBe("active");
    const old = new Date(NOW - STALE_THRESHOLD_MS - 3_600_000).toISOString();
    expect(getWorkflowStatus(counters({ workflow_step_in_progress: 1, workflow_step_started_at: old }), NOW)).toMatchObject({ type: "stale", timeLabel: "3h" });
    const days = new Date(NOW - 50 * 3_600_000).toISOString();
    expect(getWorkflowStatus(counters({ workflow_step_in_progress: 1, workflow_step_started_at: days }), NOW)).toMatchObject({ type: "stale", timeLabel: "2d" });
  });

  it("is complete when every step is done, otherwise idle", () => {
    expect(getWorkflowStatus(counters({ workflow_step_completed: 4 }), NOW)?.type).toBe("complete");
    expect(getWorkflowStatus(counters({ workflow_step_completed: 2 }), NOW)?.type).toBe("idle");
  });
});
