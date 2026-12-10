import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";

vi.mock("@/lib/auth", () => ({ requireAuth: vi.fn() }));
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
        c.op === "insert" ? { data: { id: MSG, ...(c.payload as object) } } : ({ data: null, count: 3 } as never),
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
    expect(r.message.id).toBe(MSG);
    const insert = fake.calls.find((c) => c.table === "team_chat_messages" && c.op === "insert");
    expect(insert?.payload).toMatchObject({ idea_id: IDEA, author_id: USER, body: "hello", posted_via: "board" });
  });

  it("refuses an empty message and a bad project id before touching the database", async () => {
    const fake = setup();
    await expect(sendTeamChatMessage(IDEA, "   ")).rejects.toThrow();
    await expect(sendTeamChatMessage("not-an-id", "hi")).rejects.toThrow();
    expect(fake.calls).toHaveLength(0);
  });

  it("shows the database's refusal when an edit or delete is not allowed", async () => {
    setup({ rpcError: "Only the author can edit this message" });
    await expect(editTeamChatMessage(MSG, "new")).rejects.toThrow("Only the author can edit this message");
    await expect(deleteTeamChatMessage(MSG)).rejects.toThrow("Only the author can edit this message");
  });

  it("marks the chat read only when asked, and reports a failed update", async () => {
    const fake = setup();
    await touchTeamChat(IDEA, false);
    await touchTeamChat(IDEA, true);
    const upserts = fake.calls.filter((c) => c.op === "upsert");
    expect(upserts[0].payload).not.toHaveProperty("last_read_at");
    expect(upserts[1].payload).toHaveProperty("last_read_at");

    setup({ upsertError: true });
    await expect(touchTeamChat(IDEA, true)).rejects.toThrow(/Could not update chat status/);
  });

  it("treats a first visit as nothing unread and creates the read row", async () => {
    const fake = fakeSupabase({
      tables: {
        idea_agents: () => ({ data: null, count: 0 } as never),
        team_chat_messages: () => ({ data: null, count: 40 } as never),
        team_chat_reads: (c) => (c.op === "upsert" ? { error: null } : ({ data: eq(c, "user_id") ? null : [] } as never)),
      },
    });
    vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: fake.client } as never);
    const s = await getTeamChatSummary(IDEA);
    expect(s.lastReadAt).not.toBeNull();
    const created = fake.calls.find((c) => c.table === "team_chat_reads" && c.op === "upsert");
    expect(created?.payload).toMatchObject({ idea_id: IDEA, user_id: USER });
    // The unread count is taken after the row exists, so later messages count.
    const unreadQuery = fake.calls.find((c) => c.table === "team_chat_messages");
    // (the fake database returns a fixed count; what matters is that only messages after the new row's time are counted)
    const gt = unreadQuery?.filters.find(([f]) => f === "gt");
    expect((gt?.[1] as unknown[])[1]).toBe(s.lastReadAt);
  });

  it("summarises unread messages and agents", async () => {
    setup();
    const s = await getTeamChatSummary(IDEA);
    expect(s.unreadCount).toBe(3);
    expect(s.lastReadAt).toBe("2026-12-10T09:00:00Z");
  });
});
