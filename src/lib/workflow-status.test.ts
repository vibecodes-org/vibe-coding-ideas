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
    last_activity_at: null,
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

// Real times read from the live boards on 2 Jan 2027 (board card 1202).
describe("getWorkflowStatus: a long step that is still being worked on", () => {
  const LIVE_NOW = new Date("2027-01-02T07:46:00Z").getTime();
  const running = (startedAt: string, lastActivityAt: string | null) =>
    getWorkflowStatus(
      counters({
        workflow_step_in_progress: 1,
        workflow_active_step_title: "Build",
        workflow_step_started_at: startedAt,
        last_activity_at: lastActivityAt,
      }),
      LIVE_NOW
    );

  it("stays working 21 hours in, when something happened 9 minutes ago (#180)", () => {
    expect(running("2027-01-01T10:19:45.247Z", "2027-01-02T07:37:15.979Z")).toMatchObject({ type: "active", timeLabel: "21h" });
  });

  it("stays working 17 hours in, when its helper was last seen running a minute ago (#181)", () => {
    expect(running("2027-01-01T14:21:43.079Z", "2027-01-02T07:45:00Z")).toMatchObject({ type: "active", timeLabel: "17h" });
  });

  it("goes stale once nothing has happened for 2 hours, counted from the last activity (#183, #471)", () => {
    expect(running("2027-01-01T13:01:52.705Z", "2027-01-01T21:16:55.986Z")).toMatchObject({ type: "stale", timeLabel: "10h" });
    expect(running("2026-12-31T08:58:40.197Z", "2027-01-01T09:20:57.762Z")).toMatchObject({ type: "stale", timeLabel: "22h" });
  });

  it("turns stale at exactly 2 hours without activity, not before", () => {
    const at = (ms: number) => new Date(LIVE_NOW - ms).toISOString();
    expect(running("2027-01-01T10:19:45Z", at(STALE_THRESHOLD_MS - 1))?.type).toBe("active");
    expect(running("2027-01-01T10:19:45Z", at(STALE_THRESHOLD_MS))?.type).toBe("stale");
  });

  it("ignores activity from before this step started", () => {
    expect(running("2027-01-02T07:16:00Z", "2026-12-30T09:00:00Z")).toMatchObject({ type: "active", timeLabel: "30m" });
    expect(running("2027-01-02T04:46:00Z", "2026-12-30T09:00:00Z")).toMatchObject({ type: "stale", timeLabel: "3h" });
  });
});
