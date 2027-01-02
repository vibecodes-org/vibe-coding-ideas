import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import type { BoardTaskWithAssignee } from "@/types";

// The card with the REAL shared clock (board-task-card.test.tsx holds it still).
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));
vi.mock("@/lib/signed-url-cache", () => ({ getOrCreateSignedUrl: vi.fn() }));
vi.mock("./kanban-board", async () => {
  const { createContext } = await import("react");
  return { TaskAutoOpenContext: createContext({ autoOpenTaskId: undefined, onAutoOpenConsumed: () => {} }) };
});
vi.mock("./task-card-menu", () => ({ TaskCardMenu: () => null }));
vi.mock("./label-picker", () => ({ LabelPicker: () => null }));

// Shaped like a real card on 2 Jan 2027: last activity 14:53:40, so stale from 16:53:40. Its board was left
// at 16:22 and opened again at 16:54:30.
const task = {
  id: "task-1",
  idea_id: "idea-1",
  column_id: "col-1",
  title: "A card",
  position: 1000,
  task_number: 12,
  assignee_id: null,
  assignee: null,
  archived: false,
  attachment_count: 0,
  comment_count: 0,
  workflow_step_total: 5,
  workflow_step_completed: 2,
  workflow_step_in_progress: 1,
  workflow_step_failed: 0,
  workflow_step_awaiting_approval: 0,
  workflow_active_step_title: "Build",
  workflow_step_started_at: "2027-01-01T10:19:45.247Z",
  last_activity_at: "2027-01-02T14:53:40.598Z",
  working_started_at: "2027-01-01T09:23:41.704Z",
  labels: [],
} as unknown as BoardTaskWithAssignee;
const manualTask = {
  ...task,
  workflow_step_total: 0,
  workflow_step_completed: 0,
  workflow_step_in_progress: 0,
  workflow_step_started_at: null,
  assignee_id: "bot-1",
  assignee: { id: "bot-1", full_name: "Atlas", is_bot: true },
} as unknown as BoardTaskWithAssignee;

const LEFT = new Date("2027-01-02T16:22:00Z");
const RETURNED = new Date("2027-01-02T16:54:30Z");

/** A fresh load of the card's code, as a new server process or a new browser page makes. */
async function loadCard() {
  vi.resetModules();
  const { BoardTaskCard } = await import("./board-task-card");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { PageTimeContext } = await import("@/hooks/use-now");
  return function Card({ renderedAt, card = task }: { renderedAt: number; card?: BoardTaskWithAssignee }) {
    return (
      <PageTimeContext.Provider value={renderedAt}>
        <TooltipProvider>
          <BoardTaskCard
            task={card}
            ideaId="idea-1"
            columnId="col-1"
            columnTasks={[]}
            teamMembers={[]}
            boardLabels={[]}
            currentUserId="user-1"
            columnIsInProgress
          />
        </TooltipProvider>
      </PageTimeContext.Provider>
    );
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(LEFT);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a card that passes two quiet hours while its board is not on screen (card 2c4d2a6a)", () => {
  it.each([
    ["with a workflow", task, "Build · working 1d", "Build stale · 2h"],
    ["without a workflow", manualTask, "Atlas working 1d", "Atlas stale (2h)"],
  ])("says stale at once when you come back: %s", async (_name, card, before, after) => {
    const Card = await loadCard();
    const first = render(<Card renderedAt={LEFT.getTime()} card={card} />);
    expect(screen.getByTestId("task-card-task-1")).toHaveTextContent(before);
    first.unmount();

    vi.advanceTimersByTime(RETURNED.getTime() - LEFT.getTime());
    render(<Card renderedAt={RETURNED.getTime()} card={card} />);
    const shown = screen.getByTestId("task-card-task-1");
    expect(shown).toHaveTextContent(after);
    expect(shown.className).toContain("border-l-amber-500");
    expect(shown.className).not.toContain("animate-workflow-in-progress");
  });

  it("says stale in the page the server sends, however long ago the server started, and the browser agrees", async () => {
    const ServerCard = await loadCard(); // the server process starts at 16:22
    vi.setSystemTime(RETURNED);
    const html = renderToString(<ServerCard renderedAt={RETURNED.getTime()} />);

    vi.setSystemTime(RETURNED.getTime() + 1_500); // the page reaches the browser
    const BrowserCard = await loadCard();
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    expect(container).toHaveTextContent("Build stale · 2h");

    const onRecoverableError = vi.fn();
    const root = await act(async () =>
      hydrateRoot(container, <BrowserCard renderedAt={RETURNED.getTime()} />, { onRecoverableError })
    );
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container).toHaveTextContent("Build stale · 2h");
    act(() => root.unmount());
    container.remove();
  });
});
