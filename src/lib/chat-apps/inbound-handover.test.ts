import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { handleTelegramUpdate, syncHandoverMessages, type TelegramUpdate } from "./inbound";

const post = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => vi.fn());
const cancel = vi.hoisted(() => vi.fn());
const listSessions = vi.hoisted(() => vi.fn());
const roster = vi.hoisted(() => ({ value: [] as { id: string; full_name: string; is_bot: boolean }[] }));
vi.mock("@/lib/team-chat/post", () => ({ postTeamChatMessage: post, fetchChatRoster: async () => roster.value }));
vi.mock("@/lib/terminal/chat-nudge", () => ({ nudgeSessionForChat: vi.fn(async () => {}) }));
vi.mock("@/lib/team-chat/handover", async (orig) => ({
  ...(await orig<typeof import("@/lib/team-chat/handover")>()),
  routeChatToSessions: route,
  cancelHandover: cancel,
  listSessionsForChat: listSessions,
}));

const P1 = "11111111-1111-1111-1111-111111111111";
const H = "88888888-8888-8888-8888-888888888888";
const SID = "abcdef0123456789";

function setup(h: Record<string, unknown> | null, rpcOk = true) {
  const fake = fakeSupabase({
    rpc: (name) => ({ data: name === "choose_team_chat_handover" ? rpcOk : null, error: null }),
    tables: {
      chat_app_links: () => ({ data: { user_id: "u1", external_id: "7", blocked_at: null } }),
      chat_app_inbound: (c: FakeCall) => (c.op === "insert" ? { data: { id: "i1", chat_message_id: "cm1" } } : { data: [] }),
      ideas: () => ({ data: [{ id: P1, title: "One" }] }),
      collaborators: () => ({ data: [] }),
      chat_app_deliveries: () => ({ data: null }),
      chat_app_mutes: () => ({ data: [] }),
      users: () => ({ data: { full_name: "Ann" } }),
      team_chat_handovers: (c: FakeCall) => (c.op === "select" ? { data: c.columns?.includes("tg_chat_id") ? (h ? [h] : []) : h } : { data: null }),
    },
  });
  const call = vi.fn(async (m: string, _a?: unknown) => (m === "sendMessage" ? { kind: "ok" as const, result: { message_id: 3 } } : { kind: "ok" as const, result: true }));
  return { fake, call };
}
const press = (data: string): TelegramUpdate => ({ update_id: 5, callback_query: { id: "cb", from: { id: 7 }, message: { message_id: 3, chat: { id: 7, type: "private" } }, data } });
const live = { id: H, idea_id: P1, tool: "claude", state: "choosing", expires_at: new Date(Date.now() + 3_600_000).toISOString() };
const popup = (c: ReturnType<typeof vi.fn>) => c.mock.calls.filter((x) => x[0] === "answerCallbackQuery").map((x) => (x[1] as { text?: string }).text);

beforeEach(() => {
  roster.value = [];
  post.mockReset().mockResolvedValue({});
  route.mockReset().mockResolvedValue([]);
  cancel.mockReset().mockResolvedValue(true);
  const studio = { sid: SID, tool: "claude", machine: "Studio Mac", tab: null, createdAt: "2026-12-16T00:00:00Z" };
  listSessions.mockReset().mockResolvedValue({ ready: [studio], choosable: [{ ...studio, closed: false }], outdated: [] });
});

describe("Telegram: passing a message on", () => {
  it("passes a message that names a tool, and asks which one with a button per session plus Don't pass it on", async () => {
    route.mockResolvedValue([{ id: H, tool: "claude", state: "choose", label: null, reason: null, options: [{ sid: SID, label: "Claude on Studio Mac" }] }]);
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, { update_id: 1, message: { message_id: 10, from: { id: 7 }, chat: { id: 7, type: "private" }, text: "@Claude hi" } }, call as never);
    expect(route).toHaveBeenCalledWith(fake.client, expect.objectContaining({ ownerId: "u1", authorId: "u1", postedVia: "telegram", tools: ["claude"] }));
    const q = call.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => x[1] as { reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] }; disable_notification?: boolean })[0];
    expect(q.disable_notification).toBe(true);
    expect(q.reply_markup?.inline_keyboard.map((r) => r[0].text)).toEqual(["Claude · Studio Mac", "Don't pass it on"]);
    expect(q.reply_markup?.inline_keyboard.every((r) => r[0].callback_data.length <= 64)).toBe(true);
  });

  const send = (text: string, extra: Record<string, unknown> = {}): TelegramUpdate => ({ update_id: 1, message: { message_id: 10, from: { id: 7 }, chat: { id: 7, type: "private" }, text, ...extra } });

  it("a plain message (no tool named, not a reply) goes to the router marked plain; the router decides who is on the team", async () => {
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, send("hello team"), call as never);
    expect(route).toHaveBeenCalledWith(fake.client, expect.objectContaining({ tools: [], plainTelegram: true, postedVia: "telegram", ownerId: "u1" }));
  });

  it("a plain message that is a reply (even to something we cannot trace) is not plain", async () => {
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, send("thanks", { reply_to_message: { message_id: 2 } }), call as never);
    expect(route).not.toHaveBeenCalled();
  });

  it("a plain message that mentions an AI agent on the team is not passed on", async () => {
    roster.value = [{ id: "bot1", full_name: "Reviewer", is_bot: true }];
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, send("@Reviewer please look"), call as never);
    expect(route).not.toHaveBeenCalled();
  });

  it("a message that names a tool is the named kind, not the plain kind", async () => {
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, send("@Codex hi"), call as never);
    expect(route).toHaveBeenCalledWith(fake.client, expect.objectContaining({ tools: ["codex"], plainTelegram: false }));
  });

  it("a question for a plain message lists every open session and is worded for sessions, not a tool", async () => {
    route.mockResolvedValue([{ id: H, tool: "claude", state: "choose", label: null, reason: null, anyTool: true, options: [{ sid: SID, label: "Claude on Studio Mac" }, { sid: "ffff0000ffff0000", label: "Codex on Laptop" }] }]);
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, send("hello"), call as never);
    const q = call.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => x[1] as { text: string; reply_markup?: { inline_keyboard: { text: string }[][] } })[0];
    expect(q.text).toBe("Which session is this for?");
    expect(q.reply_markup?.inline_keyboard.map((r) => r[0].text)).toEqual(["Claude · Studio Mac", "Codex · Laptop", "Don't pass it on"]);
  });

  it("none open says so in Telegram, quietly", async () => {
    route.mockResolvedValue([{ id: H, tool: "claude", state: "refused", label: null, reason: "no session is open on this project" }]);
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, send("hello"), call as never);
    const m = call.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => x[1] as { text: string; disable_notification?: boolean })[0];
    expect(m.text).toBe("Not passed on: no session is open on this project");
    expect(m.disable_notification).toBe(true);
  });

  it("choosing from a plain question can pick a session of any tool, and the line names that tool", async () => {
    const both = [{ sid: SID, tool: "claude", machine: "A", tab: null, createdAt: "1" }, { sid: "ffff0000ffff0000", tool: "codex", machine: "B", tab: null, createdAt: "2" }];
    listSessions.mockResolvedValue({ ready: both, choosable: both.map((x) => ({ ...x, closed: false })), outdated: [] });
    const { fake, call } = setup({ ...live, any_tool: true });
    await handleTelegramUpdate(fake.client, press(`s:${H}:ffff0000`), call as never);
    expect(fake.rpcCalls[0]).toMatchObject({ name: "choose_team_chat_handover", args: { p_id: H, p_owner: "u1", p_sid: "ffff0000ffff0000" } });
    expect((call.mock.calls.find((x) => x[0] === "editMessageText")?.[1] as { text: string }).text).toBe("Passing this on to Codex on B...");
  });

  it("a named-tool question still only offers that tool's sessions", async () => {
    const both = [{ sid: SID, tool: "claude", machine: "A", tab: null, createdAt: "1" }, { sid: "ffff0000ffff0000", tool: "codex", machine: "B", tab: null, createdAt: "2" }];
    listSessions.mockResolvedValue({ ready: both, choosable: both.map((x) => ({ ...x, closed: false })), outdated: [] });
    const { fake, call } = setup({ ...live, any_tool: false });
    await handleTelegramUpdate(fake.client, press(`s:${H}:ffff0000`), call as never);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(popup(call)[0]).toMatch(/already been handled/);
  });

  it("an unanswered plain question says a session, not a tool, after 24 hours", async () => {
    const { fake, call } = setup({ id: H, tool: "claude", any_tool: true, state: "expired", label: null, reason: null, passed_at: null, tg_chat_id: "7", tg_question_message_id: "3", tg_status_message_id: null });
    await syncHandoverMessages(fake.client, call as never);
    expect((call.mock.calls.find((x) => x[0] === "editMessageText")?.[1] as { text: string }).text).toBe("Not passed on, because you didn't choose a session within 24 hours. Send it again if you still need it.");
  });

  it("a button for a question that no longer exists is stale", async () => {
    const { fake, call } = setup(null);
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(popup(call)).toEqual(["That one has already been handled or has run out."]);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  it("a button for a question already answered is stale", async () => {
    const { fake, call } = setup({ ...live, state: "waiting" });
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(popup(call)[0]).toMatch(/already been handled/);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  it("a button for an expired question is stale", async () => {
    const { fake, call } = setup({ ...live, expires_at: new Date(Date.now() - 1000).toISOString() });
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(popup(call)[0]).toMatch(/already been handled/);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  it("choosing a session records it through the database check and turns the question into the status line", async () => {
    const { fake, call } = setup(live);
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(fake.rpcCalls[0]).toMatchObject({ name: "choose_team_chat_handover", args: { p_id: H, p_owner: "u1", p_sid: SID } });
    const edit = call.mock.calls.find((x) => x[0] === "editMessageText")?.[1] as { text: string };
    expect(edit.text).toBe("Passing this on to Claude on Studio Mac...");
  });

  it("choosing an unnamed session saves just the tool: 'started 12 min ago' would be wrong by the time it's read (e90cd22f)", async () => {
    const two = [SID, "ffff0000ffff0000"].map((sid) => ({ sid, tool: "claude", machine: "Studio Mac", tab: "Unnamed, started 12 min ago", unnamed: true, createdAt: new Date(Date.now() - 720_000).toISOString() }));
    listSessions.mockResolvedValue({ ready: two, choosable: two.map((x) => ({ ...x, closed: false })), outdated: [] });
    const { fake, call } = setup(live);
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(fake.rpcCalls[0]).toMatchObject({ args: { p_sid: SID, p_label: "Claude" } });
  });

  it("a prefix that matches no ready session is stale and never chooses", async () => {
    const { fake, call } = setup(live);
    await handleTelegramUpdate(fake.client, press(`s:${H}:ffffffff`), call as never);
    expect(popup(call)[0]).toMatch(/already been handled/);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  // Fault 6: the question offered this session, and it has closed (or was busy) since. The message
  // must wait for it, not be lost behind a pop-up.
  it("pressing the button for a session that has closed since the question keeps the message, waiting as closed", async () => {
    const gone = { sid: SID, tool: "claude", machine: "Studio Mac", tab: null, createdAt: "1", closed: true };
    listSessions.mockResolvedValue({ ready: [], choosable: [gone], outdated: [] });
    const { fake, call } = setup(live);
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(fake.rpcCalls[0]).toMatchObject({ name: "choose_team_chat_handover", args: { p_id: H, p_owner: "u1", p_sid: SID } });
    expect(popup(call)[0]).toBeUndefined();
    const edit = call.mock.calls.find((x) => x[0] === "editMessageText")?.[1] as { text: string };
    expect(edit.text).toMatch(/^Claude on Studio Mac has closed, so this is waiting\. It gets this if you resume it/);
  });

  it("a closed session of a different tool than the question named is still refused", async () => {
    const gone = { sid: SID, tool: "codex", machine: "Studio Mac", tab: null, createdAt: "1", closed: true };
    listSessions.mockResolvedValue({ ready: [], choosable: [gone], outdated: [] });
    const { fake, call } = setup({ ...live, any_tool: false });
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(popup(call)[0]).toMatch(/already been handled/);
  });

  it("the database refusing the choice is stale", async () => {
    const { fake, call } = setup(live, false);
    await handleTelegramUpdate(fake.client, press(`s:${H}:abcdef01`), call as never);
    expect(popup(call)[0]).toMatch(/already been handled/);
  });

  it("Don't pass it on cancels once", async () => {
    const { fake, call } = setup(live);
    await handleTelegramUpdate(fake.client, press(`n:${H}`), call as never);
    expect(cancel).toHaveBeenCalledWith(fake.client, H, "u1");
    expect((call.mock.calls.find((x) => x[0] === "editMessageText")?.[1] as { text: string }).text).toBe("Not passed on. It is still in the project's chat.");
  });

  it("an unanswered question says so in words after 24 hours", async () => {
    const { fake, call } = setup({ id: H, tool: "claude", state: "expired", label: null, reason: null, passed_at: null, tg_chat_id: "7", tg_question_message_id: "3", tg_status_message_id: null });
    await syncHandoverMessages(fake.client, call as never);
    const edit = call.mock.calls.find((x) => x[0] === "editMessageText")?.[1] as { text: string };
    expect(edit.text).toBe("Not passed on, because you didn't choose a Claude within 24 hours. Send it again if you still need it.");
  });

  it("a waiting line changes by itself when its session closes, names the session, and is edited once", async () => {
    const row = { id: H, tool: "claude", state: "waiting", label: "Claude on Studio Mac", reason: "closed", expires_at: "2026-12-17T14:20:00.000Z", tg_shown_reason: null, passed_at: null, tg_chat_id: "7", tg_question_message_id: null, tg_status_message_id: "9" };
    const { fake, call } = setup(row);
    await syncHandoverMessages(fake.client, call as never);
    const edits = call.mock.calls.filter((x) => x[0] === "editMessageText").map((x) => (x[1] as { text: string }).text);
    expect(edits).toContain("Claude on Studio Mac has closed, so this is waiting. It gets this if you resume it before 14:20 tomorrow");
    const marked = fake.writesTo("team_chat_handovers", "update").map((c) => JSON.stringify(c.payload ?? c));
    expect(marked.some((m) => m.includes("tg_shown_reason") && m.includes("closed"))).toBe(true);
    // Already shown: nothing more is sent for the same reason.
    const again = setup({ ...row, tg_shown_reason: "closed" });
    await syncHandoverMessages(again.fake.client, again.call as never);
    expect(again.call.mock.calls.filter((x) => x[0] === "editMessageText" && String((x[1] as { text: string }).text).includes("before 14:20 tomorrow"))).toHaveLength(0);
  });
});
