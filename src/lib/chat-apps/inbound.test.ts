import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall, type FakeResult } from "@/test/fake-supabase";
import { handleTelegramUpdate, MSG, type TelegramUpdate } from "./inbound";
import { generateConnectCode, hashConnectCode } from "./codes";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/team-chat/post", () => ({ postTeamChatMessage: post }));

const P1 = "11111111-1111-1111-1111-111111111111";
const P2 = "22222222-2222-2222-2222-222222222222";
const INBOUND = "99999999-9999-9999-9999-999999999999";

interface Opts {
  linked?: boolean;
  projects?: { id: string; title: string }[];
  dupe?: boolean;
  orig?: { idea_id: string } | null;
  rpc?: { outcome: string; owner_id: string | null } | null;
  awaiting?: { id: string; body: string | null; chat_message_id: string; prompt_message_id: string | null } | null;
}
function setup(o: Opts = {}) {
  const projects = o.projects ?? [{ id: P1, title: "One" }];
  const fake = fakeSupabase({
    rpc: () => ({ data: o.rpc ? [o.rpc] : [], error: null } as FakeResult),
    tables: {
      chat_app_links: (c: FakeCall) => ({ data: c.op === "select" && o.linked !== false ? { user_id: "u1", external_id: "7", blocked_at: null } : null }),
      chat_app_inbound: (c: FakeCall) =>
        c.op === "insert"
          ? o.dupe ? { data: null, error: { message: "dup", code: "23505" } as never } : { data: { id: INBOUND, chat_message_id: "cm1" } }
          : c.op === "update" && o.awaiting ? { data: o.awaiting } : { data: null },
      ideas: () => ({ data: projects }),
      collaborators: () => ({ data: [] }),
      chat_app_deliveries: () => ({ data: o.orig ?? null }),
      users: () => ({ data: { full_name: "Ann" } }),
    },
  });
  const call = vi.fn(async (method: string) => (method === "sendMessage" ? { kind: "ok" as const, result: { message_id: 3 } } : { kind: "ok" as const, result: true }));
  return { fake, call };
}
const msg = (over: Record<string, unknown> = {}): TelegramUpdate => ({
  update_id: 1,
  message: { message_id: 10, from: { id: 7, first_name: "Ann" }, chat: { id: 7, type: "private" }, text: "hello", ...over },
});
const sent = (c: ReturnType<typeof vi.fn>) => c.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => x[1] as { text: string; reply_markup?: unknown });

beforeEach(() => post.mockReset().mockResolvedValue({}));

describe("handleTelegramUpdate", () => {
  it("ignores groups, bots and anything without a sender", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ chat: { id: 7, type: "group" } }), call as never);
    await handleTelegramUpdate(fake.client, msg({ from: { id: 8, is_bot: true } }), call as never);
    await handleTelegramUpdate(fake.client, { update_id: 2 }, call as never);
    expect(call).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("connects with a good one-time link and greets by name", async () => {
    const { fake, call } = setup({ rpc: { outcome: "connected", owner_id: "u1" } });
    const code = generateConnectCode();
    await handleTelegramUpdate(fake.client, msg({ text: `/start ${code}` }), call as never);
    expect(fake.rpcCalls[0]).toMatchObject({ name: "consume_chat_app_code", args: { p_code_hash: hashConnectCode(code), p_external_id: "7" } });
    expect(JSON.stringify(fake.rpcCalls[0].args)).not.toContain(code);
    expect(sent(call)[0].text).toContain("connected as <b>Ann</b>");
  });

  it.each([
    ["invalid", MSG.badCode],
    ["already_linked", MSG.otherAccount],
    ["other_connected", MSG.otherAccount],
  ])("explains a %s code", async (outcome, text) => {
    const { fake, call } = setup({ rpc: { outcome, owner_id: "u1" } });
    await handleTelegramUpdate(fake.client, msg({ text: `/start ${generateConnectCode()}` }), call as never);
    expect(sent(call)[0].text).toBe(text);
  });

  it("does not even look up a start with a malformed code", async () => {
    const { fake, call } = setup({ linked: false });
    await handleTelegramUpdate(fake.client, msg({ text: "/start nope" }), call as never);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(sent(call)[0].text).toBe(MSG.notConnected);
  });

  it("/stop disconnects and says so", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ text: "/stop" }), call as never);
    expect(fake.writesTo("chat_app_links", "delete")).toHaveLength(1);
    expect(sent(call)[0].text).toBe(MSG.stopped);
  });

  it("tells an unconnected person how to connect, posts nothing", async () => {
    const { fake, call } = setup({ linked: false });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(sent(call)[0].text).toBe(MSG.notConnected);
    expect(post).not.toHaveBeenCalled();
  });

  it("refuses non-text and over-long text, and says changes made here do not reach the chat", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ text: undefined }), call as never);
    await handleTelegramUpdate(fake.client, msg({ text: "x".repeat(4001) }), call as never);
    await handleTelegramUpdate(fake.client, { update_id: 3, edited_message: msg().message }, call as never);
    expect(sent(call).map((s) => s.text)).toEqual([MSG.textOnly, MSG.tooLong, MSG.edited]);
    expect(post).not.toHaveBeenCalled();
  });

  it("posts straight to the only project, as source telegram, with the stored message id", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).toHaveBeenCalledWith(fake.client, { ideaId: P1, authorId: "u1", body: "hello", postedVia: "telegram", id: "cm1" });
  });

  it("does nothing twice for a repeated update", async () => {
    const { fake, call } = setup({ dupe: true });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("a reply to a copy posts to that copy's project, even with several projects", async () => {
    const { fake, call } = setup({ projects: [{ id: P1, title: "A" }, { id: P2, title: "B" }], orig: { idea_id: P2 } });
    await handleTelegramUpdate(fake.client, msg({ reply_to_message: { message_id: 3 } }), call as never);
    expect(post).toHaveBeenCalledWith(fake.client, expect.objectContaining({ ideaId: P2 }));
  });

  it("refuses a reply to a project the person has left", async () => {
    const { fake, call } = setup({ orig: { idea_id: P2 } });
    await handleTelegramUpdate(fake.client, msg({ reply_to_message: { message_id: 3 } }), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call)[0].text).toBe(MSG.notOnTeam);
  });

  it("asks which project with buttons, and posts nothing yet", async () => {
    const { fake, call } = setup({ projects: [{ id: P1, title: "A" }, { id: P2, title: "B" }] });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    const s = sent(call)[0];
    expect(s.text).toBe("Which project is this for?");
    expect(JSON.stringify(s.reply_markup)).toContain(`p:${INBOUND}:11111111`);
    expect(JSON.stringify(s.reply_markup)).toContain("Don't send it");
    expect(post).not.toHaveBeenCalled();
  });

  it("a button press posts the waiting text once, then edits the question", async () => {
    const { fake, call } = setup({ projects: [{ id: P1, title: "A" }, { id: P2, title: "B" }], awaiting: { id: INBOUND, body: "hello", chat_message_id: "cm1", prompt_message_id: "3" } });
    await handleTelegramUpdate(fake.client, { update_id: 5, callback_query: { id: "cb", from: { id: 7 }, message: { message_id: 3, chat: { id: 7, type: "private" } }, data: `p:${INBOUND}:22222222` } }, call as never);
    expect(post).toHaveBeenCalledWith(fake.client, expect.objectContaining({ ideaId: P2, body: "hello", id: "cm1" }));
    expect(call).toHaveBeenCalledWith("editMessageText", expect.objectContaining({ text: "Posted to <b>B</b>." }));
  });

  it("a second press (nothing waiting any more) posts nothing", async () => {
    const { fake, call } = setup({ awaiting: null });
    await handleTelegramUpdate(fake.client, { update_id: 6, callback_query: { id: "cb", from: { id: 7 }, message: { message_id: 3, chat: { id: 7, type: "private" } }, data: `p:${INBOUND}:11111111` } }, call as never);
    expect(post).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    const { fake } = setup();
    await expect(handleTelegramUpdate(fake.client, msg(), (async () => { throw new Error("x"); }) as never)).resolves.toBeUndefined();
  });
});
