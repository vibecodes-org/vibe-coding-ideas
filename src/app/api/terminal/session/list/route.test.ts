// The session list the terminal chooser is built from (card 93f562ae): it must
// return EVERY active or recently finished row, because a read stops at 1,000
// rows without an error and a missing row is a session that can't be resumed.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const PAGE_CAP = 1000;
const NOW = Date.parse("2026-07-20T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;

const db = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  rows: [] as Record<string, unknown>[],
  /** Which read of terminal_sessions fails (0 = first page). */
  failPage: null as number | null,
  reads: [] as { or?: string; orders: string[] }[],
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: db.user } }) },
    from: (table: string) => {
      const read: { or?: string; orders: string[] } = { orders: [] };
      let range: [number, number] = [0, Infinity];
      let asked: string[] = [];
      const chain = {
        select: (columns: string) => ((asked = columns.split(",").map((c) => c.trim())), chain),
        eq: () => chain,
        in: () => chain,
        or: (filter: string) => ((read.or = filter), chain),
        order: (column: string) => (read.orders.push(column), chain),
        range: (from: number, to: number) => ((range = [from, to]), chain),
        then: (resolve: (v: unknown) => unknown) => {
          if (table === "ideas") return resolve({ data: [{ id: "idea-1", title: "Garden planner" }], error: null });
          const page = db.reads.push(read) - 1;
          if (page === db.failPage) return resolve({ data: null, error: { message: "boom" } });
          // Only the columns asked for, as the real database answers.
          const rows = db.rows.slice(range[0], range[1] + 1).slice(0, PAGE_CAP);
          return resolve({ data: rows.map((r) => Object.fromEntries(asked.map((c) => [c, r[c]]))), error: null });
        },
      };
      return chain;
    },
  }),
}));

vi.mock("@/lib/terminal/session-reap", () => ({ reapExpiredSessions: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { GET } from "./route";

const dbRow = (i: number) => ({
  sid: `sid-${i}`,
  idea_id: "idea-1",
  task_id: null,
  task_title: null,
  machine_label: null,
  cwd: "/projects/garden",
  claude_session_id: `convo-${i}`,
  display_name: null,
  auto_name: null,
  created_at: new Date(NOW - i * 60_000).toISOString(),
  status: "ended",
  ended_at: new Date(NOW - i * 60_000).toISOString(),
  agent: "claude",
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.assign(db, { user: { id: "user-1" }, rows: [dbRow(0)], failPage: null, reads: [] });
});
afterEach(() => vi.useRealTimers());

describe("GET /api/terminal/session/list", () => {
  it("asks for active sessions plus those that finished in the last 14 days", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).sessions).toMatchObject([{ sid: "sid-0", ideaId: "idea-1", ideaTitle: "Garden planner" }]);
    expect(db.reads[0].or).toBe(`status.eq.active,ended_at.gte.${new Date(NOW - 14 * DAY).toISOString()}`);
  });

  it("returns every row when there are more than one read can hold", async () => {
    db.rows = Array.from({ length: PAGE_CAP + 250 }, (_, i) => dbRow(i));
    const { sessions } = await (await GET()).json();
    expect(sessions).toHaveLength(PAGE_CAP + 250);
    expect(new Set(sessions.map((s: { sid: string }) => s.sid)).size).toBe(PAGE_CAP + 250);
    // A unique column settles ties, so no row falls between two pages.
    expect(db.reads[0].orders).toEqual(["created_at", "sid"]);
  });

  it("fails out loud when a later page can't be read, rather than returning a short list", async () => {
    db.rows = Array.from({ length: PAGE_CAP + 250 }, (_, i) => dbRow(i));
    db.failPage = 1;
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Couldn't load your sessions" });
  });

  // Card e90cd22f: the chooser, My sessions and the dock's own tabs all name a
  // session from this answer.
  it("returns the typed name, the automatic name, the card and the start time, each on its own", async () => {
    const createdAt = new Date(NOW).toISOString();
    db.rows = [
      { ...dbRow(0), task_id: "t1", task_title: "Add a print button", display_name: "Holiday menu", auto_name: "List sharing" },
    ];
    expect((await (await GET()).json()).sessions).toMatchObject([
      { taskId: "t1", taskTitle: "Add a print button", displayName: "Holiday menu", autoName: "List sharing", createdAt },
    ]);
  });

  it("refuses a visitor who isn't signed in", async () => {
    db.user = null;
    expect((await GET()).status).toBe(401);
    expect(db.reads).toEqual([]);
  });
});
