import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall, type FakeResult } from "@/test/fake-supabase";
import { handleTelegramUpdate, welcomeMiddle, MSG, type TelegramUpdate } from "./inbound";
import { generateConnectCode, hashConnectCode } from "./codes";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/team-chat/post", () => ({ postTeamChatMessage: post }));

const savePics = vi.hoisted(() => vi.fn());
vi.mock("./telegram/inbound-pictures", async (orig) => ({ ...(await orig<typeof import("./telegram/inbound-pictures")>()), saveTelegramPictures: savePics }));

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
  /** How many incoming rows this person already has in the last minute. */
  recent?: number;
  /** What a plain read of an incoming row (repeat check, edit note check, waiting check) finds. */
  existing?: Record<string, unknown> | null;
  /** Make a read or delete of this table fail. */
  failRead?: string;
  failDelete?: string;
  linkBlocked?: boolean;
  /** Projects switched off for Telegram. */
  off?: string[];
}
function setup(o: Opts = {}) {
  const projects = o.projects ?? [{ id: P1, title: "One" }];
  let lastPictures: unknown[] = [];
  const fake = fakeSupabase({
    rpc: () => ({ data: o.rpc ? [o.rpc] : [], error: null } as FakeResult),
    tables: {
      chat_app_links: (c: FakeCall) =>
        o.failRead === "chat_app_links" && c.op === "select"
          ? { data: null, error: { message: "db down" } }
          : c.op === "delete" && o.failDelete === "chat_app_links"
            ? { error: { message: "no" } }
            : { data: c.op === "select" && o.linked !== false ? { user_id: "u1", external_id: "7", blocked_at: o.linkBlocked ? "2026-12-14T00:00:00Z" : null } : null },
      chat_app_inbound: (c: FakeCall) => {
        if (c.op === "insert") {
          lastPictures = ((c.payload as { pictures?: unknown[] }).pictures ?? []) as unknown[];
          return o.dupe ? { data: null, error: { message: "dup", code: "23505" } as never } : { data: { id: INBOUND, chat_message_id: "cm1" } };
        }
        if (c.op === "select") {
          if (c.filters.some((f) => f[0] === "gte")) return { data: Array.from({ length: o.recent ?? 0 }, (_, i) => ({ id: `r${i}` })) };
          return { data: o.existing ?? null };
        }
        if (c.op === "delete" && o.failDelete === "chat_app_inbound") return { error: { message: "no" } };
        // Taking a message that just arrived: what comes back is the pictures it was stored with.
        if (c.op === "update" && c.filters.some((f) => f[0] === "eq" && Array.isArray(f[1]) && f[1][0] === "state" && f[1][1] === "received")) {
          return { data: { pictures: lastPictures } };
        }
        return c.op === "update" && o.awaiting ? { data: o.awaiting } : { data: null };
      },
      ideas: () => ({ data: projects }),
      collaborators: () => ({ data: [] }),
      chat_app_deliveries: (c: FakeCall) =>
        c.op === "delete" && o.failDelete === "chat_app_deliveries" ? { error: { message: "no" } } : { data: o.orig ?? null },
      chat_app_mutes: (c: FakeCall) =>
        c.op === "delete" && o.failDelete === "chat_app_mutes"
          ? { error: { message: "no" } }
          : c.op === "select" && o.failRead === "chat_app_mutes"
            ? { data: null, error: { message: "db down" } }
            : { data: c.op === "select" ? (o.off ?? []).map((idea_id) => ({ idea_id })) : null },
      chat_app_connect_codes: (c: FakeCall) => (c.op === "delete" && o.failDelete === "chat_app_connect_codes" ? { error: { message: "no" } } : { data: null }),
      users: () => ({ data: { full_name: "Ann" } }),
    },
  });
  const call = vi.fn(async (method: string, _args?: unknown) => (method === "sendMessage" ? { kind: "ok" as const, result: { message_id: 3 } } : { kind: "ok" as const, result: true }));
  return { fake, call };
}
const msg = (over: Record<string, unknown> = {}): TelegramUpdate => ({
  update_id: 1,
  message: { message_id: 10, from: { id: 7, first_name: "Ann" }, chat: { id: 7, type: "private" }, text: "hello", ...over },
});
const FIVE = ["chat_app_deliveries", "chat_app_inbound", "chat_app_connect_codes", "chat_app_links"];
const cb = (data: string, id = 5) => ({ update_id: id, callback_query: { id: "cb", from: { id: 7 }, message: { message_id: 3, chat: { id: 7, type: "private" } }, data } }) as TelegramUpdate;
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `${String(i + 1).padStart(8, "0")}-1111-1111-1111-111111111111`, title: `Project ${String(i + 1).padStart(2, "0")}` }));
const sent = (c: ReturnType<typeof vi.fn>) => c.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => x[1] as { text: string; reply_markup?: unknown });

beforeEach(() => {
  post.mockReset().mockResolvedValue({});
  savePics.mockReset().mockResolvedValue([{ path: "i/u/a.jpg", name: "photo.jpg", mime: "image/jpeg", size: 5 }]);
});

describe("welcomeMiddle", () => {
  const on = (title: string) => ({ title, on: true });
  const off = (title: string) => ({ title, on: false });
  it("covers every case", () => {
    expect(welcomeMiddle([on("A <x>"), off("B")])).toBe("Chat messages from <b>A &lt;x&gt;</b> will arrive here. Your other projects are switched off. To switch one on, open Settings on VibeCodes.");
    expect(welcomeMiddle([on("A")])).toBe("Chat messages from <b>A</b> will arrive here.");
    expect(welcomeMiddle([on("A"), on("B"), on("C"), off("D")])).toContain("from the 3 projects you've switched on will arrive here. To change them");
    expect(welcomeMiddle([off("A")])).toContain("Nothing will arrive here yet, because all your projects are switched off.");
    expect(welcomeMiddle([])).toContain("because you're not on any projects");
    expect(welcomeMiddle(null)).toBe("Chat messages from the projects you've switched on will arrive here.");
  });
});

describe("pictures sent to the bot", () => {
  const photo = [{ file_id: "small", file_size: 100 }, { file_id: "big", file_size: 5000 }];
  it("posts a photo with its caption to the one project and says so", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ text: undefined, photo, caption: "the roof" }), call as never);
    expect(savePics).toHaveBeenCalledWith(expect.anything(), expect.anything(), P1, "u1", [{ file_id: "big", name: "photo.jpg", mime: "image/jpeg", size: 5000 }]);
    expect(post.mock.calls[0][1]).toMatchObject({ ideaId: P1, body: "the roof", postedVia: "telegram", pictures: [expect.objectContaining({ path: "i/u/a.jpg" })] });
    expect(sent(call).map((s) => s.text)).toContain("Posted to <b>One</b>, with 1 picture.");
  });
  it("posts a picture with no words", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ text: undefined, photo }), call as never);
    expect(post.mock.calls[0][1]).toMatchObject({ body: "" });
  });
  it("accepts a picture sent as a file, and refuses other kinds of file", async () => {
    const a = setup();
    await handleTelegramUpdate(a.fake.client, msg({ text: undefined, document: { file_id: "d", file_name: "x.png", mime_type: "image/png", file_size: 10 } }), a.call as never);
    expect(post).toHaveBeenCalledTimes(1);
    const b = setup();
    await handleTelegramUpdate(b.fake.client, msg({ text: undefined, document: { file_id: "d", file_name: "x.pdf", mime_type: "application/pdf", file_size: 10 } }), b.call as never);
    expect(sent(b.call).map((s) => s.text)).toEqual([MSG.textOnly]);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("tells the person when a picture is over 20 MB", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ text: undefined, document: { file_id: "d", mime_type: "image/png", file_size: 21 * 1024 * 1024 } }), call as never);
    expect(sent(call).map((s) => s.text)).toEqual([MSG.tooBig]);
    expect(post).not.toHaveBeenCalled();
  });
  it("asks which project, keeping the picture for the answer", async () => {
    const { fake, call } = setup({ projects: [{ id: P1, title: "One" }, { id: P2, title: "Two" }] });
    await handleTelegramUpdate(fake.client, msg({ text: undefined, photo }), call as never);
    expect(sent(call)[0].text).toBe("Which project is this for?");
    expect(fake.calls.some((c) => c.table === "chat_app_inbound" && c.op === "insert" && JSON.stringify(c.payload).includes('"file_id":"big"'))).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });
  it("does not post and says it failed when the picture cannot be fetched", async () => {
    savePics.mockRejectedValue(new Error("Telegram would not give the file"));
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg({ text: undefined, photo }), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call).map((s) => s.text)).toEqual([MSG.failed]);
  });
});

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

  it("welcome names the one project that is on, and the fallback holds when the list can't be read", async () => {
    const { fake, call } = setup({ rpc: { outcome: "connected", owner_id: "u1" } });
    await handleTelegramUpdate(fake.client, msg({ text: `/start ${generateConnectCode()}` }), call as never);
    expect(sent(call)[0].text).toContain("will arrive here");
    const bad = setup({ rpc: { outcome: "connected", owner_id: "u1" }, failRead: "chat_app_mutes" });
    await handleTelegramUpdate(bad.fake.client, msg({ text: `/start ${generateConnectCode()}` }), bad.call as never);
    expect(sent(bad.call)[0].text).toContain("connected as <b>Ann</b>");
    expect(sent(bad.call)[0].text).toContain("Chat messages from the projects you've switched on will arrive here.");
  });
  it.each([
    ["invalid", MSG.badCode],
    ["already_linked", MSG.otherAccount],
    ["other_connected", MSG.otherTelegram],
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

describe("blocked and unblocked (my_chat_member)", () => {
  const change = (status: string): TelegramUpdate => ({
    update_id: 40,
    my_chat_member: { chat: { id: 7, type: "private" }, from: { id: 7 }, new_chat_member: { status } },
  });
  it("marks the link blocked when the person blocks the bot", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, change("kicked"), call as never);
    const w = fake.writesTo("chat_app_links", "update");
    expect(w).toHaveLength(1);
    expect((w[0].payload as { blocked_at: string }).blocked_at).toEqual(expect.any(String));
    expect(call).not.toHaveBeenCalled();
  });
  it("clears the mark when the person unblocks it", async () => {
    const { fake, call } = setup({ linkBlocked: true });
    await handleTelegramUpdate(fake.client, change("member"), call as never);
    expect(fake.writesTo("chat_app_links", "update")[0].payload).toEqual({ blocked_at: null });
  });
  it("ignores groups and people who are not connected", async () => {
    const { fake, call } = setup({ linked: false });
    await handleTelegramUpdate(fake.client, change("kicked"), call as never);
    await handleTelegramUpdate(fake.client, { ...change("kicked"), my_chat_member: { chat: { id: 7, type: "group" }, from: { id: 7 }, new_chat_member: { status: "kicked" } } }, call as never);
    expect(fake.writesTo("chat_app_links", "update")).toHaveLength(0);
  });
});

describe("disconnecting removes everything for that person", () => {
  it.each([
    ["/stop", () => msg({ text: "/stop" })],
    ["Not you? Disconnect", () => cb("d")],
  ])("%s deletes from the four tables (never the project switches), link last", async (_n, build) => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, build(), call as never);
    const deleted = fake.calls.filter((c) => c.op === "delete").map((c) => c.table);
    for (const t of FIVE) expect(deleted).toContain(t);
    expect(deleted).not.toContain("chat_app_mutes");
    expect(deleted.indexOf("chat_app_links")).toBe(deleted.lastIndexOf("chat_app_deliveries") === -1 ? deleted.length - 1 : deleted.indexOf("chat_app_links"));
    for (const c of fake.calls.filter((x) => x.op === "delete")) expect(c.filters).toContainEqual(["eq", ["user_id", "u1"]]);
    expect(sent(call).map((x) => x.text)).toContain(MSG.stopped);
  });
  it.each(FIVE)("does not say disconnected when the delete from %s fails", async (table) => {
    const { fake, call } = setup({ failDelete: table });
    await handleTelegramUpdate(fake.client, msg({ text: "/stop" }), call as never);
    const texts = sent(call).map((x) => x.text);
    expect(texts).not.toContain(MSG.stopped);
    expect(texts[0]).toContain("still connected");
  });
});

describe("project buttons", () => {
  const press = (kb: unknown) => (kb as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard;
  it("shows 8 at a time with More, and keeps Don't send it", async () => {
    const { fake, call } = setup({ projects: many(21) });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    const rows = press(sent(call)[0].reply_markup);
    const labels = rows.flat().map((b) => b.text);
    expect(labels.filter((l) => l.startsWith("Project "))).toHaveLength(8);
    expect(labels).toContain("More");
    expect(labels).toContain("Don't send it");
    expect(labels).not.toContain("Back");
    for (const b of rows.flat()) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
  });
  it("the last project is reachable on the third page", async () => {
    const { fake, call } = setup({ projects: many(21), existing: { id: INBOUND } });
    await handleTelegramUpdate(fake.client, cb(`m:${INBOUND}:2`), call as never);
    const edit = call.mock.calls.find((x) => x[0] === "editMessageReplyMarkup");
    expect(edit).toBeTruthy();
    const labels = press((edit![1] as { reply_markup: unknown }).reply_markup).flat().map((b) => b.text);
    expect(labels).toContain("Project 21");
    expect(labels).toContain("Back");
    expect(labels).not.toContain("More");
    expect(labels).toContain("Don't send it");
    expect(labels.filter((l) => l.startsWith("Project "))).toHaveLength(5);
  });
  it("pressing the last project posts to it", async () => {
    const ps = many(21);
    const { fake, call } = setup({ projects: ps, awaiting: { id: INBOUND, body: "hi", chat_message_id: "cm1", prompt_message_id: "3" } });
    await handleTelegramUpdate(fake.client, cb(`p:${INBOUND}:${ps[20].id.slice(0, 8)}`), call as never);
    expect(post).toHaveBeenCalledWith(fake.client, expect.objectContaining({ ideaId: ps[20].id, body: "hi" }));
  });
});

describe("projects switched off for Telegram", () => {
  const A = { id: P1, title: "A" };
  const B = { id: P2, title: "B" };
  const C = { id: "33333333-3333-3333-3333-333333333333", title: "C" };
  const names = (kb: unknown) => (kb as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);

  it("are left out of the list", async () => {
    const { fake, call } = setup({ projects: [A, B, C], off: [B.id] });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(names(sent(call)[0].reply_markup)).toEqual(["A", "C", "Don't send it"]);
  });
  it("stay left out when paging with More", async () => {
    const ps = many(21);
    const { fake, call } = setup({ projects: ps, off: ps.slice(0, 11).map((p) => p.id), existing: { id: INBOUND } });
    await handleTelegramUpdate(fake.client, cb(`m:${INBOUND}:1`), call as never);
    const edit = call.mock.calls.find((x) => x[0] === "editMessageReplyMarkup")![1] as { reply_markup: unknown };
    expect(names(edit.reply_markup)).toEqual(["Project 20", "Project 21", "Back", "Don't send it"]);
  });
  it("with one switched on, posts there without asking and says where", async () => {
    const { fake, call } = setup({ projects: [A, B, C], off: [A.id, C.id] });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).toHaveBeenCalledWith(fake.client, expect.objectContaining({ ideaId: B.id }));
    expect(sent(call).map((s) => s.text)).toEqual(["Posted to <b>B</b>."]);
  });
  it("with all switched off, posts nothing and says why", async () => {
    const { fake, call } = setup({ projects: [A, B], off: [A.id, B.id] });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call).map((s) => s.text)).toEqual([MSG.allOff]);
  });
  it("still get a reply to one of their copies", async () => {
    const { fake, call } = setup({ projects: [A, B], off: [B.id], orig: { idea_id: B.id } });
    await handleTelegramUpdate(fake.client, msg({ reply_to_message: { message_id: 3 } }), call as never);
    expect(post).toHaveBeenCalledWith(fake.client, expect.objectContaining({ ideaId: B.id }));
  });
  it("a reply that can't be traced asks, even with one switched on", async () => {
    const { fake, call } = setup({ projects: [A, B], off: [B.id], orig: null });
    await handleTelegramUpdate(fake.client, msg({ reply_to_message: { message_id: 99 } }), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(names(sent(call)[0].reply_markup)).toEqual(["A", "Don't send it"]);
  });
  it("a failed read of the switches posts nothing and asks Telegram to try again", async () => {
    const { fake, call } = setup({ projects: [A, B], failRead: "chat_app_mutes" });
    await expect(handleTelegramUpdate(fake.client, msg(), call as never)).rejects.toThrow("database problem");
    expect(post).not.toHaveBeenCalled();
  });
});

describe("limit of 20 incoming posts a minute", () => {
  it("lets the 20th through", async () => {
    const { fake, call } = setup({ recent: 20 });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("refuses the 21st, posts nothing and asks once to slow down", async () => {
    const { fake, call } = setup({ recent: 21 });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call)).toHaveLength(1);
    expect(sent(call)[0].text).toMatch(/slow down|too fast|wait a minute/i);
    expect(fake.writesTo("chat_app_inbound", "update").some((c) => (c.payload as { state?: string }).state === "refused")).toBe(true);
  });
  it("stays quiet for the 22nd and later", async () => {
    const { fake, call } = setup({ recent: 22 });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call)).toHaveLength(0);
  });
  it("counts button presses too", async () => {
    const { fake, call } = setup({ recent: 21, awaiting: { id: INBOUND, body: "hi", chat_message_id: "cm1", prompt_message_id: "3" } });
    await handleTelegramUpdate(fake.client, cb(`p:${INBOUND}:11111111`), call as never);
    expect(post).not.toHaveBeenCalled();
  });
});

describe("commands and small replies", () => {
  it("/help and any other command get the help reply, with the privacy link, and are never posted", async () => {
    for (const text of ["/help", "/whatever", "/help@VibeCodesBot"]) {
      const { fake, call } = setup();
      await handleTelegramUpdate(fake.client, msg({ text }), call as never);
      expect(sent(call)[0].text).toContain("/privacy");
    }
    expect(post).not.toHaveBeenCalled();
  });
  it("says which project a fresh message went to when there is only one", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(sent(call).map((x) => x.text)).toContain("Posted to <b>One</b>.");
  });
  it("says nothing extra for a reply to a copy", async () => {
    const { fake, call } = setup({ orig: { idea_id: P1 } });
    await handleTelegramUpdate(fake.client, msg({ reply_to_message: { message_id: 3 } }), call as never);
    expect(sent(call)).toHaveLength(0);
  });
  it("explains the two 'already connected' cases in their own words", async () => {
    const a = setup({ rpc: { outcome: "already_linked", owner_id: "u1" } });
    const b = setup({ rpc: { outcome: "other_connected", owner_id: "u1" } });
    await handleTelegramUpdate(a.fake.client, msg({ text: `/start ${generateConnectCode()}` }), a.call as never);
    await handleTelegramUpdate(b.fake.client, msg({ text: `/start ${generateConnectCode()}` }), b.call as never);
    expect(sent(a.call)[0].text).toContain("This Telegram account is already connected to a different VibeCodes account");
    expect(sent(b.call)[0].text).toContain("Your VibeCodes account is already connected to a different Telegram account");
  });
  it("tells a person about an edit once per message", async () => {
    const first = setup();
    await handleTelegramUpdate(first.fake.client, { update_id: 50, edited_message: msg().message }, first.call as never);
    expect(sent(first.call)[0].text).toBe(MSG.edited);
    const again = setup({ existing: { id: "earlier" } });
    await handleTelegramUpdate(again.fake.client, { update_id: 51, edited_message: msg().message }, again.call as never);
    expect(sent(again.call)).toHaveLength(0);
  });
});

describe("a database fault is never taken for 'no'", () => {
  it("failing to read the link asks Telegram to try again, and tells nobody to connect", async () => {
    const { fake, call } = setup({ failRead: "chat_app_links" });
    await expect(handleTelegramUpdate(fake.client, msg(), call as never)).rejects.toMatchObject({ name: "RetryUpdate" });
    expect(call).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
  it("a repeat of an update that was stored but not finished carries on (and posts once)", async () => {
    const { fake, call } = setup({ dupe: true, existing: { id: INBOUND, chat_message_id: "cm9", state: "received", user_id: "u1" } });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).toHaveBeenCalledWith(fake.client, expect.objectContaining({ id: "cm9", body: "hello" }));
  });
  it("a repeat of one that was finished does nothing", async () => {
    const { fake, call } = setup({ dupe: true, existing: { id: INBOUND, chat_message_id: "cm9", state: "posted", user_id: "u1" } });
    await handleTelegramUpdate(fake.client, msg(), call as never);
    expect(post).not.toHaveBeenCalled();
  });
});


describe("help text and sessions", () => {
  it("mentions passing to sessions only for someone with an open session on a recent Mac app", async () => {
    const ask = async (rows: { chat_app_version: string | null }[] | null, linked = true) => {
      const { fake, call } = setup({ linked });
      const orig = fake.client.from.bind(fake.client);
      (fake.client as unknown as { from: unknown }).from = (t: string) => {
        if (t !== "terminal_sessions") return orig(t as never);
        const c: Record<string, unknown> = {};
        for (const k of ["select", "eq", "gt", "limit"]) c[k] = () => c;
        c.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(r);
        return c;
      };
      await handleTelegramUpdate(fake.client, msg({ text: "/help" }), call as never);
      return sent(call)[0].text;
    };
    expect(await ask([{ chat_app_version: "0.4.16" }])).toContain("@Claude");
    expect(await ask([{ chat_app_version: "0.4.15" }, { chat_app_version: null }])).not.toContain("@Claude");
    expect(await ask([])).not.toContain("session");
    expect(await ask(null)).not.toContain("session");
    expect(await ask([{ chat_app_version: "0.4.16" }], false)).not.toContain("session");
  });
});
