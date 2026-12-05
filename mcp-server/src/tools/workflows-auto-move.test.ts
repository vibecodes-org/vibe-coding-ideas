import { describe, it, expect } from "vitest";
import type { McpContext } from "../context";
import { autoMoveToInProgress } from "./workflows";

// A tiny stateful fake of the three tables the first-claim auto-move touches.
// `onTaskRead` runs right after the task's column is read, so a test can
// simulate a person dragging the card in the gap before the write.
function makeFake(opts: { onTaskRead?: (task: { column_id: string }) => void } = {}) {
  const task = { id: "t1", column_id: "todo" };
  const columns = [
    { id: "todo", title: "To Do" },
    { id: "prog", title: "In Progress" },
    { id: "ver", title: "Verify" },
  ];
  const activity: unknown[] = [];

  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    let mode: "select" | "update" | "insert" = "select";
    let patch: Record<string, unknown> = {};
    let selected = "";
    const q: Record<string, unknown> = {};
    const result = () => {
      if (table === "board_columns") return { data: columns, error: null };
      if (table === "board_task_activity") return { data: null, error: null };
      return { data: null, error: null };
    };
    q.select = (cols: string) => {
      selected = cols;
      return q;
    };
    q.insert = (row: unknown) => {
      mode = "insert";
      activity.push(row);
      return q;
    };
    q.update = (p: Record<string, unknown>) => {
      mode = "update";
      patch = p;
      return q;
    };
    q.eq = (col: string, val: unknown) => {
      filters.push([col, val]);
      return q;
    };
    q.order = () => q;
    q.limit = () => q;
    const single = async () => {
      if (table === "board_tasks" && mode === "update") {
        const match = filters.every(([c, v]) => (task as Record<string, unknown>)[c] === v);
        if (!match) return { data: null, error: null };
        Object.assign(task, patch);
        return { data: { id: task.id }, error: null };
      }
      if (table === "board_tasks" && selected === "column_id") {
        const snapshot = { column_id: task.column_id };
        opts.onTaskRead?.(task);
        return { data: snapshot, error: null };
      }
      if (table === "board_tasks") return { data: null, error: null }; // empty target column
      return result();
    };
    q.single = single;
    q.maybeSingle = single;
    q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve);
    return q;
  }

  const ctx = { supabase: { from }, userId: "u1" } as unknown as McpContext;
  return { ctx, task, activity };
}

describe("autoMoveToInProgress", () => {
  it("moves the card to In Progress and logs it when nothing raced", async () => {
    const { ctx, task, activity } = makeFake();
    const moved = await autoMoveToInProgress(ctx, "t1", "idea1");
    expect(moved).toBe(true);
    expect(task.column_id).toBe("prog");
    expect(activity).toHaveLength(1);
  });

  it("does not drag the card back when a person moved it to Verify in the gap", async () => {
    const { ctx, task, activity } = makeFake({
      onTaskRead: (t) => {
        t.column_id = "ver"; // human drag lands between our read and our write
      },
    });
    const moved = await autoMoveToInProgress(ctx, "t1", "idea1");
    expect(moved).toBe(false);
    expect(task.column_id).toBe("ver");
    expect(activity).toHaveLength(0); // no false "moved" entry either
  });
});
