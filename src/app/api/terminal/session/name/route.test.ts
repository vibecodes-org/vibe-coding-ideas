// Card e90cd22f: a session names its own tab. Real signed bridge tokens, and a
// stand-in table that applies the filters the route sends, so a missing one shows.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { type FakeCall, type FakeResult } from "@/test/fake-supabase";
import { mintSessionTokens } from "../../../../../../terminal/shared/session-token.mjs";

const SECRET = "test-secret";
const SID = "11111111-2222-4333-8444-555555555555";
const OTHER_SID = "99999999-2222-4333-8444-555555555555";
const IDEA = "faed9703-f223-4a32-8f3b-1aee2f2ddefd";
const OWNER = "user-1";

type Row = Record<string, string | null>;
const { state, log } = vi.hoisted(() => ({
  state: { rows: [] as Record<string, string | null>[], failOn: null as string | null, endBeforeSave: false },
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

function answer(call: FakeCall): FakeResult {
  if (state.failOn === call.op && call.columns?.includes("auto_name")) return { data: null, error: { message: "boom" } };
  if (call.op === "update" && state.endBeforeSave) for (const r of state.rows) r.status = "ended";
  const hits = state.rows.filter((r) =>
    call.filters.every(([verb, args]) => {
      const [column, value] = args as [string, string];
      return verb !== "eq" || r[column] === value;
    }),
  );
  if (call.op === "update") for (const r of hits) Object.assign(r, call.payload);
  // As in the real client: an update hands rows back only when .select() was chained.
  if (!call.columns) return { data: null, error: null };
  return { data: hits[0] ? { ...hits[0] } : null, error: null };
}

vi.mock("@supabase/supabase-js", async () => {
  const { fakeSupabase } = await import("@/test/fake-supabase");
  return { createClient: () => fakeSupabase({ tables: { terminal_sessions: answer } }).client };
});
vi.mock("@/lib/logger", () => ({ logger: log }));

import { POST } from "./route";

const row = (over: Row = {}): Row => ({
  sid: SID,
  user_id: OWNER,
  idea_id: IDEA,
  status: "active",
  expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  display_name: null,
  auto_name: null,
  task_title: null,
  ...over,
});

const token = async (sub = OWNER, sid = SID) => (await mintSessionTokens({ sub, idea: IDEA, sid, secret: SECRET })).bridge;

async function post(body: Record<string, unknown>) {
  const res = await POST(
    new Request("http://localhost/api/terminal/session/name", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.stubEnv("TERMINAL_SESSION_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
  state.rows = [row(), row({ sid: OTHER_SID })];
  state.failOn = null;
  state.endBeforeSave = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("POST /api/terminal/session/name", () => {
  it("saves a cleaned name on this session only, and leaves everything else alone", async () => {
    const before = structuredClone(state.rows);
    const res = await post({ sid: SID, token: await token(), name: " List\n\u001b[31msharing\u202e " });
    expect(res).toEqual({ status: 200, body: { named: true, typed: false, ownName: "List sharing" } });
    expect(state.rows[0]).toEqual({ ...before[0], auto_name: "List sharing" });
    expect(state.rows[1]).toEqual(before[1]);
  });

  it("replaces an earlier automatic name", async () => {
    state.rows = [row({ auto_name: "List sharing" })];
    await post({ sid: SID, token: await token(), name: "Invoice export" });
    expect(state.rows[0].auto_name).toBe("Invoice export");
  });

  it("never touches a name the person typed, and says there is one", async () => {
    state.rows = [row({ display_name: "Holiday menu" })];
    const res = await post({ sid: SID, token: await token(), name: "Invoice export" });
    expect(res.body).toEqual({ named: true, typed: true, ownName: null });
    expect(state.rows[0]).toMatchObject({ display_name: "Holiday menu", auto_name: "Invoice export" });
  });

  it("a card's session saves the name but isn't told to keep it up to date", async () => {
    state.rows = [row({ task_title: "Add a print button" })];
    const res = await post({ sid: SID, token: await token(), name: "Holiday menu" });
    expect(res.body).toEqual({ named: true, typed: false, ownName: null });
    expect(state.rows[0].auto_name).toBe("Holiday menu");
  });

  it("without a name, only answers whether there is one", async () => {
    const ask = async () => (await post({ sid: SID, token: await token() })).body;
    for (const [over, want] of [
      [{}, { named: false, typed: false, ownName: null }],
      [{ display_name: " ", auto_name: "", task_title: null }, { named: false, typed: false, ownName: null }],
      [{ auto_name: "List sharing" }, { named: true, typed: false, ownName: "List sharing" }],
      [{ task_title: "Add a print button" }, { named: true, typed: false, ownName: null }],
      [{ auto_name: "List sharing", task_title: "Add a print button" }, { named: true, typed: false, ownName: null }],
      [{ auto_name: "List sharing", display_name: "Holiday menu" }, { named: true, typed: true, ownName: null }],
      [{ display_name: "Holiday menu" }, { named: true, typed: true, ownName: null }],
    ] as [Row, unknown][]) {
      const only = row(over);
      state.rows = [only];
      expect(await ask()).toEqual(want);
      expect(state.rows[0]).toEqual(row({ ...over, expires_at: only.expires_at }));
    }
  });

  it("refuses a bad token, another person's token, and a token for another session", async () => {
    const before = structuredClone(state.rows);
    for (const t of ["nope", await token("someone-else"), await token(OWNER, OTHER_SID)]) {
      expect((await post({ sid: SID, token: t, name: "Mine now" })).status).toBe(401);
    }
    expect(state.rows).toEqual(before);
  });

  it("refuses an ended or expired session", async () => {
    const dead: Row[] = [{ status: "ended" }, { expires_at: new Date(Date.now() - 1000).toISOString() }];
    for (const over of dead) {
      state.rows = [row(over)];
      expect((await post({ sid: SID, token: await token(), name: "Too late" })).status).toBe(409);
      expect(state.rows[0].auto_name).toBeNull();
    }
  });

  it("notices when the session ended just before the save, instead of claiming it worked", async () => {
    state.endBeforeSave = true;
    const res = await post({ sid: SID, token: await token(), name: "List sharing" });
    expect(res).toEqual({ status: 409, body: { error: "session-not-active" } });
  });

  it("refuses an empty, invisible, over-long or non-text name", async () => {
    for (const name of ["", "  \n", "\u202e\u200b", "a".repeat(1001), 7]) {
      expect((await post({ sid: SID, token: await token(), name })).status).toBe(400);
    }
    expect(state.rows[0].auto_name).toBeNull();
  });

  it("answers 500 when the database fails, and never logs the name", async () => {
    state.failOn = "update";
    expect((await post({ sid: SID, token: await token(), name: "Secret project" })).status).toBe(500);
    state.failOn = "select";
    expect((await post({ sid: SID, token: await token() })).status).toBe(500);
    const logged = JSON.stringify([log.error, log.warn, log.info, log.debug].map((f) => f.mock.calls));
    expect(logged).toContain("boom");
    expect(logged).not.toContain("Secret project");
  });
});
