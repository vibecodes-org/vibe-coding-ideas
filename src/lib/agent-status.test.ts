import { describe, it, expect } from "vitest";
import { getAgentStatus, type AgentWorkflowStep, type AgentFallbackTask } from "./agent-status";

const NOW = new Date("2026-05-07T12:00:00Z");

function step(overrides: Partial<AgentWorkflowStep> = {}): AgentWorkflowStep {
  return {
    stepId: "step-1",
    stepTitle: "Implementation",
    status: "in_progress",
    startedAt: "2026-05-07T11:55:00Z",
    lastActivityAt: null,
    completedAt: null,
    position: 1000,
    taskId: "task-1",
    taskTitle: "BoardSwitcher growing-pill task",
    ideaId: "idea-1",
    ideaTitle: "VibeCodes",
    runStepsCompleted: 2,
    runStepsTotal: 6,
    ...overrides,
  };
}

const FALLBACK: AgentFallbackTask = {
  taskId: "task-fallback",
  taskTitle: "Migrate staging Supabase project",
  ideaId: "idea-1",
  ideaTitle: "VibeCodes",
  columnTitle: "In Progress",
};

describe("getAgentStatus", () => {
  it("returns 'none' when no steps and no fallback", () => {
    expect(getAgentStatus([], null, NOW)).toEqual({ type: "none" });
  });

  it("returns 'assigned' fallback when no steps but a static assignment exists", () => {
    expect(getAgentStatus([], FALLBACK, NOW)).toEqual({
      type: "assigned",
      taskId: "task-fallback",
      taskTitle: "Migrate staging Supabase project",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      columnTitle: "In Progress",
    });
  });

  it("returns 'pending' for the lowest-position pending step when nothing else is active", () => {
    const result = getAgentStatus(
      [
        step({ stepId: "p2", status: "pending", position: 2000, startedAt: null }),
        step({ stepId: "p1", status: "pending", position: 1000, startedAt: null }),
      ],
      FALLBACK,
      NOW,
    );
    expect(result.type).toBe("pending");
    if (result.type === "pending") expect(result.stepId).toBe("p1");
  });

  it("with several waiting cards, picks the most recently active one, then its next step", () => {
    const result = getAgentStatus(
      [
        step({ stepId: "old", taskId: "old", status: "pending", position: 0, startedAt: null, lastActivityAt: null }),
        step({ stepId: "later", taskId: "new", status: "pending", position: 3000, startedAt: null, lastActivityAt: "2026-05-07T11:00:00Z" }),
        step({ stepId: "next", taskId: "new", status: "pending", position: 2000, startedAt: null, lastActivityAt: "2026-05-07T11:00:00Z" }),
      ],
      null,
      NOW,
    );
    expect(result).toMatchObject({ type: "pending", stepId: "next" });
  });

  it.each(["failed", "awaiting_approval"] as const)("with several %s steps, picks the most recently active card", (status) => {
    const at = (t: string) => ({ startedAt: t, completedAt: t });
    const result = getAgentStatus(
      [
        step({ stepId: "quiet", status, ...at("2026-05-07T09:00:00Z"), lastActivityAt: "2026-05-07T09:00:00Z" }),
        step({ stepId: "recent", status, ...at("2026-05-07T08:00:00Z"), lastActivityAt: "2026-05-07T11:00:00Z" }),
      ],
      null,
      NOW,
    );
    expect(result).toMatchObject({ stepId: "recent" });
  });

  it("returns 'active' for an in-progress step started < 2h ago", () => {
    const result = getAgentStatus(
      [step({ status: "in_progress", startedAt: "2026-05-07T11:30:00Z" })],
      null,
      NOW,
    );
    expect(result.type).toBe("active");
    if (result.type === "active") {
      expect(result.stepTitle).toBe("Implementation");
      expect(result.fraction).toEqual({ completed: 2, total: 6 });
    }
  });

  it("returns 'stale' for an in-progress step with no activity for 2h, with rounded age", () => {
    const result = getAgentStatus(
      [step({ status: "in_progress", startedAt: "2026-05-07T07:00:00Z" })], // 5h ago
      null,
      NOW,
    );
    expect(result.type).toBe("stale");
    if (result.type === "stale") expect(result.timeLabel).toBe("5h");
  });

  it("keeps a 21-hour step 'active' while its card had activity in the last 2 hours", () => {
    const live = new Date("2027-01-02T07:46:00Z");
    const result = getAgentStatus(
      [step({ startedAt: "2027-01-01T10:19:45.247Z", lastActivityAt: "2027-01-02T07:37:15.979Z" })],
      null,
      live,
    );
    expect(result).toMatchObject({ type: "active", timeLabel: "21h" });
  });

  it("counts 'stale' from the last activity, not from the step's start", () => {
    const live = new Date("2027-01-02T07:46:00Z");
    const result = getAgentStatus(
      [step({ startedAt: "2027-01-01T13:01:52.705Z", lastActivityAt: "2027-01-01T21:16:55.986Z" })],
      null,
      live,
    );
    expect(result).toMatchObject({ type: "stale", timeLabel: "10h" });
  });

  it("prefers the step still being worked on over a newer one that went quiet", () => {
    const live = new Date("2027-01-02T07:46:00Z");
    const result = getAgentStatus(
      [
        step({ stepId: "quiet", startedAt: "2027-01-01T13:01:52.705Z", lastActivityAt: "2027-01-01T21:16:55.986Z" }),
        step({ stepId: "busy", startedAt: "2027-01-01T10:19:45.247Z", lastActivityAt: "2027-01-02T07:37:15.979Z" }),
      ],
      null,
      live,
    );
    expect(result).toMatchObject({ type: "active", stepId: "busy" });
  });

  // The whole order, first to last: the panel shows one card per agent.
  const ORDER: [string, AgentWorkflowStep][] = [
    ["active", step({ stepId: "active", startedAt: "2026-05-07T11:00:00Z" })],
    ["approval", step({ stepId: "approval", status: "awaiting_approval", startedAt: "2026-05-07T10:00:00Z" })],
    ["stale", step({ stepId: "stale", startedAt: "2026-05-07T07:00:00Z" })],
    ["failed", step({ stepId: "failed", status: "failed", completedAt: "2026-05-07T11:59:00Z" })],
    ["pending", step({ stepId: "pending", status: "pending", position: 0, startedAt: null })],
  ];
  it.each(ORDER.map(([type], i) => [type, ORDER.slice(i + 1).map(([t]) => t).join(", ") || "only a plain assignment", i] as const))(
    "'%s' is shown ahead of: %s",
    (type, _after, i) => {
      const steps = ORDER.slice(i).map(([, s]) => s);
      expect(getAgentStatus(steps, FALLBACK, NOW)).toMatchObject({ type, stepId: type });
      expect(getAgentStatus(steps.reverse(), FALLBACK, NOW)).toMatchObject({ type, stepId: type });
    },
  );

  it("an old failed card doesn't hide what the agent is working on now", () => {
    const result = getAgentStatus(
      [
        step({ stepId: "old-fail", status: "failed", completedAt: "2026-04-20T09:00:00Z", lastActivityAt: "2026-04-20T09:00:00Z" }),
        step({ stepId: "now", startedAt: "2026-05-06T14:00:00Z", lastActivityAt: "2026-05-07T11:58:00Z" }),
      ],
      null,
      NOW,
    );
    expect(result).toMatchObject({ type: "active", stepId: "now", timeLabel: "22h" });
  });

  it("picks the most recent failed step when multiple failed", () => {
    const result = getAgentStatus(
      [
        step({ stepId: "older", status: "failed", completedAt: "2026-05-06T10:00:00Z" }),
        step({ stepId: "newer", status: "failed", completedAt: "2026-05-07T11:00:00Z" }),
      ],
      null,
      NOW,
    );
    if (result.type === "failed") expect(result.stepId).toBe("newer");
    else throw new Error("expected failed");
  });

  it("picks the most recently-started active step when multiple in-progress", () => {
    const result = getAgentStatus(
      [
        step({ stepId: "older", status: "in_progress", startedAt: "2026-05-07T11:00:00Z" }),
        step({ stepId: "newer", status: "in_progress", startedAt: "2026-05-07T11:50:00Z" }),
      ],
      null,
      NOW,
    );
    if (result.type === "active") expect(result.stepId).toBe("newer");
    else throw new Error("expected active");
  });

  it("active with no fraction info still returns valid status", () => {
    const result = getAgentStatus(
      [step({ runStepsCompleted: 0, runStepsTotal: 0 })],
      null,
      NOW,
    );
    expect(result.type).toBe("active");
    if (result.type === "active") {
      expect(result.fraction).toEqual({ completed: 0, total: 0 });
    }
  });

  it("ignores in_progress steps with no startedAt (defensive)", () => {
    const result = getAgentStatus(
      [step({ status: "in_progress", startedAt: null })],
      FALLBACK,
      NOW,
    );
    // Falls through to fallback since the in_progress step is skipped
    expect(result.type).toBe("assigned");
  });
});
