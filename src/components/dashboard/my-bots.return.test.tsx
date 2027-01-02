// Card 1202: the dashboard's agent list was worked out once, when the page was made. Coming back
// to the tab, or to a copy shown by the Back button, still showed what each agent was doing then.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { cappedSupabase } from "@/test/capped-supabase";
import type { DashboardBot } from "@/types";
import type { AgentStatus } from "@/lib/agent-status";

let tables: Record<string, Record<string, unknown>[]>;
let broken = false;
const requests: string[] = [];
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const { client } = cappedSupabase(tables);
    return {
      from: (table: string) => {
        requests.push(table);
        if (!broken) return (client as unknown as { from: (t: string) => unknown }).from(table);
        const chain: Record<string, unknown> = {};
        for (const m of ["select", "in", "eq", "order"]) chain[m] = () => chain;
        chain.range = () => Promise.resolve({ data: null, error: { message: "no answer" } });
        return chain;
      },
    };
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/dashboard/bot-activity-dialog", () => ({ BotActivityDialog: () => null }));

import { MyBots } from "./my-bots";

const RUN = "run-1";
const step = (status: string) => ({
  id: "step-1", title: "Investigate and fix", status, started_at: "2027-01-02T12:00:00Z",
  completed_at: status === "failed" ? "2027-01-02T13:36:53Z" : null, position: 1000, bot_id: "atlas", run_id: RUN,
  "task.archived": false,
  task: {
    id: "task-1203", title: "Board stops responding", task_number: 1203, workflow_step_completed: 0, workflow_step_total: 2,
    last_activity_at: "2027-01-02T13:30:00Z", idea: { id: "idea-1", title: "Board" },
    steps: [{ run_id: RUN, created_at: "2027-01-01T00:00:00Z" }],
  },
});
const working: AgentStatus = {
  type: "active", stepId: "step-1", stepTitle: "Investigate and fix", taskId: "task-1203", taskTitle: "#1203 Board stops responding",
  ideaId: "idea-1", ideaTitle: "Board", fraction: { completed: 0, total: 2 }, startedAt: "2027-01-02T12:00:00Z", timeLabel: "1h",
};
const bot = { id: "atlas", name: "Atlas", role: null, avatar_url: null, is_active: true, lastActivity: null, isActiveMcpBot: false, currentStatus: working } as unknown as DashboardBot;

const show = async (v: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const open = (madeAgoMs = 0) => {
  render(<MyBots bots={[bot]} renderedAt={Date.now() - madeAgoMs} />);
  return wait(0);
};

describe("MyBots when you come back to it", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2027-01-02T13:32:18Z") });
    requests.length = 0;
    broken = false;
    tables = { task_workflow_steps: [step("failed")], board_tasks: [] };
  });
  afterEach(async () => {
    cleanup();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    vi.useRealTimers();
  });

  it("shows what the agent is doing now when the tab is shown again", async () => {
    await open();
    expect(screen.getByText(/Working/)).toBeInTheDocument();
    await show("hidden");
    await wait(11 * 60_000);
    expect(requests).toEqual([]); // nothing is fetched for a page nobody can see
    await show("visible");
    expect(screen.queryByText(/Working/)).toBeNull();
    expect(screen.getByText("Failed")).toBeInTheDocument();
  });

  it("does the same for a copy of the page shown by the Back button", async () => {
    await open(11 * 60_000);
    expect(screen.getByText("Failed")).toBeInTheDocument();
  });

  it("asks nothing on an ordinary load, or while you stay on the page", async () => {
    await open();
    await wait(60 * 60_000);
    expect(requests).toEqual([]);
  });

  it("asks at most once every 30 seconds however often you switch back, and the last switch still counts", async () => {
    await open();
    await wait(5_000);
    for (let i = 0; i < 5; i++) {
      await show("hidden");
      await show("visible");
    }
    expect(requests).toEqual([]);
    await wait(25_000);
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(requests.filter((t) => t === "task_workflow_steps")).toHaveLength(1);
  });

  it("keeps the last list when the answer doesn't come, and asks again next time", async () => {
    await open(11 * 60_000);
    tables.task_workflow_steps = [];
    broken = true;
    await wait(60_000);
    await show("hidden");
    await show("visible");
    expect(screen.getByText("Failed")).toBeInTheDocument();
    broken = false;
    tables.task_workflow_steps = [step("awaiting_approval")];
    await wait(60_000);
    await show("hidden");
    await show("visible");
    expect(screen.getByText(/approval/i)).toBeInTheDocument();
  });

  it("falls back to the agent's assigned card once its steps are finished", async () => {
    tables = {
      task_workflow_steps: [],
      board_tasks: [
        { id: "t-done", title: "Done one", task_number: 7, assignee_id: "atlas", archived: false, updated_at: "2027-01-02T13:00:00Z", column: { title: "Done", is_done_column: true }, idea: { id: "idea-1", title: "Board" } },
        { id: "t-next", title: "Tidy up", task_number: 8, assignee_id: "atlas", archived: false, updated_at: "2027-01-02T12:00:00Z", column: { title: "To Do", is_done_column: false }, idea: { id: "idea-1", title: "Board" } },
      ],
    };
    await open(11 * 60_000);
    expect(screen.getByText("#8 Tidy up")).toBeInTheDocument();
  });
});
