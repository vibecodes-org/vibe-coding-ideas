import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/workflow-helpers", () => ({
  checkAndApplyAutoRules: vi.fn(),
  checkAutoRuleWorkflow: vi.fn(),
  removeAutoRuleWorkflow: vi.fn(),
}));
vi.mock("@/actions/workflow-templates", () => ({
  applyWorkflowTemplate: vi.fn(),
  applyWorkflowTemplateWithContext: vi.fn(),
}));

// Stateful fake of board_tasks that honours the eq/is filters on update, and
// lets a test change the row between the action's read and its write (the race).
type Row = { id: string; idea_id: string; column_id: string; assignee_id: string | null };
let row: Row;
let afterRead: (() => void) | null;
let writes: Array<Record<string, unknown>>;

function from(table: string) {
  const filters: Array<[string, "eq" | "is", unknown]> = [];
  let patch: Record<string, unknown> | null = null;
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.update = (p: Record<string, unknown>) => {
    patch = p;
    return q;
  };
  q.eq = (c: string, v: unknown) => {
    filters.push([c, "eq", v]);
    return q;
  };
  q.is = (c: string, v: unknown) => {
    filters.push([c, "is", v]);
    return q;
  };
  const resolve = async () => {
    if (table === "board_columns") return { data: { title: "In Progress" }, error: null };
    if (table === "users") return { data: null, error: null };
    if (table !== "board_tasks") return { data: null, error: null };
    if (patch) {
      const ok = filters.every(([c, , v]) => (row as Record<string, unknown>)[c] === v);
      if (!ok) return { data: null, error: null };
      writes.push(patch);
      Object.assign(row, patch);
      return { data: { id: row.id }, error: null };
    }
    const snapshot = { ...row };
    afterRead?.();
    return { data: snapshot, error: null };
  };
  q.maybeSingle = resolve;
  q.single = resolve;
  q.then = (res: (v: unknown) => unknown) => resolve().then(res);
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: (t: string) => from(t),
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
  }),
}));

import { moveBoardTask, updateBoardTask } from "./board";

beforeEach(() => {
  row = { id: "t1", idea_id: "i1", column_id: "todo", assignee_id: null };
  afterRead = null;
  writes = [];
});

describe("moveBoardTask — concurrent move", () => {
  it("moves the card when nothing raced", async () => {
    await moveBoardTask("t1", "i1", "prog", 1000);
    expect(row.column_id).toBe("prog");
  });

  it("refuses to overwrite a move that landed after the read", async () => {
    afterRead = () => {
      row.column_id = "done"; // someone else (or an agent) moved it first
    };
    await expect(moveBoardTask("t1", "i1", "prog", 1000)).rejects.toThrow(/moved by someone else/);
    expect(row.column_id).toBe("done");
    expect(writes).toHaveLength(0);
  });
});

describe("updateBoardTask — concurrent assignment", () => {
  it("assigns when nothing raced", async () => {
    await updateBoardTask("t1", "i1", { assignee_id: "alice" });
    expect(row.assignee_id).toBe("alice");
  });

  it("refuses to overwrite an assignment that landed after the read", async () => {
    afterRead = () => {
      row.assignee_id = "bob";
    };
    await expect(updateBoardTask("t1", "i1", { assignee_id: "alice" })).rejects.toThrow(
      /already assigned by someone else/
    );
    expect(row.assignee_id).toBe("bob");
  });

  it("non-assignee edits are not guarded and still apply", async () => {
    await updateBoardTask("t1", "i1", { title: "New title" });
    expect(writes).toEqual([{ title: "New title" }]);
  });
});
