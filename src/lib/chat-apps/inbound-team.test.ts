import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { handleTelegramUpdate, MSG, type TelegramUpdate } from "./inbound";

const post = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => vi.fn());
const listSessions = vi.hoisted(() => vi.fn());
type R = { id: string; full_name: string; is_bot: boolean };
const roster = vi.hoisted(() => ({ value: [] as R[] }));
vi.mock("@/lib/team-chat/post", () => ({ postTeamChatMessage: post, fetchChatRoster: async () => roster.value }));
vi.mock("@/lib/terminal/chat-nudge", () => ({ nudgeSessionForChat: vi.fn(async () => {}) }));
vi.mock("@/lib/team-chat/handover", async (orig) => ({
  ...(await orig<typeof import("@/lib/team-chat/handover")>()),
  routeChatToSessions: route,
  listSessionsForChat: listSessions,
}));

const P1 = "11111111-1111-1111-1111-111111111111";
const P2 = "22222222-2222-2222-2222-222222222222";
const ROW = "99999999-9999-9999-9999-999999999999";
const SID = "abcdef0123456789";
const ME: R = { id: "u1", full_name: "Nick Ball", is_bot: false };
const SAM: R = { id: "aaaaaaaa-0000-0000-0000-000000000001", full_name: "Sam Taylor", is_bot: false };
const ATLAS: R = { id: "bbbbbbbb-0000-0000-0000-000000000001", full_name: "Atlas", is_bot: true };
const PLANNER: R = { id: "eeeeeeee-0000-0000-0000-000000000002", full_name: "Planner", is_bot: true };
const future = () => new Date(Date.now() + 3_600_000).toISOString();

interface Opts {
  projects?: { id: string; title: string }[];
  picking?: { id: string; idea_id: string | null; body: string | null } | null;
  question?: { id: string; idea_id: string; mention: string; chosen_sid: string | null; expires_at: string } | null;
  taken?: boolean;
}
const eq = (c: FakeCall, col: string, v: string) => c.filters.some((f) => f[0] === "eq" && Array.isArray(f[1]) && f[1][0] === col && f[1][1] === v);

function setup(o: Opts = {}) {
  const projects = o.projects ?? [{ id: P1, title: "Northwind" }];
  const fake = fakeSupabase({
    tables: {
      chat_app_links: () => ({ data: { user_id: "u1", external_id: "7", blocked_at: null } }),
      chat_app_inbound: (c) => {
        if (c.op === "insert") return { data: { id: ROW, chat_message_id: "cm1" } };
        if (c.op === "select") {
          if (c.filters.some((f) => f[0] === "gte")) return { data: [] };
          if (eq(c, "state", "picking")) return { data: o.picking ?? null };
          if (eq(c, "state", "awaiting_words")) return { data: o.question ?? null };
          return { data: null };
        }
        if (c.op === "update") {
          if (eq(c, "state", "picking") || eq(c, "state", "awaiting_words")) return { data: o.taken === false ? null : { id: ROW } };
          if (eq(c, "state", "received")) return { data: { pictures: [] } };
        }
        return { data: null };
      },
      ideas: () => ({ data: projects }),
      collaborators: () => ({ data: [] }),
      chat_app_deliveries: () => ({ data: null }),
      chat_app_mutes: () => ({ data: [] }),
      bot_profiles: () => ({ data: [{ id: ATLAS.id, role: "Full Stack Engineer" }, { id: PLANNER.id, role: "Planner" }] }),
      users: () => ({ data: { full_name: "Nick" } }),
    },
  });
  const call = vi.fn(async (m: string, _a?: unknown) => (m === "sendMessage" ? { kind: "ok" as const, result: { message_id: 3 } } : { kind: "ok" as const, result: true }));
  return { fake, call };
}
const say = (text: string, over: Record<string, unknown> = {}): TelegramUpdate => ({
  update_id: 1,
  message: { message_id: 10, from: { id: 7 }, chat: { id: 7, type: "private" }, text, ...over },
});
const press = (data: string): TelegramUpdate => ({ update_id: 5, callback_query: { id: "cb", from: { id: 7 }, message: { message_id: 3, chat: { id: 7, type: "private" } }, data } });
type Btn = { text: string; callback_data: string };
type Sent = { text: string; reply_markup?: { inline_keyboard?: Btn[][]; force_reply?: boolean; input_field_placeholder?: string } };
const sent = (c: ReturnType<typeof vi.fn>) => c.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => x[1] as Sent);
const edits = (c: ReturnType<typeof vi.fn>) => c.mock.calls.filter((x) => x[0] === "editMessageText").map((x) => x[1] as Sent);
const texts = (m: Sent) => (m.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text);
const popup = (c: ReturnType<typeof vi.fn>) => c.mock.calls.filter((x) => x[0] === "answerCallbackQuery").map((x) => (x[1] as { text?: string }).text);

beforeEach(() => {
  roster.value = [ME, SAM, ATLAS, PLANNER];
  post.mockReset().mockResolvedValue({});
  route.mockReset().mockResolvedValue([]);
  const s = { sid: SID, tool: "claude", machine: "Studio Mac", tab: "Northwind · abcd", createdAt: "2026-12-16T00:00:00Z" };
  listSessions.mockReset().mockResolvedValue({ ready: [s], choosable: [{ ...s, closed: false }], outdated: [] });
});

describe("/team", () => {
  it("lists people, then your sessions, then agents with their job; never you; one project goes straight to the list", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, say("/team"), call as never);
    const m = sent(call)[0];
    expect(m.text).toBe("Who is this for on <b>Northwind</b>? People first, then your open coding sessions, then AI agents.");
    expect(texts(m)).toEqual(["Sam Taylor", "Claude · Northwind · abcd", "Atlas · Full Stack Engineer", "Planner", "Don't send it"]);
    expect(post).not.toHaveBeenCalled();
  });
  it("asks which project when there are two", async () => {
    const { fake, call } = setup({ projects: [{ id: P1, title: "Northwind" }, { id: P2, title: "Harbour" }] });
    await handleTelegramUpdate(fake.client, say("/team"), call as never);
    expect(sent(call)[0].text).toBe("Which project is this for?");
    const data = (sent(call)[0].reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data);
    expect(data[0]).toBe(`p:${ROW}:`.replace("p:", "w:") + P2.slice(0, 8));
    expect(data.at(-1)).toBe(`x:${ROW}`);
  });
  it("says so when every project is off or there are none", async () => {
    const { fake, call } = setup({ projects: [] });
    await handleTelegramUpdate(fake.client, say("/team"), call as never);
    expect(sent(call)[0].text).toBe(MSG.noProjects);
  });
  it("pages 13 people and 13 agents, with every callback under 64 bytes", async () => {
    roster.value = [ME, ...Array.from({ length: 13 }, (_, i) => ({ id: `cccccccc-${String(i).padStart(4, "0")}-0000-0000-000000000000`, full_name: `Person ${String(i).padStart(2, "0")}`, is_bot: false })), ...Array.from({ length: 13 }, (_, i) => ({ id: `dddddddd-${String(i).padStart(4, "0")}-0000-0000-000000000000`, full_name: `Agent ${String(i).padStart(2, "0")}`, is_bot: true }))];
    listSessions.mockResolvedValue({ ready: [], choosable: [], outdated: [] });
    const { fake, call } = setup({ projects: [{ id: P1, title: "Northwind" }, { id: P2, title: "Harbour" }] });
    await handleTelegramUpdate(fake.client, say("/team person"), call as never);
    const m = sent(call)[0];
    const data = (m.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data);
    expect(texts(m)).toContain("More");
    expect(data.every((d) => Buffer.byteLength(d) <= 64)).toBe(true);
    expect(texts(m)[0]).toBe("Person 00 · Harbour");
    expect(texts(m).filter((t) => t.startsWith("Person")).length).toBe(8);
    // Back / More move between pages: 26 matches over two projects is 4 pages of 8.
    const { fake: f2, call: c2 } = setup({ picking: { id: ROW, idea_id: null, body: "person" }, projects: [{ id: P1, title: "Northwind" }, { id: P2, title: "Harbour" }] });
    await handleTelegramUpdate(f2.client, press(`t:${ROW}:3`), c2 as never);
    const last = edits(c2)[0];
    expect(texts(last).filter((t) => t.startsWith("Person")).length).toBe(26 - 24);
    expect(texts(last)).toContain("Back");
    expect(texts(last)).not.toContain("More");
  });
  it("leaves out sessions that need the Mac app updated, and says so", async () => {
    listSessions.mockResolvedValue({ ready: [], choosable: [], outdated: ["claude"] });
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, say("/team"), call as never);
    expect(sent(call)[0].text).toContain(MSG.help().slice(0, 0) + "Sessions that need the Mac app updated aren't listed.");
    expect(texts(sent(call)[0])).not.toContain("Claude · Northwind · abcd");
  });
  it("/team atl with one match goes straight to the question with the reply bar open", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, say("/team atl"), call as never);
    const m = sent(call)[0];
    expect(m.text).toBe("Write your message for <b>@Atlas</b>. It goes to <b>Northwind</b>'s chat.");
    expect(m.reply_markup).toEqual({ force_reply: true, input_field_placeholder: "Message for Atlas" });
    const upd = fake.calls.find((c) => c.table === "chat_app_inbound" && c.op === "update" && (c.payload as { state?: string }).state === "awaiting_words");
    expect(upd?.payload).toMatchObject({ mention: "@Atlas", chosen_sid: null, idea_id: P1 });
  });
  it("/team with several matches lists only those; with none it says so and carries on", async () => {
    const a = setup();
    await handleTelegramUpdate(a.fake.client, say("/team a"), a.call as never);
    expect(sent(a.call)[0].text).toContain('names match "a". Who is this for?');
    const b = setup();
    await handleTelegramUpdate(b.fake.client, say("/team zed"), b.call as never);
    expect(sent(b.call)[0].text.startsWith('Nobody called "zed" on your switched-on projects. Who is this for on <b>Northwind</b>?')).toBe(true);
    expect(texts(sent(b.call)[0])).toContain("Sam Taylor");
  });
  it("pressing a name edits the list to 'Picked', then asks with the reply bar open", async () => {
    const { fake, call } = setup({ picking: { id: ROW, idea_id: P1, body: null } });
    await handleTelegramUpdate(fake.client, press(`k:${ROW}:u${ATLAS.id.slice(0, 8)}`), call as never);
    expect(edits(call)[0].text).toBe("Picked <b>Atlas</b> on <b>Northwind</b>.");
    expect(sent(call)[0].reply_markup).toEqual({ force_reply: true, input_field_placeholder: "Message for Atlas" });
  });
  it("with one project on and several matches, /team stores that project on the row", async () => {
    const { fake, call } = setup();
    await handleTelegramUpdate(fake.client, say("/team a"), call as never);
    const upd = fake.calls.find((c) => c.table === "chat_app_inbound" && c.op === "update" && (c.payload as { idea_id?: string }).idea_id === P1);
    expect(upd).toBeTruthy();
  });
  it("a row with no project still works when only one project is on (name press and paging)", async () => {
    const a = setup({ picking: { id: ROW, idea_id: null, body: "a" } });
    await handleTelegramUpdate(a.fake.client, press(`k:${ROW}:u${ATLAS.id.slice(0, 8)}`), a.call as never);
    expect(edits(a.call)[0].text).toBe("Picked <b>Atlas</b> on <b>Northwind</b>.");
    expect(sent(a.call)[0].reply_markup).toEqual({ force_reply: true, input_field_placeholder: "Message for Atlas" });
    const b = setup({ picking: { id: ROW, idea_id: null, body: null } });
    await handleTelegramUpdate(b.fake.client, press(`t:${ROW}:0`), b.call as never);
    expect(edits(b.call).length).toBe(1);
    expect(b.call).not.toHaveBeenCalledWith("answerCallbackQuery", expect.objectContaining({ text: MSG.stale }));
  });
  it("pressing a session names the tab and says it goes to that session", async () => {
    const { fake, call } = setup({ picking: { id: ROW, idea_id: P1, body: null } });
    await handleTelegramUpdate(fake.client, press(`k:${ROW}:s${SID.slice(0, 8)}`), call as never);
    expect(sent(call)[0].text).toBe("Write your message for <b>@Claude</b> (Northwind · abcd). It goes to <b>Northwind</b>'s chat and to that session.");
  });
  it("an old or already-used list only gets the pop-up", async () => {
    const a = setup({ picking: null });
    await handleTelegramUpdate(a.fake.client, press(`k:${ROW}:u${ATLAS.id.slice(0, 8)}`), a.call as never);
    expect(popup(a.call)).toContain(MSG.stale);
    expect(sent(a.call)).toHaveLength(0);
    const b = setup({ picking: { id: ROW, idea_id: P1, body: null }, taken: false });
    await handleTelegramUpdate(b.fake.client, press(`k:${ROW}:u${ATLAS.id.slice(0, 8)}`), b.call as never);
    expect(popup(b.call)).toContain(MSG.stale);
    expect(sent(b.call)).toHaveLength(0);
  });
  it("a name that has left the team is refused as stale", async () => {
    const { fake, call } = setup({ picking: { id: ROW, idea_id: P1, body: null } });
    await handleTelegramUpdate(fake.client, press(`k:${ROW}:u99999999`), call as never);
    expect(popup(call)).toContain(MSG.stale);
  });
  it("'Don't send it' under a list says Not sent", async () => {
    const fake = fakeSupabase({
      tables: {
        chat_app_links: () => ({ data: { user_id: "u1", external_id: "7", blocked_at: null } }),
        chat_app_inbound: (c) => (c.op === "update" && c.filters.some((f) => f[0] === "in") ? { data: { id: ROW } } : c.op === "update" ? { data: null } : c.op === "select" ? { data: [] } : { data: { id: "m" } }),
        ideas: () => ({ data: [{ id: P1, title: "Northwind" }] }),
        collaborators: () => ({ data: [] }),
        chat_app_mutes: () => ({ data: [] }),
      },
    });
    const call = vi.fn(async () => ({ kind: "ok" as const, result: true }));
    await handleTelegramUpdate(fake.client, press(`x:${ROW}`), call as never);
    expect((call.mock.calls as unknown as [string, { text?: string }][]).find((x) => x[0] === "editMessageText")?.[1].text).toBe("Not sent.");
  });
});

describe("a reply to the /team question", () => {
  const q = (over: Partial<NonNullable<Opts["question"]>> = {}) => ({ id: "q1", idea_id: P1, mention: "@Atlas", chosen_sid: null, expires_at: future(), ...over });
  const reply = (text = "Can you check this?") => say(text, { reply_to_message: { message_id: 3 } });

  it("posts with the exact full name in front, not as a reply, and says where it went", async () => {
    const { fake, call } = setup({ question: q() });
    await handleTelegramUpdate(fake.client, reply(), call as never);
    expect(post.mock.calls[0][1]).toMatchObject({ ideaId: P1, body: "@Atlas Can you check this?", postedVia: "telegram" });
    expect(post.mock.calls[0][1].replyToMessageId).toBeUndefined();
    expect(sent(call).map((s) => s.text)).toEqual(["Posted to <b>Northwind</b> for @Atlas."]);
  });
  it("a session pick passes that exact session on, with no 'which one' question", async () => {
    route.mockResolvedValue([{ id: "h1", tool: "claude", state: "waiting", label: "Claude on Northwind · abcd", reason: null }]);
    const { fake, call } = setup({ question: q({ mention: "@Claude", chosen_sid: SID }) });
    await handleTelegramUpdate(fake.client, reply("run the tests"), call as never);
    expect(post.mock.calls[0][1].body).toBe("@Claude run the tests");
    expect(route).toHaveBeenCalledWith(fake.client, expect.objectContaining({ chosenSid: SID, tools: ["claude"], replyToMessageId: null }));
    expect(sent(call).some((s) => s.reply_markup?.inline_keyboard)).toBe(false);
  });
  it("a reply that comes after 24 hours posts nothing", async () => {
    const { fake, call } = setup({ question: q({ expires_at: new Date(Date.now() - 1000).toISOString() }) });
    await handleTelegramUpdate(fake.client, reply(), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call).map((s) => s.text)).toEqual([MSG.questionExpired]);
  });
  it("posts nothing when the person picked has left the team", async () => {
    roster.value = [ME, SAM];
    const { fake, call } = setup({ question: q() });
    await handleTelegramUpdate(fake.client, reply(), call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(call).map((s) => s.text)).toEqual(["@Atlas is no longer on that project's team, so this was not posted."]);
  });
  it("posts nothing when the project was switched off since", async () => {
    const fake = setup({ question: q() });
    // a project the person is no longer on
    const gone = setup({ question: q({ idea_id: P2 }) });
    await handleTelegramUpdate(gone.fake.client, reply(), gone.call as never);
    expect(post).not.toHaveBeenCalled();
    expect(sent(gone.call).map((s) => s.text)).toEqual([MSG.notOnTeam]);
    expect(fake.call).not.toHaveBeenCalled();
  });
  it("a plain message that is not a reply to the question gets no name", async () => {
    const { fake, call } = setup({ question: q() });
    await handleTelegramUpdate(fake.client, say("just a note"), call as never);
    expect(post.mock.calls[0][1].body).toBe("just a note");
  });
  it("a reply to some other message goes the normal way", async () => {
    const { fake, call } = setup({ question: null });
    await handleTelegramUpdate(fake.client, reply("hello"), call as never);
    expect(post.mock.calls[0][1].body).toBe("hello");
  });
  it("a picture with a caption carries the name on its words", async () => {
    const { fake, call } = setup({ question: q() });
    await handleTelegramUpdate(fake.client, say("", { text: undefined, caption: "look", photo: [{ file_id: "big", file_size: 5000 }], reply_to_message: { message_id: 3 } }), call as never);
    expect(post.mock.calls[0][1].body).toBe("@Atlas look");
  });
});
