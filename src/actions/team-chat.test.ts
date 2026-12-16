import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { fakeChatDb } from "@/lib/team-chat/fake-chat-db";

vi.mock("@/lib/auth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({}) }));
vi.mock("@/lib/team-chat/handover", async (orig) => ({
  ...(await orig<typeof import("@/lib/team-chat/handover")>()),
  routeChatToSessions: vi.fn(async () => []),
  listReadySessions: vi.fn(async () => []),
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { requireAuth } from "@/lib/auth";
import {
  sendTeamChatMessage,
  editTeamChatMessage,
  deleteTeamChatMessage,
  touchTeamChat,
  getTeamChatSummary,
} from "./team-chat";

const IDEA = "11111111-1111-4111-8111-111111111111";
const MSG = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

const eq = (c: FakeCall, col: string) =>
  (c.filters.find(([f, v]) => f === "eq" && Array.isArray(v) && v[0] === col)?.[1] as unknown[] | undefined)?.[1];

function setup(opts: { rpcError?: string; upsertError?: boolean } = {}) {
  const fake = fakeSupabase({
    tables: {
      ideas: (c) => (c.columns === "author_id" ? { data: { author_id: USER } } : { data: eq(c, "author_id") === USER ? { id: IDEA } : null }),
      collaborators: (c) => (c.columns === "user_id" ? { data: [] } : { data: null }),
      idea_agents: (c) => (c.columns === "bot_id" ? { data: [] } : { data: null, count: 2 } as never),
      users: () => ({ data: [{ id: USER, full_name: "Nick", is_bot: false, notification_preferences: null }] }),
      team_chat_messages: (c) =>
        c.op === "insert" ? { data: { ...(c.payload as object), id: MSG } } : ({ data: null, count: 3 } as never),
      team_chat_reads: (c) =>
        c.op === "upsert"
          ? { error: opts.upsertError ? { message: "denied" } : null }
          : ({ data: eq(c, "user_id") ? { last_read_at: "2026-12-10T09:00:00Z" } : [] } as never),
    },
    rpc: () => (opts.rpcError ? { error: { message: opts.rpcError } } : { error: null }),
  });
  vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: fake.client } as never);
  return fake;
}

beforeEach(() => vi.clearAllMocks());

describe("team chat actions", () => {
  it("sends as the signed-in person from the board", async () => {
    const fake = setup();
    const r = await sendTeamChatMessage(IDEA, "  hello  ");
    expect(r.ok).toBe(true);
    if (!r.ok || !r.message) return;
    expect(r.message.id).toBe(MSG);
    const insert = fake.calls.find((c) => c.table === "team_chat_messages" && c.op === "insert");
    expect(insert?.payload).toMatchObject({ idea_id: IDEA, author_id: USER, body: "hello", posted_via: "board" });
  });

  it("refuses an empty message and a bad project id before touching the database", async () => {
    const fake = setup();
    expect(await sendTeamChatMessage(IDEA, "   ")).toEqual({ ok: false, error: "Write a message first" });
    expect(await sendTeamChatMessage("not-an-id", "hi")).toMatchObject({ ok: false });
    expect(fake.calls).toHaveLength(0);
  });

  it("returns (does not throw) a clear message for a 4,001-character send or edit", async () => {
    const fake = setup();
    const long = "a".repeat(4001);
    const sent = await sendTeamChatMessage(IDEA, long);
    expect(sent).toEqual({ ok: false, error: "Messages can be at most 4000 characters" });
    const edited = await editTeamChatMessage(MSG, long);
    expect(edited).toEqual({ ok: false, error: "Messages can be at most 4000 characters" });
    expect(fake.calls).toHaveLength(0);
    expect((await sendTeamChatMessage(IDEA, "a".repeat(4000))).ok).toBe(true);
  });

  it("returns the refusal when posting fails inside the database layer", async () => {
    setup();
    vi.mocked(requireAuth).mockResolvedValue({
      user: { id: USER },
      supabase: fakeSupabase({ tables: { ideas: () => ({ data: null, error: { message: "boom" } } as never) } }).client,
    } as never);
    const r = await sendTeamChatMessage(IDEA, "hi");
    expect(r.ok).toBe(false);
  });

  it("shows the database's refusal when an edit or delete is not allowed", async () => {
    setup({ rpcError: "Only the author can edit this message" });
    expect(await editTeamChatMessage(MSG, "new")).toEqual({ ok: false, error: "Only the author can edit this message" });
    expect(await deleteTeamChatMessage(MSG)).toEqual({ ok: false, error: "Only the author can edit this message" });
  });

  it("saves presence without touching the read time, and reports a failed update", async () => {
    const fake = setup();
    await touchTeamChat(IDEA);
    const upserts = fake.calls.filter((c) => c.op === "upsert");
    expect(upserts).toHaveLength(1);
    expect(upserts[0].payload).not.toHaveProperty("last_read_at");
    expect(fake.calls.some((c) => c.op === "update")).toBe(false);

    setup({ upsertError: true });
    await expect(touchTeamChat(IDEA)).rejects.toThrow(/Could not update chat status/);
  });

  describe("read time", () => {
    const M = (n: number) => `22222222-2222-4222-8222-22222222222${n}`;
    const rows = [1, 2, 3].map((n) => ({
      id: M(n),
      idea_id: IDEA,
      created_at: `2026-12-15T21:11:1${n}.47051${n}+00:00`,
    }));
    function chat(lastRead = "2026-12-15T00:00:00+00:00") {
      const db = fakeChatDb({ messages: rows, lastRead });
      db.state.reads[0].idea_id = IDEA;
      db.state.reads[0].user_id = USER;
      vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: db.client } as never);
      return db;
    }

    it("marks read up to the newest message the browser holds, to the stored microsecond", async () => {
      const db = chat();
      const r = await touchTeamChat(IDEA, { upToMessageId: M(3), heldIds: [M(1), M(2), M(3)], mark: true });
      expect(r).toEqual({ readUpToId: M(3), gap: false, missingAt: null });
      expect(db.state.reads[0].last_read_at).toBe(rows[2].created_at);
    });

    it("stops at a message the browser does not hold and says where", async () => {
      const db = chat();
      const r = await touchTeamChat(IDEA, { upToMessageId: M(3), heldIds: [M(1), M(3)], mark: true });
      expect(r).toEqual({ readUpToId: M(1), gap: true, missingAt: rows[1].created_at });
      expect(db.state.reads[0].last_read_at).toBe(rows[0].created_at);
    });

    it("never writes the clock as the read time", async () => {
      const db = chat();
      await touchTeamChat(IDEA);
      expect(db.state.reads[0].last_read_at).toBe("2026-12-15T00:00:00+00:00");
    });

    it("refuses a message of another chat, and marks nothing", async () => {
      const db = chat();
      await expect(touchTeamChat(IDEA, { upToMessageId: M(9), heldIds: [M(9)], mark: true })).rejects.toThrow(/not in this chat/);
      expect(db.state.reads[0].last_read_at).toBe("2026-12-15T00:00:00+00:00");
    });

    it("rejects a malformed claim before touching the database", async () => {
      const db = chat();
      const before = db.state.log.length;
      await expect(touchTeamChat(IDEA, { upToMessageId: "nope", heldIds: ["nope"], mark: true })).rejects.toThrow();
      await expect(
        touchTeamChat(IDEA, { upToMessageId: M(1), heldIds: Array.from({ length: 201 }, () => M(1)), mark: true }),
      ).rejects.toThrow();
      expect(db.state.log.length).toBe(before);
      await expect(touchTeamChat(IDEA, { upToMessageId: M(1), heldIds: [M(2)], mark: true })).rejects.toThrow(/one you hold/);
      expect(db.state.reads[0].last_read_at).toBe("2026-12-15T00:00:00+00:00");
    });
  });

  it("reports the newest message so an open chat can tell it missed one", async () => {
    const fake = fakeSupabase({
      tables: {
        idea_agents: () => ({ data: null, count: 0 } as never),
        team_chat_messages: (c) =>
          c.columns === "id, created_at" ? { data: [{ id: MSG, created_at: "2026-12-15T21:11:15.47+00:00" }] } : ({ data: null, count: 1 } as never),
        team_chat_reads: (c) => ({ data: eq(c, "user_id") ? { last_read_at: "2026-12-10T09:00:00Z" } : [] } as never),
      },
    });
    vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: fake.client } as never);
    const s = await getTeamChatSummary(IDEA);
    expect(s.newest).toEqual({ id: MSG, created_at: "2026-12-15T21:11:15.47+00:00" });
  });

  it("treats a first visit (no read row) as nothing unread, without counting the backlog", async () => {
    const fake = fakeSupabase({
      tables: {
        idea_agents: () => ({ data: null, count: 0 } as never),
        team_chat_messages: () => ({ data: null, count: 40 } as never),
        team_chat_reads: () => ({ data: null } as never),
      },
    });
    vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: fake.client } as never);
    const s = await getTeamChatSummary(IDEA);
    expect(s.unreadCount).toBe(0);
    expect(s.lastReadAt).toBeNull();
    expect(fake.calls.some((c) => c.table === "team_chat_messages")).toBe(false);
  });

  it("summarises unread messages and agents", async () => {
    setup();
    const s = await getTeamChatSummary(IDEA);
    expect(s.unreadCount).toBe(3);
    expect(s.lastReadAt).toBe("2026-12-10T09:00:00Z");
  });

  it("counts my own AI session's posts and my own Telegram messages but not my own typing", async () => {
    const fake = setup();
    await getTeamChatSummary(IDEA);
    const q = fake.calls.find((c) => c.table === "team_chat_messages" && c.filters.some(([f]) => f === "or"));
    expect(q?.filters.find(([f]) => f === "or")?.[1]).toEqual(`author_id.neq.${USER},posted_via.in.(ai_session,telegram)`);
  });
});
