import { describe, it, expect, afterEach, vi } from "vitest";
import type { McpContext } from "../context";
import { cappedSupabase } from "../../../src/test/capped-supabase";
import { getBoardView, summariseBoardView, showBoardSchema, NOT_YOURS_MESSAGE, NO_BOARDS_MESSAGE } from "./board-view";

const ME = "00000000-0000-4000-a000-000000000001";
const OTHER = "00000000-0000-4000-a000-000000000002";
const MINE = "00000000-0000-4000-a000-000000000040";
const MINE_OLD = "00000000-0000-4000-a000-000000000041";
const THEIRS = "00000000-0000-4000-a000-000000000042";
const SHARED = "00000000-0000-4000-a000-000000000043";
const NOW = Date.parse("2026-12-04T12:00:00Z");

type Row = Record<string, unknown>;

function task(n: number, col: string, over: Row = {}): Row {
  return {
    id: `t-${String(n).padStart(4, "0")}`,
    idea_id: MINE,
    task_number: n,
    title: `Card ${n}`,
    column_id: col,
    position: n,
    archived: false,
    updated_at: "2026-12-01T00:00:00Z",
    workflow_step_total: 0,
    workflow_step_completed: 0,
    workflow_step_failed: 0,
    workflow_step_awaiting_approval: 0,
    workflow_step_in_progress: 0,
    workflow_step_started_at: null,
    last_activity_at: null,
    workflow_active_step_title: null,
    workflow_active_agent_name: null,
    workflow_template_name: null,
    ...over,
  };
}

function makeCtx(tables: Record<string, Row[]>) {
  const { client, requests } = cappedSupabase({
    ideas: [
      { id: MINE, title: "My board", author_id: ME, status: "open", updated_at: "2026-11-01T00:00:00Z" },
      { id: MINE_OLD, title: "Quiet board", author_id: ME, status: "open", updated_at: "2026-10-01T00:00:00Z" },
      { id: THEIRS, title: "Someone else's public board", author_id: OTHER, status: "open", updated_at: "2026-12-03T00:00:00Z" },
      { id: SHARED, title: "Shared with me", author_id: OTHER, status: "open", updated_at: "2026-09-01T00:00:00Z" },
    ],
    collaborators: [{ idea_id: SHARED, user_id: ME }],
    board_columns: [
      { id: "c-todo", idea_id: MINE, title: "To Do", position: 0, is_done_column: false },
      { id: "c-done", idea_id: MINE, title: "Done", position: 1, is_done_column: true },
      { id: "c-q", idea_id: MINE_OLD, title: "Todo", position: 0, is_done_column: false },
      { id: "c-t", idea_id: THEIRS, title: "Secret", position: 0, is_done_column: false },
      { id: "c-s", idea_id: SHARED, title: "Shared col", position: 0, is_done_column: false },
    ],
    board_tasks: [],
    board_labels: [],
    board_task_labels: [],
    ...tables,
  });
  return { ctx: { supabase: client, userId: ME } as McpContext, requests };
}

describe("getBoardView: which board", () => {
  it("shows the named board", async () => {
    const { ctx } = makeCtx({});
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    expect(view.status).toBe("ok");
    if (view.status === "ok") expect(view.board.title).toBe("My board");
  });

  it("shows a board the user was added to", async () => {
    const { ctx } = makeCtx({});
    const view = await getBoardView(ctx, { idea_id: SHARED }, NOW);
    expect(view.status).toBe("ok");
  });

  it("refuses a board the user is not on, even though it is readable, and returns no card data", async () => {
    const { ctx } = makeCtx({
      board_tasks: [task(1, "c-t", { idea_id: THEIRS, title: "Secret plan" })],
    });
    const view = await getBoardView(ctx, { idea_id: THEIRS }, NOW);
    expect(view).toEqual({ status: "not_yours", message: NOT_YOURS_MESSAGE });
    expect(JSON.stringify(view)).not.toContain("Secret");
  });

  it("gives the same refusal for a board that does not exist", async () => {
    const { ctx } = makeCtx({});
    const view = await getBoardView(ctx, { idea_id: "00000000-0000-4000-a000-0000000000ff" }, NOW);
    expect(view.status).toBe("not_yours");
  });

  it("with no board named, picks the board with the newest card activity", async () => {
    const { ctx } = makeCtx({
      board_tasks: [
        task(1, "c-q", { idea_id: MINE_OLD, updated_at: "2026-12-04T10:00:00Z" }),
        task(2, "c-todo", { updated_at: "2026-11-20T00:00:00Z" }),
        task(3, "c-t", { idea_id: THEIRS, updated_at: "2026-12-04T11:00:00Z" }),
      ],
    });
    const view = await getBoardView(ctx, {}, NOW);
    expect(view.status === "ok" && view.board.title).toBe("Quiet board");
  });

  it("never picks a board the user is not on", async () => {
    const { ctx } = makeCtx({
      board_tasks: [task(3, "c-t", { idea_id: THEIRS, updated_at: "2026-12-04T11:00:00Z" })],
    });
    const view = await getBoardView(ctx, {}, NOW);
    expect(view.status === "ok" && view.board.title).not.toBe("Someone else's public board");
  });

  it("says so plainly when the user has no boards", async () => {
    const { ctx } = makeCtx({ ideas: [], collaborators: [], board_columns: [] });
    const view = await getBoardView(ctx, {}, NOW);
    expect(view).toEqual({ status: "no_boards", message: NO_BOARDS_MESSAGE });
  });
});

describe("getBoardView: content", () => {
  it("caps each column at 5 cards in board order and counts the rest", async () => {
    const tasks = Array.from({ length: 9 }, (_, i) => task(i + 1, "c-todo"));
    const { ctx } = makeCtx({ board_tasks: tasks });
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    if (view.status !== "ok") throw new Error("expected ok");
    const todo = view.columns[0];
    expect(todo.total).toBe(9);
    expect(todo.cards.map((c) => c.number)).toEqual([1, 2, 3, 4, 5]);
    expect(todo.more).toBe(4);
    expect(view.columns[1].more).toBe(0);
    expect(view.columns[1].is_done_column).toBe(true);
  });

  it("counts every live card on a board bigger than one database page", async () => {
    const tasks = Array.from({ length: 1045 }, (_, i) => task(i + 1, "c-todo"));
    const { ctx } = makeCtx({ board_tasks: tasks });
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    if (view.status !== "ok") throw new Error("expected ok");
    expect(view.columns[0].total).toBe(1045);
    expect(view.columns[0].more).toBe(1040);
  });

  it("leaves archived cards out of the cards and the count", async () => {
    const { ctx } = makeCtx({
      board_tasks: [task(1, "c-todo"), task(2, "c-todo", { archived: true })],
    });
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    if (view.status !== "ok") throw new Error("expected ok");
    expect(view.columns[0].total).toBe(1);
  });

  it("returns names and colours for up to 3 labels and counts the rest", async () => {
    const { ctx } = makeCtx({
      board_tasks: [task(1, "c-todo")],
      board_labels: ["a", "b", "c", "d", "e"].map((n, i) => ({
        id: `l-${n}`,
        idea_id: MINE,
        name: `Label ${n}`,
        color: i === 0 ? "violet" : "zinc",
      })),
      board_task_labels: ["a", "b", "c", "d", "e"].map((n) => ({ task_id: "t-0001", label_id: `l-${n}` })),
    });
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    if (view.status !== "ok") throw new Error("expected ok");
    const card = view.columns[0].cards[0];
    expect(card.labels).toHaveLength(3);
    expect(card.labels[0]).toEqual({ name: "Label a", color: "violet" });
    expect(card.more_labels).toBe(2);
  });

  it("maps workflow state with the website's wording", async () => {
    const { ctx } = makeCtx({
      board_tasks: [
        task(1, "c-todo", { workflow_step_total: 4, workflow_step_awaiting_approval: 1, workflow_active_step_title: "Plan" }),
        task(2, "c-todo", {
          workflow_step_total: 4,
          workflow_step_completed: 1,
          workflow_step_in_progress: 1,
          workflow_step_started_at: "2026-12-04T11:30:00Z",
          workflow_active_step_title: "Build",
        }),
        task(3, "c-todo", { workflow_step_total: 4, workflow_step_completed: 2, workflow_step_failed: 1, workflow_active_step_title: "Code review" }),
        task(4, "c-todo", { workflow_step_total: 4, workflow_step_completed: 4 }),
        task(5, "c-todo", { workflow_step_total: 4, workflow_template_name: "Feature Development" }),
        task(6, "c-done"),
      ],
    });
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    if (view.status !== "ok") throw new Error("expected ok");
    const wf = view.columns[0].cards.map((c) => c.workflow);
    expect(wf[0]).toMatchObject({ state: "approval", label: "Plan needs approval", done: 0, total: 4 });
    expect(wf[1]).toMatchObject({ state: "active", label: "Build · working 30m" });
    expect(wf[2]).toMatchObject({ state: "failed", label: "Code review failed" });
    expect(wf[3]).toMatchObject({ state: "complete", done: 4, total: 4 });
    expect(wf[4]).toMatchObject({ state: "idle", label: "Feature Development" });
    expect(view.columns[1].cards[0].workflow).toBeNull();
  });

  it("shows a long step as working while there is activity, and stale only from the last activity", async () => {
    // Real times from the live boards, 2 Jan 2027 (board card 1202).
    const running = { workflow_step_total: 4, workflow_step_in_progress: 1, workflow_active_step_title: "Build" };
    const { ctx, requests } = makeCtx({
      board_tasks: [
        task(180, "c-todo", { ...running, workflow_step_started_at: "2027-01-01T10:19:45.247Z", last_activity_at: "2027-01-02T07:37:15.979Z" }),
        task(183, "c-todo", { ...running, workflow_step_started_at: "2027-01-01T13:01:52.705Z", last_activity_at: "2027-01-01T21:16:55.986Z" }),
      ],
    });
    const view = await getBoardView(ctx, { idea_id: MINE }, new Date("2027-01-02T07:46:00Z").getTime());
    if (view.status !== "ok") throw new Error("expected ok");
    const wf = view.columns[0].cards.map((c) => c.workflow);
    expect(wf[0]).toMatchObject({ state: "active", label: "Build · working 21h" });
    expect(wf[1]).toMatchObject({ state: "stale", label: "Build stale · 10h" });
    // The stand-in returns whole rows; the real database returns only what is asked for.
    expect(requests.find((r) => r.table === "board_tasks")?.columns).toContain("last_activity_at");
  });

  it("links to the board on the website", async () => {
    const { ctx } = makeCtx({});
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    if (view.status !== "ok") throw new Error("expected ok");
    expect(view.board.url).toBe(`https://vibecodes.co.uk/ideas/${MINE}/board`);
  });

  describe("website address from the environment", () => {
    afterEach(() => vi.unstubAllEnvs());
    for (const blank of ["", "   "]) {
      it(`falls back to the full https link when the value is ${JSON.stringify(blank)}`, async () => {
        vi.stubEnv("NEXT_PUBLIC_APP_URL", blank);
        const { ctx } = makeCtx({});
        const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
        if (view.status !== "ok") throw new Error("expected ok");
        expect(view.board.url).toBe(`https://vibecodes.co.uk/ideas/${MINE}/board`);
      });
    }
    it("uses a set value and drops trailing slashes", async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test//");
      const { ctx } = makeCtx({});
      const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
      if (view.status !== "ok") throw new Error("expected ok");
      expect(view.board.url).toBe(`https://example.test/ideas/${MINE}/board`);
    });
  });
});

describe("getBoardView: read-only", () => {
  it("makes no writes and creates no columns, even for a board with none", async () => {
    const { ctx, requests } = makeCtx({ board_columns: [] });
    const spy = ctx.supabase as unknown as { from: (t: string) => Record<string, unknown> };
    const writes: string[] = [];
    const realFrom = spy.from;
    spy.from = (t: string) => {
      const chain = realFrom(t);
      return new Proxy(chain, {
        get(target, prop: string) {
          if (["insert", "update", "upsert", "delete", "rpc"].includes(prop)) writes.push(`${t}.${prop}`);
          return target[prop];
        },
      });
    };
    const view = await getBoardView(ctx, { idea_id: MINE }, NOW);
    expect(view.status === "ok" && view.columns).toEqual([]);
    expect(writes).toEqual([]);
    expect(requests.length).toBeGreaterThan(0);
  });
});

describe("summariseBoardView and the schema", () => {
  it("gives a plain text summary a terminal can read", async () => {
    const { ctx } = makeCtx({ board_tasks: Array.from({ length: 7 }, (_, i) => task(i + 1, "c-todo")) });
    const text = summariseBoardView(await getBoardView(ctx, { idea_id: MINE }, NOW));
    expect(text).toContain('Board "My board"');
    expect(text).toContain("- To Do: 7 cards");
    expect(text).toContain("+2 more");
    expect(text).toContain("- Done (done): 0 cards");
  });

  it("passes a refusal through as its message", () => {
    expect(summariseBoardView({ status: "not_yours", message: NOT_YOURS_MESSAGE })).toBe(NOT_YOURS_MESSAGE);
  });

  it("accepts no argument, and rejects a non-uuid", () => {
    expect(showBoardSchema.safeParse({}).success).toBe(true);
    expect(showBoardSchema.safeParse({ idea_id: "nope" }).success).toBe(false);
  });
});
