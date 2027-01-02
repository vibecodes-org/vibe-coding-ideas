// Card 1202: the dashboard's agent list showed an older card than the one the agent was working on.
// The query matched about 3,000 steps and the database stops at 1,000 without any error.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { cappedSupabase, SERVER_MAX_ROWS } from "@/test/capped-supabase";
import { getAgentStatus } from "./agent-status";

const logs = vi.hoisted(() => ({ error: [] as unknown[][] }));
vi.mock("@/lib/logger", () => ({ logger: { error: (...a: unknown[]) => logs.error.push(a) } }));

import { fetchAgentSteps } from "./agent-steps";

const NOW = new Date("2027-01-02T12:00:00Z");
const RUN = "run-2";

/** One stored step row, with its card embedded as the real query returns it. */
function row(n: number, over: Record<string, unknown> = {}, task: Record<string, unknown> = {}) {
  const archived = task.archived === true;
  return {
    id: `step-${String(n).padStart(6, "0")}`,
    title: "Build",
    status: "pending",
    started_at: null,
    completed_at: null,
    position: 1000,
    bot_id: "lens",
    run_id: RUN,
    "task.archived": archived, // what the database filters on
    task: {
      id: `task-${n}`,
      title: `Card ${n}`,
      task_number: n,
      archived,
      workflow_step_completed: 0,
      workflow_step_total: 3,
      last_activity_at: null,
      idea: { id: "idea-1", title: "Board" },
      steps: [{ run_id: RUN, created_at: "2026-12-01T00:00:00Z" }],
      ...task,
    },
    ...over,
  };
}
const working = (n: number, lastActivity: string, over: Record<string, unknown> = {}) =>
  row(n, { status: "in_progress", started_at: "2027-01-01T00:00:00Z", ...over }, { last_activity_at: lastActivity });
const load = (rows: Record<string, unknown>[]) => cappedSupabase({ task_workflow_steps: rows });
const shown = async (rows: Record<string, unknown>[], bot = "lens") => {
  const { steps } = await fetchAgentSteps(load(rows).client, ["lens", "atlas"]);
  return getAgentStatus(steps.get(bot) ?? [], null, NOW);
};

beforeEach(() => {
  logs.error.length = 0;
});

describe("fetchAgentSteps", () => {
  it("shows the most recently active card even when more than 1,000 other steps match", async () => {
    const waiting = Array.from({ length: 3000 }, (_, i) => row(i + 1000));
    const rows = [working(469, "2027-01-02T08:00:00Z"), ...waiting, working(5202, "2027-01-02T11:55:00Z")];
    expect(await shown(rows)).toMatchObject({ type: "active", taskTitle: "#5202 Card 5202" });
  });

  it("still finds it when more than 1,000 started steps match", async () => {
    const older = Array.from({ length: SERVER_MAX_ROWS + 50 }, (_, i) => working(i + 1, "2027-01-01T01:00:00Z"));
    expect(await shown([...older, working(5202, "2027-01-02T11:55:00Z")])).toMatchObject({ taskTitle: "#5202 Card 5202" });
  });

  it("does not load waiting steps for an agent that has something under way, or cards that are archived", async () => {
    const waiting = Array.from({ length: 3000 }, (_, i) => row(i + 1000));
    const archived = Array.from({ length: 2000 }, (_, i) => row(i + 5000, { bot_id: "atlas" }, { archived: true }));
    const db = load([...waiting, ...archived, working(1202, "2027-01-02T11:55:00Z"), row(7, { bot_id: "atlas" })]);
    const { steps } = await fetchAgentSteps(db.client, ["lens", "atlas"]);
    expect(steps.get("lens")).toHaveLength(1);
    expect(steps.get("atlas")).toHaveLength(1);
    expect(db.requests).toHaveLength(2);
  });

  it("an agent with only waiting steps gets its most recently active card, past the first 1,000 too", async () => {
    const waiting = Array.from({ length: 1500 }, (_, i) => row(i + 1));
    const rows = [...waiting, row(5202, { position: 2000 }, { last_activity_at: "2027-01-02T11:00:00Z" })];
    expect(await shown(rows)).toMatchObject({ type: "pending", taskTitle: "#5202 Card 5202" });
  });

  it("a step left behind by an earlier run doesn't count, and doesn't hide the agent's waiting step", async () => {
    const steps = [
      { run_id: "run-1", created_at: "2026-11-01T00:00:00Z" },
      { run_id: RUN, created_at: "2026-12-01T00:00:00Z" },
    ];
    const leftover = row(3, { status: "failed", run_id: "run-1", completed_at: "2027-01-02T10:00:00Z" }, { steps });
    expect(await shown([leftover, row(4)])).toMatchObject({ type: "pending", taskTitle: "#4 Card 4" });
  });

  it("asks nothing when there are no agents, and logs a failed read", async () => {
    const db = load([]);
    expect((await fetchAgentSteps(db.client, [])).steps.size).toBe(0);
    expect(db.requests).toHaveLength(0);

    const broken = { from: () => broken, select: () => broken, in: () => broken, eq: () => broken, order: () => broken,
      range: () => Promise.resolve({ data: null, error: { message: "boom" } }) };
    expect((await fetchAgentSteps(broken as never, ["lens"])).failed).toBe(true);
    expect(JSON.stringify(logs.error)).toContain("boom");
  });
});
