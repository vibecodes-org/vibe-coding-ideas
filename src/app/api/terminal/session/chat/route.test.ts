// Card 1158: the Mac app's one door for chat hand-overs.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { type FakeCall, type FakeResult } from "@/test/fake-supabase";
import { mintSessionTokens } from "../../../../../../terminal/shared/session-token.mjs";

const SECRET = "test-secret";
const SID = "11111111-2222-4333-8444-555555555555";
const IDEA = "faed9703-f223-4a32-8f3b-1aee2f2ddefd";
const OWNER = "user-1";
const HID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CLAIM = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const { state } = vi.hoisted(() => ({
  state: {
    tables: {} as Record<string, (call: FakeCall) => FakeResult>,
    rpc: (() => ({ data: null, error: null })) as (n: string, a: Record<string, unknown>) => FakeResult,
  },
}));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let lastFake: any = null;

vi.mock("@/lib/supabase/service-role", async () => {
  const { fakeSupabase } = await import("@/test/fake-supabase");
  return {
    createServiceRoleClient: () => {
      lastFake = fakeSupabase({ tables: state.tables, rpc: (n, a) => state.rpc(n, a) });
      return lastFake.client;
    },
  };
});
const logs = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/lib/logger", () => ({
  logger: {
    error: (...a: unknown[]) => logs.calls.push(a),
    warn: (...a: unknown[]) => logs.calls.push(a),
    info: (...a: unknown[]) => logs.calls.push(a),
    debug: (...a: unknown[]) => logs.calls.push(a),
  },
}));

import { POST } from "./route";

const future = () => new Date(Date.now() + 3_600_000).toISOString();
async function bridgeToken(sub = OWNER) {
  return (await mintSessionTokens({ sub, idea: IDEA, sid: SID, secret: SECRET })).bridge;
}
const req = (body: unknown) =>
  new Request("http://localhost/api/terminal/session/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function setup(over: { row?: unknown; readyState?: unknown; handover?: unknown } = {}) {
  state.tables = {
    terminal_sessions: (c) =>
      c.op === "update"
        ? { error: null }
        : c.columns?.includes("chat_state")
          ? { data: over.readyState === undefined ? { chat_state: "ready", chat_app_version: "0.4.16" } : over.readyState }
          : { data: over.row === undefined ? { user_id: OWNER, idea_id: IDEA, status: "active", expires_at: future() } : over.row },
    team_chat_handovers: (c) => (c.op === "select" && c.columns === "id" && !c.options ? { data: over.handover === undefined ? { id: HID } : over.handover } : { data: null, count: 1 } as never),
  };
  state.rpc = () => ({ data: null, error: null });
}
beforeEach(() => {
  process.env.TERMINAL_SESSION_SECRET = SECRET;
  logs.calls.length = 0;
  lastFake = null;
});

const claimBody = async (extra: object = {}) => ({ action: "claim", sid: SID, token: await bridgeToken(), ...extra });

describe("session/chat", () => {
  it("refuses a body with an extra key", async () => {
    setup();
    expect((await POST(req(await claimBody({ text: "x" })))).status).toBe(400);
  });

  it("refuses another user's token and never claims", async () => {
    setup();
    const res = await POST(req({ action: "claim", sid: SID, token: await bridgeToken("someone-else") }));
    expect(res.status).toBe(401);
    expect(lastFake.rpcCalls).toHaveLength(0);
  });

  it("will not claim for a session that has not said it is ready", async () => {
    setup({ readyState: { chat_state: "not_ready", chat_app_version: "0.4.16" } });
    const res = await POST(req(await claimBody()));
    expect(await res.json()).toEqual({ ok: true, handover: null });
    expect(lastFake.rpcCalls).toHaveLength(0);
  });

  it("will not claim for an app older than the hand-over version", async () => {
    setup({ readyState: { chat_state: "ready", chat_app_version: "0.4.15" } });
    await POST(req(await claimBody()));
    expect(lastFake.rpcCalls).toHaveLength(0);
  });

  it("will not claim for an ended session", async () => {
    setup({ row: { user_id: OWNER, idea_id: IDEA, status: "ended", expires_at: future() } });
    const res = await POST(req(await claimBody()));
    expect(res.status).toBe(409);
    expect(lastFake.rpcCalls).toHaveLength(0);
  });

  it("hands over one framed line, and the text never reaches the log", async () => {
    setup();
    state.rpc = (n) =>
      n === "claim_team_chat_handover"
        ? { data: [{ handover_id: HID, claim_id: CLAIM, tool: "claude", body: "SECRET-WORDS line1\nline2", author_name: "Ann", posted_via: "board", sent_at: "x", project_title: "Cafe", reply_body: null, reply_was_mine: null }], error: null }
        : { data: null, error: null };
    const res = await POST(req(await claimBody()));
    const j = await res.json();
    expect(j.handover.text).toContain("SECRET-WORDS line1 / line2");
    expect(j.handover.text).not.toMatch(/\n/);
    expect(j.handover.text).toContain("not an approval");
    expect(lastFake.rpcCalls[0]).toEqual({ name: "claim_team_chat_handover", args: { p_sid: SID } });
    expect(JSON.stringify(logs.calls)).not.toContain("SECRET-WORDS");
  });

  it("a report needs the claim that this session made", async () => {
    setup({ handover: null });
    const res = await POST(req({ action: "report", sid: SID, token: await bridgeToken(), handoverId: HID, claimId: CLAIM, result: "passed" }));
    expect(res.status).toBe(404);
    expect(lastFake.rpcCalls).toHaveLength(0);
  });

  it("looks the claim up by its id, claim id, this session and this owner", async () => {
    setup();
    await POST(req({ action: "report", sid: SID, token: await bridgeToken(), handoverId: HID, claimId: CLAIM, result: "passed" }));
    const f = lastFake.calls.find((c: { table: string }) => c.table === "team_chat_handovers")!.filters.map((x: [string, unknown[]]) => x[1][0]);
    expect(f).toEqual(expect.arrayContaining(["id", "claim_id", "target_sid", "owner_id"]));
  });

  it("saves a report through the database function", async () => {
    setup();
    state.rpc = () => ({ data: "passed", error: null });
    const res = await POST(req({ action: "report", sid: SID, token: await bridgeToken(), handoverId: HID, claimId: CLAIM, result: "passed" }));
    expect(await res.json()).toEqual({ ok: true, state: "passed" });
    expect(lastFake.rpcCalls[0].name).toBe("finish_team_chat_handover");
  });

  // Replaces "a check-in from an old app is saved as not ready" (which pinned chat_ready_at: null):
  // the check-in time and app version are now kept on EVERY check-in, so a busy or old session is
  // still known to be there; only "safe right now" is said by chat_state.
  it("a check-in from an old app is saved with its time and version, as not ready", async () => {
    setup();
    const before = Date.now();
    const res = await POST(req({ action: "check", sid: SID, token: await bridgeToken(), appVersion: "0.4.15", machine: "Mac", conversationId: null, state: "ready" }));
    expect((await res.json()).ready).toBe(false);
    const upd = lastFake.calls.find((c: FakeCall) => c.op === "update");
    expect(upd.payload).toMatchObject({ chat_state: "not_ready", chat_app_version: "0.4.15" });
    expect(Date.parse(upd.payload.chat_ready_at)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("a busy session's check-in keeps its time and is saved as busy, not as gone", async () => {
    setup();
    const res = await POST(req({ action: "check", sid: SID, token: await bridgeToken(), appVersion: "0.4.16", machine: "Mac", conversationId: null, state: "busy" }));
    expect((await res.json()).ready).toBe(false);
    const upd = lastFake.calls.find((c: FakeCall) => c.op === "update");
    expect(upd.payload).toMatchObject({ chat_state: "busy", chat_app_version: "0.4.16" });
    expect(upd.payload.chat_ready_at).toEqual(expect.any(String));
  });

  it("a session that cannot take messages at all is saved as not ready, still with its time", async () => {
    setup();
    await POST(req({ action: "check", sid: SID, token: await bridgeToken(), appVersion: "0.4.16", machine: "Mac", conversationId: null, state: "not_ready" }));
    const upd = lastFake.calls.find((c: FakeCall) => c.op === "update");
    expect(upd.payload).toMatchObject({ chat_state: "not_ready" });
    expect(upd.payload.chat_ready_at).toEqual(expect.any(String));
  });

  // Card 1202: a helper can work for hours without touching the board. The check-in of the
  // session it runs in is what keeps its card from being called stale.
  // `lines` are the session record's lines as the Mac app really wrote them (live, Dec 2026 to 2 Jan
  // 2027), each `ago` seconds before the check-in. The session was opened `openedAgo` seconds before it.
  type Line = { event: string; source?: string; sid?: string; detail?: Record<string, unknown>; ago?: number };
  const record = (lines: Line[], insertError: string | null = null) => {
    const rows = lines.map((l, i) => ({ source: "bridge", sid: SID, detail: {}, ...l, at: new Date(Date.now() - (l.ago ?? 60 - i) * 1000).toISOString() }));
    state.tables.terminal_session_events = (c) => {
      if (c.op === "insert") {
        if (!insertError) rows.push(c.payload as (typeof rows)[number]);
        return { error: insertError ? { message: insertError } : null };
      }
      // Applies whatever filters the code asked for, as the database would.
      const keeps = (l: Record<string, unknown>) =>
        c.filters.every(([op, args]) => {
          const [col, want] = [args].flat(1) as [string, unknown];
          if (op === "eq") return l[col] === want;
          if (op === "in") return (want as unknown[]).includes(l[col]);
          return op !== "gte" || String(l[col]) >= String(want);
        });
      return { data: rows.filter(keeps).sort((a, b) => (a.at < b.at ? 1 : -1)) };
    };
    return rows;
  };
  const openedToken = async (openedAgo: number) =>
    (await mintSessionTokens({ sub: OWNER, idea: IDEA, sid: SID, secret: SECRET, now: Math.floor(Date.now() / 1000) - openedAgo })).bridge;
  const checkBusy = async (openedAgo: number) => {
    const res = await POST(req({ action: "check", sid: SID, token: await openedToken(openedAgo), appVersion: "0.4.23", machine: "Mac", conversationId: null, state: "busy" }));
    expect(res.status).toBe(200);
    return lastFake.rpcCalls;
  };
  const busyCheck = async (lines: Line[], openedAgo = 65) => {
    setup();
    record(lines);
    return checkBusy(openedAgo);
  };
  const TOUCHED = [{ name: "touch_cards_for_busy_session", args: { p_sid: SID } }];
  // What a reopened tab has written by the time it first checks in, about 3 seconds after opening.
  const REOPENED = [{ event: "bridge.bridge-started" }, { event: "bridge.peer-message-hooks-listening" }, { event: "bridge.spawning-pty" }, { event: "bridge.relay-confirmed-attach" }];
  const firstReport = (event: string) => ({ event: "bridge.peer-message-hooks-reporting", detail: { level: "info", event } });
  const PROMPT = firstReport("UserPromptSubmit");
  const NOTICE = firstReport("Notification");

  it("opening or reopening a tab is not a sign of life, though the app says busy", async () => {
    expect(await busyCheck(REOPENED)).toEqual([]);
  });

  it("nor is an untouched reopened tab that still says busy hours later, so its stale card stays stale", async () => {
    expect(await busyCheck([...REOPENED, { event: "bridge.main-window-usage-sent" }, { event: "bridge.wake-detected-checking-the-relay-link" }])).toEqual([]);
  });

  it("nor is a tab whose agent has only said that it is idle or needs permission", async () => {
    expect(await busyCheck([...REOPENED, NOTICE])).toEqual([]);
  });

  it("another session's work, or a line the browser sent, doesn't count for this one", async () => {
    expect(await busyCheck([...REOPENED, { ...PROMPT, sid: HID }, { ...PROMPT, source: "browser" }])).toEqual([]);
  });

  it("work done before the same session was opened again doesn't count", async () => {
    const before = [{ event: "bridge.bridge-started", ago: 40_000 }, { ...PROMPT, ago: 39_980 }];
    expect(await busyCheck([...before, ...REOPENED])).toEqual([]);
    // Its first check-in, sent before its own opening line has reached the record.
    expect(await busyCheck(before, 5)).toEqual([]);
  });

  it.each<[string, Line[]]>([
    ["once the reopened tab is given a prompt", [...REOPENED, PROMPT]],
    ["once the person types, in a project whose agent can't report prompts", [...REOPENED, { event: "bridge.no-hook-has-ever-arrived-counting-the-person-s-typ" }]],
    ["for a new session, which starts on its card straight away", [{ event: "bridge.bridge-started" }, { event: "bridge.project-folder-ready" }]],
    ["once a team chat message is typed in, in a project whose agent can't report prompts", [...REOPENED, { event: "bridge.chat-message-handled", detail: { level: "info", result: "unsure", status: 200 } }]],
  ])("a busy check-in counts as a sign of life %s", async (_when, lines) => {
    expect(await busyCheck(lines)).toEqual(TOUCHED);
  });

  it.each(["not_typed", "refused"])("a team chat message that was not delivered (%s) doesn't count", async (result) => {
    expect(await busyCheck([...REOPENED, { event: "bridge.chat-message-handled", detail: { level: "info", result, status: 200 } }])).toEqual([]);
  });

  it("a tab that first said it was idle counts once the person types a prompt", async () => {
    setup();
    const rows = record([...REOPENED, NOTICE]);
    expect(await checkBusy(65)).toEqual([]);
    expect((await POST(req({ action: "ownerSpoke", sid: SID, token: await openedToken(65) }))).status).toBe(200);
    expect(rows.at(-1)).toMatchObject({ user_id: OWNER, sid: SID, source: "server", event: "server.person-gave-work" });
    expect(await checkBusy(65)).toEqual(TOUCHED);
  });

  it("a typed prompt adds nothing to the record of a session already known to have work", async () => {
    setup();
    const rows = record([...REOPENED, PROMPT]);
    await POST(req({ action: "ownerSpoke", sid: SID, token: await openedToken(65) }));
    expect(rows).toHaveLength(REOPENED.length + 1);
  });

  it("a typed prompt that can't be recorded is logged, and approvals still hear that the person spoke", async () => {
    setup();
    record([...REOPENED, NOTICE], "record down");
    expect((await POST(req({ action: "ownerSpoke", sid: SID, token: await openedToken(65) }))).status).toBe(200);
    expect(JSON.stringify(logs.calls)).toContain("record down");
    expect(lastFake.writesTo("team_chat_handovers", "update")).toHaveLength(1);
  });

  it("when the session record can't be read, nothing counts, it is logged, and the check-in still works", async () => {
    setup();
    state.tables.terminal_session_events = () => ({ data: null, error: { message: "record down" } });
    const res = await POST(req({ action: "check", sid: SID, token: await bridgeToken(), appVersion: "0.4.23", machine: "Mac", conversationId: null, state: "busy" }));
    expect(await res.json()).toMatchObject({ ok: true });
    expect(lastFake.rpcCalls).toEqual([]);
    expect(JSON.stringify(logs.calls)).toContain("record down");
  });

  it("an idle open tab is not a sign of life", async () => {
    for (const s of ["ready", "not_ready"]) {
      setup();
      await POST(req({ action: "check", sid: SID, token: await bridgeToken(), appVersion: "0.4.22", machine: "Mac", conversationId: null, state: s }));
      expect(lastFake.rpcCalls).toHaveLength(0);
    }
  });

  it("a sign of life that can't be saved is logged and does not break the check-in", async () => {
    setup();
    record([...REOPENED, PROMPT]);
    state.rpc = () => ({ data: null, error: { message: "boom" } });
    const res = await POST(req({ action: "check", sid: SID, token: await bridgeToken(), appVersion: "0.4.22", machine: "Mac", conversationId: null, state: "busy" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ready: false });
    expect(JSON.stringify(logs.calls)).toContain("boom");
  });

  it("will not claim for a busy session", async () => {
    setup({ readyState: { chat_state: "busy", chat_app_version: "0.4.16" } });
    await POST(req(await claimBody()));
    expect(lastFake.rpcCalls).toHaveLength(0);
  });

  it("a report that the text can never be typed ends the message with a reason", async () => {
    setup();
    state.rpc = () => ({ data: "refused", error: null });
    const res = await POST(req({ action: "report", sid: SID, token: await bridgeToken(), handoverId: HID, claimId: CLAIM, result: "refused", reason: "too_long" }));
    expect(res.status).toBe(200);
    expect(lastFake.rpcCalls[0].args).toMatchObject({ p_result: "refused" });
  });

  describe("ownerSpoke follows a resumed conversation", () => {
    const OLD_SID = "99999999-2222-4333-8444-555555555555";
    function spokeSetup(conv: string | null, lookupError = false) {
      setup();
      const base = state.tables.terminal_sessions;
      state.tables.terminal_sessions = (c) => {
        if (c.columns?.startsWith("agent, idea_id")) return { data: { agent: "codex", idea_id: IDEA, chat_conversation_id: conv } };
        if (c.columns === "sid") return lookupError ? { data: null, error: { message: "boom" } } : { data: [{ sid: OLD_SID }, { sid: SID }] };
        return base(c);
      };
    }
    const spokeCall = () => lastFake.calls.find((c: FakeCall) => c.table === "team_chat_handovers" && c.op === "update");
    const targets = (c: FakeCall) => (c.filters.find(([k, v]) => k === "in" && (v as unknown[])[0] === "target_sid")![1] as unknown[])[1];
    const body = async () => ({ action: "ownerSpoke", sid: SID, token: await bridgeToken() });

    it("marks this session's and its earlier sessions' unanswered messages as answered", async () => {
      spokeSetup("conv-1");
      expect((await POST(req(await body()))).status).toBe(200);
      expect(targets(spokeCall())).toEqual(expect.arrayContaining([SID, OLD_SID]));
      expect(spokeCall().filters).toContainEqual(["eq", ["owner_id", OWNER]]);
    });
    it("looks the earlier sessions up by the same person, project, tool and conversation", async () => {
      spokeSetup("conv-1");
      await POST(req(await body()));
      const f = lastFake.calls.find((c: FakeCall) => c.columns === "sid").filters;
      expect(f).toContainEqual(["eq", ["user_id", OWNER]]);
      expect(f).toContainEqual(["eq", ["idea_id", IDEA]]);
      expect(f).toContainEqual(["eq", ["agent", "codex"]]);
      expect(f).toContainEqual(["eq", ["chat_conversation_id", "conv-1"]]);
    });
    it("never matches on an empty conversation id: only this session's own messages", async () => {
      for (const conv of [null, "", "  "]) {
        spokeSetup(conv);
        await POST(req(await body()));
        expect(targets(spokeCall())).toEqual([SID]);
        expect(lastFake.calls.some((c: FakeCall) => c.columns === "sid")).toBe(false);
      }
    });
    it("tells the Mac app it failed (and marks nothing) when the earlier sessions can't be looked up", async () => {
      spokeSetup("conv-1", true);
      expect((await POST(req(await body()))).status).toBe(500);
      expect(spokeCall()).toBeUndefined();
    });
  });
});
