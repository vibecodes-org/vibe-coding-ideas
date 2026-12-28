import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import type { BoardColumnWithTasks, BoardTaskWithAssignee } from "@/types";

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

let db: ReturnType<typeof fakeSupabase>;
vi.mock("@/lib/supabase/client", () => ({ createClient: () => db.client }));

import { useLinkedCard } from "./use-linked-card";

const IDEA = "11111111-1111-1111-1111-111111111111";
const LIVE = "22222222-2222-2222-2222-222222222222";
const OLD = "33333333-3333-3333-3333-333333333333";
const OTHER = "44444444-4444-4444-4444-444444444444";

const task = (id: string, n: number, archived = false) =>
  ({
    id,
    task_number: n,
    archived,
    column_id: "col",
    position: n,
    title: `Card ${n}`,
    cover_image_path: null,
    labels: [],
  }) as unknown as BoardTaskWithAssignee;

const columns = [{ id: "col", tasks: [task(LIVE, 1)] }] as unknown as BoardColumnWithTasks[];

const filter = (call: FakeCall, name: string) =>
  call.filters.filter(([f]) => f === name).map(([, v]) => v);

/** A board table that answers the number lookup and the one-card fetch from `rows`. */
function board(rows: BoardTaskWithAssignee[], error?: { message: string }) {
  db = fakeSupabase({
    tables: {
      board_tasks: (call) => {
        if (error) return { data: null, error };
        if (call.columns === "id") {
          const n = filter(call, "eq").find((v) => (v as unknown[])[0] === "task_number") as unknown[];
          const row = rows.find((r) => r.task_number === n?.[1]);
          return { data: row ? { id: row.id } : null, error: null };
        }
        const ids = filter(call, "in")[0] as [string, string[]] | undefined;
        if (ids) return { data: rows.filter((r) => ids[1].includes(r.id)), error: null };
        return { data: null, error: null }; // archived count
      },
      board_task_labels: () => ({ data: [], error: null }),
      workflow_suggestions: () => ({ data: [], error: null }),
    },
  });
}

function setup(link: string | undefined, over: { archivedTasks?: BoardTaskWithAssignee[] | null } = {}) {
  const onFetched = vi.fn();
  const onLiveCard = vi.fn();
  const onGone = vi.fn();
  const view = renderHook(
    ({ link: autoOpenTaskId }) =>
      useLinkedCard({
        ideaId: IDEA,
        autoOpenTaskId,
        columns,
        archivedTasks: over.archivedTasks ?? null,
        knownCoverPaths: () => new Set<string>(),
        onFetched,
        onLiveCard,
        onGone,
      }),
    { initialProps: { link } }
  );
  return { ...view, onFetched, onLiveCard, onGone };
}

beforeEach(() => {
  toast.mockClear();
  toast.error.mockClear();
  board([]);
});

describe("useLinkedCard", () => {
  it.each([LIVE, "1", "#1"])("opens a card already on the board (%s) without asking the database", async (link) => {
    const { result } = setup(link);
    await act(async () => {});
    expect(result.current.resolvedAutoOpenTaskId).toBe(LIVE);
    expect(result.current.linkedArchivedTask).toBeNull();
    expect(db.calls).toHaveLength(0);
  });

  it.each([OLD, "7"])("uses an archived card that is already loaded (%s)", async (link) => {
    const { result } = setup(link, { archivedTasks: [task(OLD, 7, true)] });
    await waitFor(() => expect(result.current.linkedArchivedTask?.id).toBe(OLD));
    expect(result.current.resolvedAutoOpenTaskId).toBe(OLD);
    expect(db.calls).toHaveLength(0);
  });

  it("fetches just the one archived card named by a long id", async () => {
    board([task(OLD, 7, true), task(OTHER, 8, true)]);
    const { result, onFetched } = setup(OLD);
    await waitFor(() => expect(result.current.linkedArchivedTask?.id).toBe(OLD));
    expect(result.current.resolvedAutoOpenTaskId).toBe(OLD);
    expect(onFetched).toHaveBeenCalledWith(expect.objectContaining({ missingIds: [] }), [OLD]);
    const rowReads = db.calls.filter((c) => c.table === "board_tasks" && c.columns?.startsWith("*"));
    expect(rowReads).toHaveLength(1);
    expect(filter(rowReads[0], "eq")).toContainEqual(["idea_id", IDEA]);
    expect(filter(rowReads[0], "in")).toEqual([["id", [OLD]]]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("finds an archived card by its number on this board", async () => {
    board([task(OLD, 7, true)]);
    const { result } = setup("7");
    // Nothing is said while the answer is still on its way.
    expect(toast).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.resolvedAutoOpenTaskId).toBe(OLD));
    const lookup = db.calls.find((c) => c.columns === "id")!;
    expect(filter(lookup, "eq")).toEqual([
      ["idea_id", IDEA],
      ["task_number", 7],
    ]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("says there is no card with that number", async () => {
    const { onGone } = setup("99");
    await waitFor(() => expect(onGone).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith("No card #99 on this board");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says a card named by long id is no longer on this board", async () => {
    const { onGone, result } = setup(OTHER);
    await waitFor(() => expect(onGone).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith("That card is no longer on this board");
    expect(result.current.linkedArchivedTask).toBeNull();
  });

  it.each(["7", OLD])("shows an error, not 'no card', when the lookup fails (%s)", async (link) => {
    board([], { message: "boom" });
    const { onGone } = setup(link);
    await waitFor(() => expect(onGone).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith("Failed to open the linked card");
    expect(toast).not.toHaveBeenCalled();
  });

  it("ignores the answer for a link that has since changed", async () => {
    board([task(OLD, 7, true)]);
    const { result, rerender } = setup(OLD);
    rerender({ link: LIVE });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(result.current.linkedArchivedTask).toBeNull();
    expect(result.current.resolvedAutoOpenTaskId).toBe(LIVE);
  });

  it("asks the board to load a live card it does not have yet, without calling it missing", async () => {
    board([task(OTHER, 8)]);
    const { result, onLiveCard, onGone } = setup("8");
    await waitFor(() => expect(onLiveCard).toHaveBeenCalledWith(OTHER));
    expect(result.current.resolvedAutoOpenTaskId).toBe(OTHER);
    expect(result.current.linkedArchivedTask).toBeNull();
    expect(onGone).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("keeps a restored card's own copy only until the board shows it", async () => {
    board([task(OLD, 7, true)]);
    const { result } = setup(OLD);
    await waitFor(() => expect(result.current.linkedArchivedTask?.id).toBe(OLD));
    // Restored, but the board has not caught up: the copy stays so the window does too.
    act(() => result.current.setLinkedArchivedTask(task(OLD, 7)));
    expect(result.current.linkedArchivedTask?.id).toBe(OLD);
    act(() => result.current.setLinkedArchivedTask(task(LIVE, 1)));
    expect(result.current.linkedArchivedTask).toBeNull();
  });

  it("resolves the same link again after it was closed", async () => {
    board([task(OLD, 7, true)]);
    const { result, rerender } = setup("7");
    await waitFor(() => expect(result.current.linkedArchivedTask?.id).toBe(OLD));
    act(() => result.current.setLinkedArchivedTask(null));
    rerender({ link: undefined });
    expect(result.current.resolvedAutoOpenTaskId).toBeUndefined();
    rerender({ link: "7" });
    await waitFor(() => expect(result.current.linkedArchivedTask?.id).toBe(OLD));
  });
});
