import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));
vi.mock("@/lib/signed-url-cache", () => ({ getOrCreateSignedUrl: vi.fn() }));
vi.mock("./kanban-board", async () => {
  const { createContext } = await import("react");
  return { TaskAutoOpenContext: createContext({ autoOpenTaskId: undefined, onAutoOpenConsumed: () => {} }) };
});
vi.mock("./task-card-menu", () => ({ TaskCardMenu: () => null }));
vi.mock("./label-picker", () => ({ LabelPicker: () => null }));
// The shared clock captures the time when it loads; hold it at the moment the
// live boards were read (board card 1202).
vi.mock("@/hooks/use-now", () => ({ useNow: () => new Date("2027-01-02T07:46:00Z").getTime() }));

import { BoardTaskCard } from "./board-task-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BoardTaskWithAssignee } from "@/types";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function renderCard(overrides: Record<string, unknown>, columnIsInProgress = true) {
  const task = {
    id: "task-1",
    idea_id: "idea-1",
    column_id: "col-1",
    title: "A level",
    description: null,
    position: 1000,
    task_number: 180,
    assignee_id: null,
    due_date: null,
    archived: false,
    attachment_count: 0,
    comment_count: 0,
    cover_image_path: null,
    workflow_step_total: 0,
    workflow_step_completed: 0,
    workflow_step_in_progress: 0,
    workflow_step_failed: 0,
    workflow_step_awaiting_approval: 0,
    workflow_step_started_at: null,
    working_started_at: null,
    last_activity_at: null,
    workflow_active_step_title: null,
    workflow_active_agent_name: null,
    workflow_template_name: null,
    created_at: "2026-12-31T00:00:00Z",
    updated_at: "2026-12-31T00:00:00Z",
    assignee: null,
    labels: [],
    ...overrides,
  } as unknown as BoardTaskWithAssignee;
  render(
    <TooltipProvider>
      <BoardTaskCard
        task={task}
        ideaId="idea-1"
        columnId="col-1"
        columnTasks={[]}
        teamMembers={[]}
        boardLabels={[]}
        currentUserId="user-1"
        columnIsInProgress={columnIsInProgress}
      />
    </TooltipProvider>
  );
  return screen.getByTestId("task-card-task-1");
}

const running = {
  workflow_step_total: 5,
  workflow_step_completed: 2,
  workflow_step_in_progress: 1,
  workflow_active_step_title: "Build",
};
const byBot = { assignee_id: "bot-1", assignee: { id: "bot-1", full_name: "Atlas", is_bot: true } };

describe("a card being worked on", () => {
  it("shows a 21-hour step as working, with the time so far, while there is recent activity", () => {
    const card = renderCard({
      ...running,
      workflow_step_started_at: "2027-01-01T10:19:45.247Z",
      last_activity_at: "2027-01-02T07:37:15.979Z",
    });
    expect(card).toHaveTextContent("Build · working 21h");
    expect(card).not.toHaveTextContent(/stale/i);
    expect(card.className).toContain("animate-workflow-in-progress");
  });

  it("shows a step stale from its last activity, not its start", () => {
    const card = renderCard({
      ...running,
      workflow_step_started_at: "2027-01-01T13:01:52.705Z",
      last_activity_at: "2027-01-01T21:16:55.986Z",
    });
    expect(card).toHaveTextContent("Build stale · 10h");
    expect(card.className).toContain("border-l-amber-500");
    expect(card.className).not.toContain("animate-workflow-in-progress");
  });

  it("follows the same rule on a card without a workflow", () => {
    const working = renderCard({
      ...byBot,
      working_started_at: "2027-01-02T02:46:00Z",
      last_activity_at: "2027-01-02T07:30:00Z",
    });
    expect(working).toHaveTextContent("Atlas working 5h");
    expect(working.className).toContain("animate-workflow-in-progress");
    cleanup();

    const stale = renderCard({
      ...byBot,
      working_started_at: "2027-01-02T02:46:00Z",
      last_activity_at: "2027-01-02T04:30:00Z",
    });
    expect(stale).toHaveTextContent("Atlas stale (3h)");
    expect(stale.className).toContain("border-l-amber-500");
  });

  it("shows no working or stale mark on a card without a workflow outside In Progress", () => {
    const card = renderCard({ ...byBot, working_started_at: "2027-01-02T02:46:00Z", last_activity_at: "2027-01-02T07:30:00Z" }, false);
    expect(card).not.toHaveTextContent(/working|stale/i);
  });
});
