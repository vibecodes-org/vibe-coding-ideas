import { describe, it, expect } from "vitest";
import type { McpContext } from "../context";
import { autoMoveToInProgress, autoMoveToVerify } from "./workflows";

// A tiny stateful fake of the three tables the first-claim auto-move touches.
// `onTaskRead` runs right after the task's column is read, so a test can
// simulate a person dragging the card in the gap before the write.
function makeFake(
  opts: { onTaskRead?: (task: { column_id: string }) => void; startColumn?: string; noVerify?: boolean } = {}
) {
  const task: Record<string, unknown> & { id: string; column_id: string } = {
    id: "t1",
    column_id: opts.startColumn ?? "todo",
    working_started_at: "2026-12-08T10:00:00Z",
  };
  const columns = [
    { id: "todo", title: "To Do" },
    { id: "prog", title: "In Progress" },
    { id: "ver", title: "Verify" },
    { id: "done", title: "Done" },
  ].filter((c) => !(opts.noVerify && c.id === "ver"));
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

describe("autoMoveToVerify (card 1135: finished card goes to Verify whatever tool ran it)", () => {
  it("moves a card sitting in In Progress to Verify and logs it", async () => {
    const { ctx, task, activity } = makeFake({ startColumn: "prog" });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(true);
    expect(task.column_id).toBe("ver");
    expect(activity).toHaveLength(1);
  });

  it("clears working_started_at, as move_task does when a card leaves In Progress", async () => {
    const { ctx, task } = makeFake({ startColumn: "prog" });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(true);
    expect(task.working_started_at).toBeNull();
  });

  it("leaves a card already in Done alone", async () => {
    const { ctx, task } = makeFake({ startColumn: "done" });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(false);
    expect(task.column_id).toBe("done");
  });

  it("leaves a card already in Verify alone", async () => {
    const { ctx, activity } = makeFake({ startColumn: "ver" });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(false);
    expect(activity).toHaveLength(0);
  });

  it("leaves a card a person parked in To Do alone", async () => {
    const { ctx, task } = makeFake({ startColumn: "todo" });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(false);
    expect(task.column_id).toBe("todo");
  });

  it("does nothing when the board has no Verify column", async () => {
    const { ctx, task } = makeFake({ startColumn: "prog", noVerify: true });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(false);
    expect(task.column_id).toBe("prog");
  });

  it("does not overwrite a person's drag to Done in the gap", async () => {
    const { ctx, task, activity } = makeFake({
      startColumn: "prog",
      onTaskRead: (t) => {
        t.column_id = "done";
      },
    });
    expect(await autoMoveToVerify(ctx, "t1", "idea1")).toBe(false);
    expect(task.column_id).toBe("done");
    expect(activity).toHaveLength(0);
  });
});
