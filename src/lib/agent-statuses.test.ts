import { describe, it, expect, vi } from "vitest";
import { cappedSupabase } from "@/test/capped-supabase";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
import { fetchAgentStatuses } from "./agent-statuses";

const step = (bot: string, status: string) => ({
  id: `step-${bot}`, title: "Build", status, started_at: new Date().toISOString(), completed_at: null, position: 1, bot_id: bot, run_id: "r",
  "task.archived": false,
  task: {
    id: "t1", title: "Card", task_number: 1, workflow_step_completed: 0, workflow_step_total: 1, last_activity_at: new Date().toISOString(),
    idea: { id: "i", title: "Board" }, steps: [{ run_id: "r", created_at: "2027-01-01T00:00:00Z" }],
  },
});
const card = (bot: string, n: number, done: boolean, changed: string) => ({
  id: `c${n}`, title: "Assigned card", task_number: n, assignee_id: bot, archived: false, updated_at: changed,
  column: { title: done ? "Done" : "To Do", is_done_column: done }, idea: { id: "i", title: "Board" },
});

describe("fetchAgentStatuses", () => {
  it("gives steps first, then the newest unfinished assigned card, then nothing", async () => {
    const db = cappedSupabase({
      task_workflow_steps: [step("busy", "in_progress")],
      board_tasks: [
        card("busy", 2, false, "2027-01-02T10:00:00Z"),
        card("free", 3, true, "2027-01-02T12:00:00Z"),
        card("free", 4, false, "2027-01-02T09:00:00Z"),
        card("free", 5, false, "2027-01-02T11:00:00Z"),
      ],
    });
    const statuses = await fetchAgentStatuses(db.client, ["busy", "free", "none"]);
    expect(statuses?.get("busy")?.type).toBe("active");
    expect(statuses?.get("free")).toMatchObject({ type: "assigned", taskTitle: "#5 Assigned card" });
    expect(statuses?.get("none")?.type).toBe("none");
  });

  it("doesn't ask for assigned cards when every agent has steps", async () => {
    const db = cappedSupabase({ task_workflow_steps: [step("busy", "in_progress")], board_tasks: [] });
    await fetchAgentStatuses(db.client, ["busy"]);
    expect(db.requests.map((r) => r.table)).not.toContain("board_tasks");
  });

  it.each(["task_workflow_steps", "board_tasks"])("answers null when %s can't be read, not 'no current task'", async (bad) => {
    const db = cappedSupabase({ task_workflow_steps: [], board_tasks: [] });
    const from = (db.client as unknown as { from: (t: string) => unknown }).from;
    const client = {
      from: (t: string) => {
        if (t !== bad) return from(t);
        const chain: Record<string, unknown> = {};
        for (const m of ["select", "in", "eq", "order"]) chain[m] = () => chain;
        chain.range = () => Promise.resolve({ data: null, error: { message: "no answer" } });
        return chain;
      },
    };
    expect(await fetchAgentStatuses(client as never, ["free"])).toBeNull();
  });
});
