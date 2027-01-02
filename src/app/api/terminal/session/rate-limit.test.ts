// Card f33a3621: reopening sessions after a crash was refused as "starting
// terminals too fast". These tests replay what really happened on 2 Jan 2027
// (real times and order, made-up ids) against a small in-memory
// `terminal_sessions` table that honours the route's own filters, so a limit
// that ignores them can't pass by accident.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const IDEA = "faed9703-f223-4a32-8f3b-1aee2f2ddefd";
const ME = "user-1";
const SOMEONE_ELSE = "user-2";

type Row = Record<string, unknown> & {
  sid: string;
  user_id: string;
  created_at: string;
  status: string;
  claude_session_id: string | null;
};

const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  /** Names of reads that should fail: "window" (recent rows) or "earlier" (rows before the window). */
  failing: new Set<string>(),
  nextSid: 1,
}));

/** PostgREST's own page size: a read silently stops here. */
const PAGE = 1000;

function sessionsTable() {
  const filters: ((r: Record<string, unknown>) => boolean)[] = [];
  const used = new Set<string>();
  let insertRow: Record<string, unknown> | null = null;
  let head = false;
  let max = PAGE;
  let single = false;
  let descending: boolean | null = null;
  const q = {
    select(_cols: string, opts?: { head?: boolean }) {
      head = opts?.head === true;
      return q;
    },
    insert(row: Record<string, unknown>) {
      insertRow = row;
      return q;
    },
    eq(col: string, v: unknown) {
      filters.push((r) => r[col] === v);
      return q;
    },
    in(col: string, vs: unknown[]) {
      filters.push((r) => vs.includes(r[col]));
      return q;
    },
    gte(col: string, v: string) {
      used.add("gte");
      filters.push((r) => String(r[col]) >= v);
      return q;
    },
    lt(col: string, v: string) {
      used.add("lt");
      filters.push((r) => String(r[col]) < v);
      return q;
    },
    order(_col: string, opts?: { ascending?: boolean }) {
      descending = opts?.ascending === false;
      return q;
    },
    limit(n: number) {
      max = Math.min(n, PAGE);
      return q;
    },
    maybeSingle() {
      single = true;
      return q;
    },
    then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
      const run = () => {
        if (insertRow) {
          db.rows.push({
            status: "active",
            created_at: new Date().toISOString(),
            claude_session_id: null,
            ...insertRow,
          });
          return { data: null, error: null };
        }
        if (used.has("lt") && db.failing.has("earlier")) return { data: null, count: null, error: { message: "earlier read failed" } };
        if (used.has("gte") && db.failing.has("window")) return { data: null, count: null, error: { message: "window read failed" } };
        const hit = db.rows.filter((r) => filters.every((f) => f(r)));
        if (descending !== null) {
          hit.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) * (descending ? -1 : 1));
        }
        const page = hit.slice(0, max);
        return { data: head ? null : single ? (page[0] ?? null) : page, count: hit.length, error: null };
      };
      return Promise.resolve().then(run).then(resolve, reject);
    },
  };
  return q;
}

function otherTable(result: unknown) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit", "maybeSingle"]) q[m] = () => q;
  q.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: result, error: null }).then(resolve);
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (t: string) =>
      t === "terminal_sessions" ? sessionsTable() : otherTable(t === "ideas" ? { id: IDEA, author_id: ME } : null),
    auth: { getUser: async () => ({ data: { user: { id: ME } }, error: null }) },
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/terminal/session-reap", () => ({
  reapExpiredSessions: async (_s: unknown, userId: string) => ({
    activeBefore: db.rows.filter((r) => r.user_id === userId && r.status === "active").length,
    reapedIds: [],
  }),
}));
vi.mock("../../../../../terminal/shared/session-token.mjs", () => ({
  mintSessionTokens: async () => ({
    sid: `sid-${db.nextSid++}`,
    idea: IDEA,
    exp: Date.now() + 60_000,
    browser: "b",
    bridge: "h",
  }),
  mintHelperToken: async () => "helper",
}));

import { POST } from "./route";
import { logger } from "@/lib/logger";

const conv = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (hms: string) => vi.setSystemTime(new Date(`2027-01-02T${hms}.000Z`));

function pastRow(claudeSessionId: string | null, createdAt: string, over: Partial<Row> = {}) {
  db.rows.push({
    sid: `old-${db.rows.length}`,
    user_id: ME,
    idea_id: IDEA,
    status: "ended",
    created_at: createdAt,
    claude_session_id: claudeSessionId,
    ...over,
  });
}

async function start(body: Record<string, unknown> = {}) {
  const res = await POST(
    new Request("http://localhost/api/terminal/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ideaId: IDEA, ...body }),
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, headers: res.headers };
}

function endAll() {
  for (const r of db.rows) r.status = "ended";
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("TERMINAL_SESSION_SECRET", "test-secret");
  vi.stubEnv("TERMINAL_SESSION_CAP", "50");
  db.rows = [];
  db.failing.clear();
  db.nextSid = 1;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("bringing sessions back is not limited like starting new ones", () => {
  it("replays 2 Jan 2027: four reopened, all end, the same four reopened, then three more: none refused", async () => {
    for (let n = 1; n <= 7; n++) pastRow(conv(n), "2027-01-02T09:00:00.000Z");
    const got: number[] = [];
    const reopen = async (time: string, n: number) => {
      at(time);
      got.push((await start({ resumeId: conv(n) })).status);
    };
    await reopen("10:38:58", 1);
    await reopen("10:39:05", 2);
    await reopen("10:39:12", 3);
    await reopen("10:39:35", 4);
    endAll(); // 10:40:23 to 10:40:25, the app update
    await reopen("10:40:53", 3);
    await reopen("10:41:00", 2);
    await reopen("10:41:07", 4);
    await reopen("10:41:12", 1);
    await reopen("10:41:42", 5);
    await reopen("10:41:47", 6);
    await reopen("10:42:10", 7); // the one that was refused
    expect(got).toEqual(Array(11).fill(200));
  });

  it.each(["claude", "codex", "antigravity"])("reopening a %s conversation still works once the new-session limit is used up", async (agent) => {
    at("10:00:00");
    pastRow(conv(1), "2027-01-01T09:00:00.000Z", { agent });
    for (let i = 0; i < 10; i++) expect((await start()).status).toBe(200);
    expect((await start({ resumeId: conv(1), ...(agent === "claude" ? {} : { agent }) })).status).toBe(200);
  });

  it("reopened sessions leave the whole allowance for new ones", async () => {
    at("10:00:00");
    for (let n = 1; n <= 6; n++) pastRow(conv(n), "2027-01-01T09:00:00.000Z");
    for (let n = 1; n <= 6; n++) expect((await start({ resumeId: conv(n) })).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await start()).status).toBe(200);
    expect((await start()).status).toBe(429);
  });
});

describe("new sessions stay limited", () => {
  it("refuses the 11th inside five minutes, says when to ask again, and that time is right", async () => {
    at("10:00:00");
    for (let i = 0; i < 10; i++) expect((await start()).status).toBe(200);
    at("10:01:00");
    const refused = await start();
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe("rate_limited");
    const wait = refused.body.retryAfterSeconds as number;
    expect(wait).toBeGreaterThanOrEqual(240);
    expect(wait).toBeLessThanOrEqual(245);
    expect(refused.headers.get("Retry-After")).toBe(String(wait));
    expect(db.rows).toHaveLength(10);

    vi.setSystemTime(new Date(Date.parse("2027-01-02T10:01:00.000Z") + wait * 1000));
    expect((await start()).status).toBe(200);
  });

  it("an id this user has no record of counts as new", async () => {
    at("10:00:00");
    for (let i = 0; i < 10; i++) expect((await start({ resumeId: conv(100 + i) })).status).toBe(200);
    expect((await start({ resumeId: conv(200) })).status).toBe(429);
  });

  it("someone else's conversation counts as new", async () => {
    at("10:00:00");
    pastRow(conv(1), "2027-01-01T09:00:00.000Z", { user_id: SOMEONE_ELSE });
    for (let i = 0; i < 10; i++) await start();
    expect((await start({ resumeId: conv(1) })).status).toBe(429);
  });

  it("a new session still counts after it has been given its conversation id", async () => {
    at("10:00:00");
    for (let i = 0; i < 10; i++) await start();
    db.rows.forEach((r, i) => (r.claude_session_id = conv(i + 1))); // what the Mac app reports a moment later
    expect((await start()).status).toBe(429);
  });
});

describe("a page reopening one conversation in a loop is stopped", () => {
  it("refuses the 6th opening in five minutes with its own reason, and lets other conversations through", async () => {
    pastRow(conv(1), "2027-01-01T09:00:00.000Z");
    pastRow(conv(2), "2027-01-01T09:00:00.000Z");
    at("10:00:00");
    for (let i = 0; i < 5; i++) {
      expect((await start({ resumeId: conv(1) })).status).toBe(200);
      endAll();
    }
    const refused = await start({ resumeId: conv(1) });
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe("rate_limited");
    expect(refused.body.error).toMatch(/This conversation/);
    expect(refused.body.retryAfterSeconds).toBeGreaterThan(0);
    expect((await start({ resumeId: conv(2) })).status).toBe(200);
    at("10:05:02");
    expect((await start({ resumeId: conv(1) })).status).toBe(200);
  });
});

describe("the other refusals still come first", () => {
  it("the cap on sessions running at once still refuses a reopen", async () => {
    vi.stubEnv("TERMINAL_SESSION_CAP", "2");
    at("10:00:00");
    for (let n = 1; n <= 3; n++) pastRow(conv(n), "2027-01-01T09:00:00.000Z");
    await start({ resumeId: conv(1) });
    await start({ resumeId: conv(2) });
    expect((await start({ resumeId: conv(3) })).body.code).toBe("cap_exceeded");
  });

  it("a conversation that is already open is still refused as open", async () => {
    at("10:00:00");
    pastRow(conv(1), "2027-01-01T09:00:00.000Z");
    await start({ resumeId: conv(1) });
    expect((await start({ resumeId: conv(1) })).body.code).toBe("conversation_live");
  });
});

describe("when a count can't be read", () => {
  it.each(["window", "earlier"])("the %s read failing lets the session start and is logged", async (which) => {
    at("10:00:00");
    for (let n = 1; n <= 11; n++) pastRow(conv(n), "2027-01-01T09:00:00.000Z");
    for (let n = 1; n <= 10; n++) pastRow(conv(n), "2027-01-02T09:59:00.000Z");
    db.failing.add(which);
    expect((await start({ resumeId: conv(11) })).status).toBe(200);
    expect(logger.error).toHaveBeenCalled();
  });
});
