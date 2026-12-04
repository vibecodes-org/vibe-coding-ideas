// Card 71f71404: cut database egress. Live-only loads, archived on demand,
// per-card refetch and the pure patch/merge helpers.
import { describe, it, expect, vi } from "vitest";
import {
  fetchBoardRefreshData,
  fetchBoardTaskRows,
  fetchArchivedTasks,
  fetchArchivedCount,
  patchBoardColumns,
  patchArchivedTasks,
  mergeArchivedIntoColumns,
  mergeSuggestionsForTasks,
} from "./board-refetch";
import { cappedSupabase } from "@/test/capped-supabase";
import type { BoardColumnWithTasks, BoardTaskWithAssignee } from "@/types";

function card(overrides: Partial<BoardTaskWithAssignee> = {}): BoardTaskWithAssignee {
  return {
    id: "task-1",
    idea_id: "idea-1",
    column_id: "c1",
    title: "Task",
    position: 0,
    archived: false,
    cover_image_path: null,
    assignee: null,
    labels: [],
    ...overrides,
  } as unknown as BoardTaskWithAssignee;
}
function col(id: string, tasks: BoardTaskWithAssignee[]): BoardColumnWithTasks {
  return { id, idea_id: "idea-1", title: id, position: 0, is_done_column: false, created_at: "", tasks } as unknown as BoardColumnWithTasks;
}
const raw = (o: Record<string, unknown>) => ({
  idea_id: "idea-1",
  column_id: "col-1",
  position: 0,
  archived: false,
  cover_image_path: null,
  assignee: null,
  ...o,
});

describe("fetchBoardRefreshData loads live cards only", () => {
  it("leaves archived cards out of the columns", async () => {
    const { client } = cappedSupabase({
      board_columns: [{ id: "col-1", idea_id: "idea-1", position: 0 }],
      board_tasks: [raw({ id: "a" }), raw({ id: "b", position: 1, archived: true })],
      board_labels: [],
      workflow_suggestions: [],
    });
    const data = await fetchBoardRefreshData(client, "idea-1");
    expect(data?.columns[0].tasks.map((t) => t.id)).toEqual(["a"]);
  });
});

describe("fetchArchivedTasks", () => {
  it("returns only archived cards", async () => {
    const { client } = cappedSupabase({
      board_tasks: [raw({ id: "a" }), raw({ id: "b", position: 1, archived: true })],
      board_task_labels: [],
    });
    const rows = await fetchArchivedTasks(client, "idea-1", []);
    expect(rows?.map((t) => t.id)).toEqual(["b"]);
  });
});

describe("fetchArchivedCount", () => {
  it("counts archived cards without reading them", async () => {
    const { client } = cappedSupabase({
      board_tasks: [raw({ id: "a" }), raw({ id: "b", archived: true }), raw({ id: "c", archived: true })],
    });
    expect(await fetchArchivedCount(client, "idea-1")).toBe(2);
  });
});

describe("fetchBoardTaskRows", () => {
  it("fetches only the named cards and reports ids the database did not return", async () => {
    const { client } = cappedSupabase({
      board_tasks: [raw({ id: "a" }), raw({ id: "b", position: 1 }), raw({ id: "other", idea_id: "idea-2" })],
      board_task_labels: [],
      workflow_suggestions: [],
    });
    const data = await fetchBoardTaskRows(client, "idea-1", ["a", "gone", "other"]);
    expect(data?.rows.map((r) => r.id)).toEqual(["a"]);
    expect([...(data?.missingIds ?? [])].sort()).toEqual(["gone", "other"]);
  });

  it("does nothing for an empty id list", async () => {
    const { client, requests } = cappedSupabase({});
    const data = await fetchBoardTaskRows(client, "idea-1", []);
    expect(data?.rows).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it("does not sign covers the caller already holds an address for", async () => {
    const createSignedUrls = vi.fn().mockResolvedValue({ data: [{ path: "new.png", signedUrl: "u" }], error: null });
    const { client } = cappedSupabase({
      board_tasks: [
        raw({ id: "a", cover_image_path: "old.png" }),
        raw({ id: "b", position: 1, cover_image_path: "new.png" }),
      ],
      board_task_labels: [],
      workflow_suggestions: [],
    });
    (client as unknown as { storage: unknown }).storage = { from: () => ({ createSignedUrls }) };
    const data = await fetchBoardTaskRows(client, "idea-1", ["a", "b"], new Set(["old.png"]));
    expect(createSignedUrls).toHaveBeenCalledWith(["new.png"], 86_400);
    expect(data?.coverImageUrls).toEqual({ "new.png": "u" });
  });
});

describe("patchBoardColumns", () => {
  it("replaces a changed card in place and keeps untouched columns by reference", () => {
    const cols = [col("c1", [card({ id: "a", title: "old" })]), col("c2", [card({ id: "z", column_id: "c2" })])];
    const out = patchBoardColumns(cols, [card({ id: "a", title: "new" })], []);
    expect(out[0].tasks[0].title).toBe("new");
    expect(out[1]).toBe(cols[1]);
  });

  it("moves a card between columns and orders by position then id", () => {
    const cols = [col("c1", [card({ id: "a" })]), col("c2", [card({ id: "b", column_id: "c2", position: 1000 })])];
    const out = patchBoardColumns(cols, [card({ id: "a", column_id: "c2", position: 500 })], []);
    expect(out[0].tasks).toHaveLength(0);
    expect(out[1].tasks.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("adds a new card", () => {
    const out = patchBoardColumns([col("c1", [])], [card({ id: "n", position: 5 })], []);
    expect(out[0].tasks.map((t) => t.id)).toEqual(["n"]);
  });

  it("removes missing cards and cards that came back archived", () => {
    const cols = [col("c1", [card({ id: "a" }), card({ id: "b", position: 1 }), card({ id: "c", position: 2 })])];
    const out = patchBoardColumns(cols, [card({ id: "b", position: 1, archived: true })], ["a"]);
    expect(out[0].tasks.map((t) => t.id)).toEqual(["c"]);
  });
});

describe("patchArchivedTasks and mergeArchivedIntoColumns", () => {
  it("adds newly archived cards, drops unarchived and missing ones", () => {
    const archived = [card({ id: "x", archived: true }), card({ id: "y", position: 1, archived: true })];
    const out = patchArchivedTasks(archived, [card({ id: "x" }), card({ id: "n", position: 2, archived: true })], ["y"]);
    expect(out.map((t) => t.id)).toEqual(["n"]);
  });

  it("shows archived cards in their column, but a card already in a column wins", () => {
    const cols = [col("c1", [card({ id: "a", archived: true })]), col("c2", [])];
    const out = mergeArchivedIntoColumns(cols, [
      card({ id: "a", archived: true }),
      card({ id: "b", column_id: "c2", archived: true }),
    ]);
    expect(out[0]).toBe(cols[0]);
    expect(out[1].tasks.map((t) => t.id)).toEqual(["b"]);
  });

  it("returns the same columns when nothing is loaded", () => {
    const cols = [col("c1", [])];
    expect(mergeArchivedIntoColumns(cols, null)).toBe(cols);
  });
});

describe("mergeSuggestionsForTasks", () => {
  it("replaces the indicators of refetched cards and keeps the rest", () => {
    const out = mergeSuggestionsForTasks(
      { a: { source: "auto", adjudicating: false }, b: { source: "auto", adjudicating: false } } as never,
      ["a"],
      {}
    );
    expect(Object.keys(out)).toEqual(["b"]);
  });
});
