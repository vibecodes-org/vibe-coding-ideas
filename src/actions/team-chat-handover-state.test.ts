import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";

const service = vi.hoisted(() => ({ client: {} as unknown }));
const route = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => service.client }));
vi.mock("@/lib/team-chat/handover", async (orig) => ({
  ...(await orig<typeof import("@/lib/team-chat/handover")>()),
  routeChatToSessions: route,
  listReadySessions: vi.fn(async () => [
    { sid: "s1", tool: "codex", machine: "Studio Mac", tab: null, createdAt: "2026-12-16T00:00:00Z" },
    { sid: "s2", tool: "codex", machine: "Laptop", tab: null, createdAt: "2026-12-16T00:00:00Z" },
  ]),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { requireAuth } from "@/lib/auth";
import { sendTeamChatMessage, getReplyTargetState } from "./team-chat";

const IDEA = "11111111-1111-4111-8111-111111111111";
const MSG = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const eq = (c: FakeCall, col: string) =>
  (c.filters.find(([f, v]) => f === "eq" && Array.isArray(v) && v[0] === col)?.[1] as unknown[] | undefined)?.[1];

function setupSend() {
  const fake = fakeSupabase({
    tables: {
      ideas: (c) => (c.columns === "author_id" ? { data: { author_id: USER } } : { data: { id: IDEA } }),
      collaborators: () => ({ data: [] }),
      idea_agents: () => ({ data: [] }),
      users: () => ({ data: [{ id: USER, full_name: "Nick", is_bot: false, notification_preferences: null }] }),
      team_chat_messages: (c) => (c.op === "insert" ? { data: { ...(c.payload as object), id: MSG } } : ({ data: null, count: 3 } as never)),
      team_chat_reads: () => ({ data: null }),
    },
    rpc: () => ({ error: null }),
  });
  vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: fake.client } as never);
  service.client = fakeSupabase({ tables: { team_chat_message_sessions: () => ({ data: null }) } }).client;
}

beforeEach(() => {
  vi.clearAllMocks();
  route.mockResolvedValue([]);
});

describe("Don't pass it on", () => {
  it("asks which session when several match", async () => {
    setupSend();
    const r = await sendTeamChatMessage(IDEA, "@Codex hello");
    expect(r.ok && r.needsChoice?.[0].options).toHaveLength(2);
    expect(route).not.toHaveBeenCalled();
  });

  it("a session already picked (from the @ list) for that tool means no question, and it travels to the router", async () => {
    setupSend();
    const r = await sendTeamChatMessage(IDEA, "@Codex hello", { chosenSids: ["s2"] });
    expect(r.ok && r.needsChoice).toBeUndefined();
    expect(route).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ chosenSids: ["s2"] }));
  });

  it("a pick for another tool does not answer this tool's question", async () => {
    setupSend();
    const r = await sendTeamChatMessage(IDEA, "@Codex hello", { chosenSids: ["some-claude-session"] });
    expect(r.ok && r.needsChoice?.[0].tool).toBe("codex");
  });

  it("posts it to the team with no question and no hand-over when passOn is false", async () => {
    setupSend();
    const r = await sendTeamChatMessage(IDEA, "@Codex hello", { passOn: false });
    expect(r.ok && r.message?.id).toBe(MSG);
    expect(r.ok && "handovers" in r ? r.handovers : null).toEqual([]);
    expect(route).not.toHaveBeenCalled();
  });
});

describe("what a reply to your own session's message would do (R7, R15)", () => {
  function setup(link: unknown, session: unknown, linkError = false) {
    vi.mocked(requireAuth).mockResolvedValue({ user: { id: USER }, supabase: {} } as never);
    const fake = fakeSupabase({
      tables: {
        team_chat_message_sessions: () => (linkError ? { data: null, error: { message: "boom" } } : { data: link }),
        terminal_sessions: () => ({ data: session }),
      },
    });
    service.client = fake.client;
    return fake;
  }
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const past = new Date(Date.now() - 3_600_000).toISOString();

  it("says ready for an open session on a new app", async () => {
    setup({ sid: "abc" }, { status: "active", expires_at: future, chat_app_version: "0.4.16" });
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "ready" });
  });
  it("says closed for an ended or expired session", async () => {
    setup({ sid: "abc" }, { status: "ended", expires_at: future, chat_app_version: "0.4.16" });
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "closed" });
    setup({ sid: "abc" }, { status: "active", expires_at: past, chat_app_version: "0.4.16" });
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "closed" });
  });
  it("says old for an app that cannot take messages", async () => {
    setup({ sid: "abc" }, { status: "active", expires_at: future, chat_app_version: "0.4.15" });
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "old" });
    setup({ sid: "abc" }, { status: "active", expires_at: future, chat_app_version: null });
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "old" });
  });
  it("says gone when the session row is missing", async () => {
    setup({ sid: "abc" }, null);
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "gone" });
  });
  it("says none, and reads nothing about sessions, for a message that is not yours", async () => {
    const fake = setup(null, { status: "active", expires_at: future, chat_app_version: "0.4.16" });
    expect(await getReplyTargetState(IDEA, MSG)).toEqual({ ok: true, state: "none" });
    expect(fake.calls.some((c) => c.table === "terminal_sessions")).toBe(false);
  });
  it("only ever looks up the caller's own link and session, and never returns the session id", async () => {
    const fake = setup({ sid: "secret-sid" }, { status: "active", expires_at: future, chat_app_version: "0.4.16" });
    const r = await getReplyTargetState(IDEA, MSG);
    expect(JSON.stringify(r)).not.toContain("secret-sid");
    const link = fake.calls.find((c) => c.table === "team_chat_message_sessions")!;
    const sess = fake.calls.find((c) => c.table === "terminal_sessions")!;
    expect(eq(link, "user_id")).toBe(USER);
    expect(eq(sess, "user_id")).toBe(USER);
    expect(eq(sess, "idea_id")).toBe(IDEA);
  });
  it("returns an error (not a guess) when the lookup fails, and refuses bad ids", async () => {
    setup(null, null, true);
    expect(await getReplyTargetState(IDEA, MSG)).toMatchObject({ ok: false });
    expect(await getReplyTargetState("nope", MSG)).toMatchObject({ ok: false });
  });
});
