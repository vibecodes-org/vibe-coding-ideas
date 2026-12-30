import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
const nudge = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/lib/terminal/chat-nudge", () => ({ nudgeSessionForChat: nudge }));
import {
  readySessions,
  choiceLabels,
  targetLabel,
  unnamedWording,
  friendlyMachineName,
  sessionTabNamesForMessages,
  planHandover,
  handoverStatusText,
  mayPassOn,
  routeChatToSessions,
  planPlain,
  NO_SESSION_OPEN_REASON,
  OLD_APP_REASON,
  READY_FRESH_MS,
  type SessionRow,
  type ReadySession,
} from "./handover";

const NOW = Date.parse("2026-12-16T10:00:00Z");
const row = (o: Partial<SessionRow> = {}): SessionRow => ({
  sid: "s1",
  agent: "claude",
  status: "active",
  expires_at: "2026-12-16T20:00:00Z",
  chat_ready_at: "2026-12-16T09:59:00Z",
  chat_app_version: "0.4.16",
  chat_machine: "Studio Mac",
  chat_state: "ready",
  machine_label: "Studio Mac",
  display_name: null,
  created_at: "2026-12-16T08:00:00Z",
  ...o,
});
const rs = (o: Partial<ReadySession>): ReadySession => ({ sid: "s", tool: "claude", machine: "A", tab: null, createdAt: "1", ...o });

describe("readySessions", () => {
  it("offers a fresh, ready, new-enough session", () => {
    expect(readySessions([row()], NOW).map((s) => s.sid)).toEqual(["s1"]);
  });
  it.each([
    ["ended", { status: "ended" }],
    ["expired", { expires_at: "2026-12-16T09:00:00Z" }],
    // "Can't take messages at all" (its hooks did not start): never offered.
    ["can't-take-messages", { chat_state: "not_ready" }],
    ["never checked in", { chat_ready_at: null }],
    ["old app", { chat_app_version: "0.4.15" }],
    ["no app version", { chat_app_version: null }],
    ["unknown tool", { agent: "other" }],
  ] as [string, Partial<SessionRow>][])("does not offer a %s session", (_n, o) => {
    expect(readySessions([row(o)], NOW)).toEqual([]);
  });
});

// Replaces the old rows "not ready" and "stale check-in" above. The one flag used to mean both "open
// and new enough" and "safe to type right now", so a session busy at its last check-in, or one whose
// Mac had dozed off for a while, was treated as not open and a message to it was refused. Now the
// list means "open and new enough"; whether it is safe now only decides whether the claim waits.
describe("readySessions: open and able, not just safe this second", () => {
  it("offers a busy session (it takes the message when it is free)", () => {
    expect(readySessions([row({ chat_state: "busy" })], NOW).map((s) => s.sid)).toEqual(["s1"]);
  });
  it("offers a session whose Mac has been quiet for longer than the check-in window (it waits, then gets it)", () => {
    expect(readySessions([row({ chat_ready_at: new Date(NOW - READY_FRESH_MS - 1000).toISOString() })], NOW).map((s) => s.sid)).toEqual(["s1"]);
  });
  it("two sessions of one tool, one of them busy, still asks which one", () => {
    const sessions = readySessions([row({ sid: "a" }), row({ sid: "b", chat_state: "busy" })], NOW);
    expect(planHandover({ tools: ["claude"], sessions })[0].kind).toBe("choose");
  });
});

describe("choiceLabels", () => {
  it("adds the Mac to the tab name when the Macs differ", () => {
    const l = choiceLabels([rs({ sid: "a", machine: "Studio", tab: "docs" }), rs({ sid: "b", machine: "Laptop", tab: "api" })]);
    expect(l.map((x) => x.label)).toEqual(["Claude on docs (Studio)", "Claude on api (Laptop)"]);
  });
  it("falls back to the Mac name when a session has no tab name", () => {
    const l = choiceLabels([rs({ sid: "a", machine: "Studio" }), rs({ sid: "b", machine: "Laptop" })]);
    expect(l.map((x) => x.label)).toEqual(["Claude on Studio", "Claude on Laptop"]);
  });
  // Card 1166: two never-renamed tabs on one Mac both read "Claude on <Mac>" and could not be told apart.
  // e90cd22f: told apart by when they started, never by a piece of their id.
  it("tells two unnamed sessions on one Mac apart by when they started", () => {
    const rows = [row({ sid: "9aef1111" }), row({ sid: "89a42222", created_at: "2026-12-16T09:48:00Z" })];
    const l = choiceLabels(readySessions(rows, NOW));
    expect(l.map((x) => x.label)).toEqual(["Claude on Unnamed, started 2 h ago", "Claude on Unnamed, started 12 min ago"]);
  });
  it("uses the typed name, then the automatic name, then the card title", () => {
    const rows = [
      row({ sid: "a1", display_name: " My tab ", auto_name: "Auto", task_title: "Card" }),
      row({ sid: "b2", auto_name: "List sharing", task_title: "Card", created_at: "2026-12-16T08:01:00Z" }),
      row({ sid: "c3", task_title: "Fix login", created_at: "2026-12-16T08:02:00Z" }),
    ];
    const l = choiceLabels(readySessions(rows, NOW));
    expect(l.map((x) => x.label)).toEqual(["Claude on My tab", "Claude on List sharing", "Claude on Fix login"]);
  });
  it("uses tab names when the Macs match", () => {
    const l = choiceLabels([rs({ sid: "a", tab: "docs" }), rs({ sid: "b", tab: "api" })]);
    expect(l.map((x) => x.label)).toEqual(["Claude on docs", "Claude on api"]);
  });
});

describe("unnamedWording", () => {
  it.each([
    ["2026-12-16T09:59:30Z", "Unnamed, started just now"],
    ["2026-12-16T10:00:30Z", "Unnamed, started just now"], // the clocks differ a little
    ["2026-12-16T09:48:00Z", "Unnamed, started 12 min ago"],
    ["2026-12-16T09:00:00Z", "Unnamed, started 1 h ago"],
    ["2026-12-13T10:00:00Z", "Unnamed, started 3 d ago"],
    ["not a time", "Unnamed"],
  ])("%s reads %s", (at, want) => expect(unnamedWording(at, NOW)).toBe(want));
});

describe("targetLabel (the session a saved status line names)", () => {
  it("names a named session as the lists do", () => {
    expect(targetLabel([rs({ sid: "a", tab: "docs" })], "a")).toBe("Claude on docs");
  });
  it("an unnamed one is just the tool: 'started 12 min ago' would be wrong when the line is read later", () => {
    const one = readySessions([row({ sid: "a" })], NOW);
    expect(targetLabel(one, "a")).toBe("Claude");
    const plan = planHandover({ tools: ["claude"], sessions: one })[0];
    expect(plan).toMatchObject({ kind: "straight", label: "Claude" });
    expect(planPlain({ sessions: one, outdated: [] })).toMatchObject({ kind: "straight", label: "Claude" });
    expect(handoverStatusText({ state: "passed", tool: "claude", label: "Claude" })).toBe("Passed to Claude");
  });
  it("adds the Mac to an unnamed one when the Macs differ", () => {
    const two = readySessions([row({ sid: "a" }), row({ sid: "b", chat_machine: "Laptop" })], NOW);
    expect(targetLabel(two, "b")).toBe("Claude on Laptop");
  });
});

describe("planHandover", () => {
  it("passes straight when exactly one session matches", () => {
    const p = planHandover({ tools: ["claude"], sessions: [rs({ sid: "a" })] });
    expect(p).toMatchObject([{ kind: "straight", sid: "a" }]);
  });
  it("asks which when several match", () => {
    const p = planHandover({ tools: ["claude"], sessions: [rs({ sid: "a" }), rs({ sid: "b" })] });
    expect(p[0].kind).toBe("choose");
  });
  it("refuses with a plain reason when the tool isn't open", () => {
    const p = planHandover({ tools: ["codex"], sessions: [rs({ sid: "a" })] });
    expect(p).toEqual([{ kind: "refuse", tool: "codex", reason: "Codex isn't open on this project" }]);
  });
  it("a reply goes to the session replied to only, whatever else is named", () => {
    const p = planHandover({ tools: ["codex", "claude"], sessions: [rs({ sid: "b", tool: "codex" })], reply: { sid: "a", tool: "claude" } });
    expect(p).toEqual([{ kind: "straight", tool: "claude", sid: "a", label: "" }]);
  });
  it("a reply to a session on an old app is refused, never sent elsewhere", () => {
    const p = planHandover({ tools: [], sessions: [rs({ sid: "b" })], reply: { sid: "a", tool: "claude", outdated: true } });
    expect(p[0].kind).toBe("refuse");
  });
  it("a tool with only an old app open says the app needs updating", () => {
    const p = planHandover({ tools: ["claude"], sessions: [], outdated: ["claude"] });
    expect(p[0]).toMatchObject({ kind: "refuse" });
    expect((p[0] as { reason: string }).reason).toMatch(/needs updating/);
  });
});

describe("handoverStatusText: cancelled", () => {
  it("says the person chose not to pass it on when they pressed the button", () => {
    expect(handoverStatusText({ state: "cancelled", tool: "claude", reason: "owner" })).toBe("Not passed on: you chose not to pass it on");
  });
  it("says the message was deleted only when it was", () => {
    expect(handoverStatusText({ state: "cancelled", tool: "claude", reason: "deleted" })).toBe("Not passed on: the message was deleted");
  });
});

describe("handoverStatusText", () => {
  it("says what happened in plain words", () => {
    expect(handoverStatusText({ state: "passed", tool: "claude", label: "Claude on Studio", passedAt: "2026-12-16T14:06:00Z" })).toBe("Passed to Claude on Studio at 14:06");
    const t = { state: "passed" as const, tool: "claude" as const, passedAt: "2026-12-16T11:02:00Z" };
    expect(handoverStatusText({ ...t, pictureCount: 0 })).toBe("Passed to Claude at 11:02");
    expect(handoverStatusText({ ...t, pictureCount: 1 })).toBe("Passed to Claude, with 1 picture, at 11:02");
    expect(handoverStatusText({ ...t, pictureCount: 2 })).toBe("Passed to Claude, with 2 pictures, at 11:02");
    expect(handoverStatusText({ state: "waiting", tool: "codex" })).toBe("Codex is busy. It gets this when it finishes");
    expect(handoverStatusText({ state: "refused", tool: "codex", reason: "Codex isn't open on this project" })).toBe("Not passed on: Codex isn't open on this project");
    expect(handoverStatusText({ state: "expired", tool: "claude" })).toMatch(/^Not passed on: you didn.t choose/);
  });
  it("never says passed for an unconfirmed one", () => {
    expect(handoverStatusText({ state: "unsure", tool: "claude" })).toMatch(/didn.t confirm/);
  });
});

describe("mayPassOn", () => {
  it("only a person's own message from the site or Telegram", () => {
    expect(mayPassOn({ postedVia: "board", authorId: "u", ownerId: "u" })).toBe(true);
    expect(mayPassOn({ postedVia: "telegram", authorId: "u", ownerId: "u" })).toBe(true);
    expect(mayPassOn({ postedVia: "ai_session", authorId: "u", ownerId: "u" })).toBe(false);
    expect(mayPassOn({ postedVia: "agent", authorId: "u", ownerId: "u" })).toBe(false);
    expect(mayPassOn({ postedVia: "board", authorId: "x", ownerId: "u" })).toBe(false);
  });
});

describe("routeChatToSessions", () => {
  it("records nothing for an AI post", async () => {
    const inserted: unknown[] = [];
    const service = { from: () => ({ insert: (r: unknown) => (inserted.push(r), {}) }) } as never;
    const out = await routeChatToSessions(service, { messageId: "m", ideaId: "i", ownerId: "u", authorId: "u", postedVia: "ai_session", body: "@Claude hi", tools: ["claude"] });
    expect(out).toEqual([]);
    expect(inserted).toEqual([]);
  });
});

// --- A plain Telegram message (no tool named, not a reply) from a person alone on the project ---
const OWNER = "u-owner";
const FRESH = new Date().toISOString();
const live = (o: Partial<SessionRow>): SessionRow =>
  row({ expires_at: new Date(Date.now() + 3_600_000).toISOString(), chat_ready_at: FRESH, ...o });

function plainSetup(o: { lastApp?: string | null; people?: number; bots?: number; sessions?: SessionRow[]; failTeam?: boolean; duplicate?: boolean; limited?: boolean } = {}) {
  const people = o.people ?? 1;
  const extra = Array.from({ length: Math.max(0, people - 1) }, (_, i) => ({ user_id: `p${i}` }));
  const users = [
    { id: OWNER, full_name: "Ann", is_bot: false, notification_preferences: null },
    ...extra.map((e) => ({ id: e.user_id, full_name: e.user_id, is_bot: false, notification_preferences: null })),
    ...Array.from({ length: o.bots ?? 0 }, (_, i) => ({ id: `b${i}`, full_name: `Bot ${i}`, is_bot: true, notification_preferences: null })),
  ];
  const fake = fakeSupabase({
    tables: {
      ideas: () => ({ data: { author_id: OWNER } }),
      collaborators: () => (o.failTeam ? { data: null, error: { message: "db down" } } : { data: extra }),
      idea_agents: () => ({ data: Array.from({ length: o.bots ?? 0 }, (_, i) => ({ bot_id: `b${i}` })) }),
      users: () => ({ data: users }),
      // The "which app did their last session use" guess asks for the version column alone.
      terminal_sessions: (c: FakeCall) => ({ data: c.columns === "chat_app_version" ? (o.lastApp ? [{ chat_app_version: o.lastApp }] : []) : (o.sessions ?? []) }),
      team_chat_handovers: (c: FakeCall) => (c.op === "insert" ? (o.duplicate ? { data: null, error: { message: "dup", code: "23505" } as never } : { data: { id: "h1" } }) : ({ data: null, count: o.limited ? 10 : 0 } as never)),
    },
  });
  return fake;
}
const plainIn = { messageId: "m1", ideaId: "i1", ownerId: OWNER, authorId: OWNER, postedVia: "telegram", body: "hello", tools: [] as never[], plainTelegram: true };
const inserted = (f: ReturnType<typeof plainSetup>) => f.writesTo("team_chat_handovers", "insert").map((c) => c.payload as Record<string, unknown>);

describe("a plain Telegram message from the only person on a project", () => {
  beforeEach(() => nudge.mockClear());

  it("one open session of any tool gets it", async () => {
    for (const agent of ["claude", "codex", "antigravity"] as const) {
      nudge.mockClear();
      const f = plainSetup({ sessions: [live({ sid: "s-" + agent, agent })] });
      const out = await routeChatToSessions(f.client, plainIn);
      expect(inserted(f)).toEqual([expect.objectContaining({ tool: agent, state: "waiting", target_sid: "s-" + agent, owner_id: OWNER })]);
      expect(out[0]).toMatchObject({ id: "h1", state: "waiting", tool: agent });
      expect(nudge).toHaveBeenCalledWith(OWNER, "s-" + agent);
    }
  });

  it("several sessions of one tool ask which one, picking nobody", async () => {
    const f = plainSetup({ sessions: [live({ sid: "a", chat_machine: "Studio" }), live({ sid: "b", chat_machine: "Laptop", machine_label: "Laptop" })] });
    const out = await routeChatToSessions(f.client, plainIn);
    expect(inserted(f)).toEqual([expect.objectContaining({ state: "choosing", any_tool: true })]);
    expect(inserted(f)[0]).not.toHaveProperty("target_sid");
    expect(out[0].options?.map((o) => o.sid)).toEqual(["a", "b"]);
    expect(nudge).not.toHaveBeenCalled();
  });

  it("sessions of different tools ask which one across all of them", async () => {
    const f = plainSetup({ sessions: [live({ sid: "a", agent: "claude" }), live({ sid: "b", agent: "codex", created_at: "2026-12-16T09:00:00Z" })] });
    const out = await routeChatToSessions(f.client, plainIn);
    expect(inserted(f)).toEqual([expect.objectContaining({ state: "choosing", any_tool: true })]);
    expect(out[0]).toMatchObject({ state: "choose", anyTool: true });
    expect(out[0].options?.map((o) => o.label).join("|")).toMatch(/Claude.*\|Codex|Codex.*\|Claude/);
    expect(nudge).not.toHaveBeenCalled();
  });

  it("none open, for a person whose last session ran an app that can do this: refused at once, never left waiting, and marked so no line names a tool", async () => {
    const f = plainSetup({ sessions: [], lastApp: "0.4.16" });
    const out = await routeChatToSessions(f.client, plainIn);
    expect(inserted(f)).toEqual([expect.objectContaining({ state: "refused", reason: NO_SESSION_OPEN_REASON, any_tool: true })]);
    expect(out[0]).toMatchObject({ state: "refused", reason: NO_SESSION_OPEN_REASON });
    expect(nudge).not.toHaveBeenCalled();
  });

  // Replaces "a session whose Mac app is too old is said so": that line is only for a person who
  // named a tool or replied to a session. A plain message from someone with only an old app, or with
  // no session ever, is just posted to the chat and nothing about sessions is said.
  it("no session ever: nothing about sessions is recorded or said", async () => {
    const f = plainSetup({ sessions: [], lastApp: null });
    expect(await routeChatToSessions(f.client, plainIn)).toEqual([]);
    expect(inserted(f)).toEqual([]);
  });

  it("only an old Mac app open: nothing about sessions is recorded or said", async () => {
    const f = plainSetup({ sessions: [live({ chat_app_version: "0.4.15" })], lastApp: "0.4.15" });
    expect(await routeChatToSessions(f.client, plainIn)).toEqual([]);
    expect(inserted(f)).toEqual([]);
    expect(nudge).not.toHaveBeenCalled();
  });

  it("last session ran an old app and none is open: nothing is said", async () => {
    const f = plainSetup({ sessions: [], lastApp: "0.4.15" });
    expect(await routeChatToSessions(f.client, plainIn)).toEqual([]);
  });

  it("too many passed on in a short time: refused with the reason, and nothing is typed into the session", async () => {
    const f = plainSetup({ sessions: [live({})], limited: true });
    const out = await routeChatToSessions(f.client, plainIn);
    expect(out[0]).toMatchObject({ state: "refused", reason: "too many messages passed on in a short time" });
    expect(inserted(f)).toEqual([expect.objectContaining({ state: "refused", any_tool: true })]);
    expect(inserted(f)[0]).not.toHaveProperty("target_sid");
    expect(nudge).not.toHaveBeenCalled();
  });

  it("a second person on the team: nothing is passed on", async () => {
    const f = plainSetup({ people: 2, sessions: [live({})] });
    expect(await routeChatToSessions(f.client, plainIn)).toEqual([]);
    expect(inserted(f)).toEqual([]);
    expect(nudge).not.toHaveBeenCalled();
  });

  it("an AI agent on the team does not count as a person", async () => {
    const f = plainSetup({ bots: 3, sessions: [live({})] });
    const out = await routeChatToSessions(f.client, plainIn);
    expect(out[0]).toMatchObject({ state: "waiting" });
  });

  it("only the sender's own sessions are looked at", async () => {
    const f = plainSetup({ sessions: [live({})] });
    await routeChatToSessions(f.client, plainIn);
    const q = f.calls.find((c) => c.table === "terminal_sessions")!;
    expect(q.filters).toContainEqual(["eq", ["user_id", OWNER]]);
    expect(q.filters).toContainEqual(["eq", ["idea_id", "i1"]]);
  });

  it("when the team cannot be counted, nothing is passed on", async () => {
    const f = plainSetup({ failTeam: true, sessions: [live({})] });
    expect(await routeChatToSessions(f.client, plainIn)).toEqual([]);
    expect(inserted(f)).toEqual([]);
    expect(nudge).not.toHaveBeenCalled();
  });

  it("a repeated delivery is passed on once (the second finds the first's record)", async () => {
    const f = plainSetup({ duplicate: true, sessions: [live({})] });
    const out = await routeChatToSessions(f.client, plainIn);
    expect(out[0].id).toBeNull();
    expect(nudge).not.toHaveBeenCalled();
  });

  it("is Telegram only: a website message, a named tool, a reply and an AI post are not covered", async () => {
    const f = plainSetup({ sessions: [live({})] });
    expect(await routeChatToSessions(f.client, { ...plainIn, postedVia: "board" })).toEqual([]);
    expect(await routeChatToSessions(f.client, { ...plainIn, tools: ["codex"] })).toEqual([]);
    expect(await routeChatToSessions(f.client, { ...plainIn, replyToMessageId: "r1" })).toEqual([]);
    expect(await routeChatToSessions(f.client, { ...plainIn, postedVia: "ai_session" })).toEqual([]);
    expect(await routeChatToSessions(f.client, { ...plainIn, authorId: "someone-else" })).toEqual([]);
    expect(inserted(f)).toEqual([]);
  });

  it("without the flag a plain Telegram message is still not passed on (website and teammates unchanged)", async () => {
    const f = plainSetup({ sessions: [live({})] });
    expect(await routeChatToSessions(f.client, { ...plainIn, plainTelegram: false })).toEqual([]);
    expect(inserted(f)).toEqual([]);
  });
});

describe("a message that names a tool, for people who cannot use sessions yet", () => {
  const named = { ...plainIn, plainTelegram: false, tools: ["claude" as const], body: "@Claude hi" };
  it("no session ever: no refusal line is recorded", async () => {
    const f = plainSetup({ sessions: [], lastApp: null });
    expect(await routeChatToSessions(f.client, named)).toEqual([]);
    expect(inserted(f)).toEqual([]);
  });
  it("new app, none open: the approved \"isn't open\" line stays", async () => {
    const f = plainSetup({ sessions: [], lastApp: "0.4.16" });
    const out = await routeChatToSessions(f.client, named);
    expect(out[0]).toMatchObject({ state: "refused", reason: "Claude isn't open on this project" });
  });
  it("only an old app open and that tool named: the approved \"needs updating\" line stays", async () => {
    const f = plainSetup({ sessions: [live({ chat_app_version: "0.4.15" })], lastApp: "0.4.15" });
    const out = await routeChatToSessions(f.client, named);
    expect(out[0]).toMatchObject({ state: "refused", reason: OLD_APP_REASON });
  });
  it("only an old app open and a different tool named: nothing is said", async () => {
    const f = plainSetup({ sessions: [live({ chat_app_version: "0.4.15" })], lastApp: "0.4.15" });
    expect(await routeChatToSessions(f.client, { ...named, tools: ["codex"] })).toEqual([]);
  });
  it("a new-app session of another tool is open: naming a tool that is not open still says so", async () => {
    const f = plainSetup({ sessions: [live({ agent: "codex" })], lastApp: "0.4.16" });
    const out = await routeChatToSessions(f.client, named);
    expect(out[0]).toMatchObject({ state: "refused", reason: "Claude isn't open on this project" });
  });
});

describe("two named tools, one session picked for each", () => {
  const two = { ...plainIn, plainTelegram: false, postedVia: "board", tools: ["claude" as const, "codex" as const], body: "@Claude @Codex hi" };
  const sess = [live({ sid: "c1", agent: "claude" }), live({ sid: "c2", agent: "claude", chat_machine: "Laptop", machine_label: "Laptop" }), live({ sid: "x1", agent: "codex" }), live({ sid: "x2", agent: "codex", chat_machine: "Laptop", machine_label: "Laptop" })];
  beforeEach(() => nudge.mockClear());
  it("passes on to both tools, one picked session each", async () => {
    const f = plainSetup({ sessions: sess, lastApp: "0.4.16" });
    await routeChatToSessions(f.client, { ...two, chosenSids: ["c2", "x1"] });
    expect(inserted(f).map((r) => [r.tool, r.state, r.target_sid])).toEqual([["claude", "waiting", "c2"], ["codex", "waiting", "x1"]]);
    expect(nudge).toHaveBeenCalledTimes(2);
  });
  it("one tool picked, the other has a single session: both are passed on", async () => {
    const f = plainSetup({ sessions: [sess[0], sess[1], sess[2]], lastApp: "0.4.16" });
    await routeChatToSessions(f.client, { ...two, chosenSids: ["c1"] });
    expect(inserted(f).map((r) => [r.tool, r.target_sid])).toEqual([["claude", "c1"], ["codex", "x1"]]);
  });
  it("a pick for a session that is no longer open is not trusted: that tool is asked about again", async () => {
    const f = plainSetup({ sessions: sess, lastApp: "0.4.16" });
    await routeChatToSessions(f.client, { ...two, chosenSids: ["gone", "x2"] });
    expect(inserted(f).map((r) => [r.tool, r.state])).toEqual([["claude", "choosing"], ["codex", "waiting"]]);
  });
});

describe("a busy or sleeping session still counts as open", () => {
  const named = { ...plainIn, plainTelegram: false, postedVia: "board", tools: ["claude" as const], body: "@Claude hi" };
  beforeEach(() => nudge.mockClear());
  it("a second message to a busy session waits for it, and is not called 'not open'", async () => {
    const f = plainSetup({ sessions: [live({ sid: "b1", chat_state: "busy" } as never)], lastApp: "0.4.16" });
    const out = await routeChatToSessions(f.client, named);
    expect(inserted(f)).toEqual([expect.objectContaining({ state: "waiting", target_sid: "b1" })]);
    expect(out[0]).toMatchObject({ state: "waiting" });
  });
  it("a Mac that has not checked in for a while (asleep) still gets the message waiting", async () => {
    const old = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const f = plainSetup({ sessions: [live({ sid: "z1", chat_ready_at: old })], lastApp: "0.4.16" });
    const out = await routeChatToSessions(f.client, named);
    expect(out[0]).toMatchObject({ state: "waiting" });
  });
});

describe("planPlain", () => {
  it("one, several of one tool, several tools, none, old", () => {
    expect(planPlain({ sessions: [rs({ sid: "a" })], outdated: [] })).toMatchObject({ kind: "straight", sid: "a" });
    expect(planPlain({ sessions: [rs({ sid: "a" }), rs({ sid: "b" })], outdated: [] })).toMatchObject({ kind: "choose", anyTool: true });
    expect(planPlain({ sessions: [rs({ sid: "a" }), rs({ sid: "b", tool: "codex" })], outdated: [] })).toMatchObject({ kind: "choose", anyTool: true });
    expect(planPlain({ sessions: [], outdated: [] })).toMatchObject({ kind: "refuse", reason: NO_SESSION_OPEN_REASON });
    expect(planPlain({ sessions: [], outdated: ["codex"] })).toMatchObject({ kind: "refuse", tool: "codex", reason: OLD_APP_REASON });
  });
});

describe("friendlyMachineName (card 1158 follow-up)", () => {
  it("drops .local and turns dashes into spaces", () => {
    expect(friendlyMachineName("Studio-Mac-mini.local")).toBe("Studio Mac mini");
    expect(friendlyMachineName("Studio-MacBook-Pro.local")).toBe("Studio MacBook Pro");
  });
  it("leaves an already friendly name alone and treats blank as unknown", () => {
    expect(friendlyMachineName("Studio Mac")).toBe("Studio Mac");
    expect(friendlyMachineName("  ")).toBeNull();
    expect(friendlyMachineName(null)).toBeNull();
  });
  it("is what the session list shows", () => {
    const now = Date.now();
    const row = {
      sid: "s1", agent: "claude", status: "active", expires_at: new Date(now + 60_000).toISOString(),
      chat_ready_at: new Date(now).toISOString(), chat_app_version: "9.9.9", chat_machine: "Studio-Mac-mini.local",
      chat_state: "ready", machine_label: null, display_name: null, task_title: null, created_at: "1",
    };
    expect(readySessions([row as never], now)[0].machine).toBe("Studio Mac mini");
  });
});

describe("sessionTabNamesForMessages (the tab behind a reply)", () => {
  const db = (opts: { linksError?: boolean; owner?: string } = {}) =>
    fakeSupabase({
      tables: {
        team_chat_message_sessions: () =>
          opts.linksError
            ? { data: null, error: { message: "db down" } }
            : { data: [{ message_id: "m1", sid: "abcd1234", user_id: "u1" }, { message_id: "m2", sid: "zzzz9999", user_id: "u1" }] },
        terminal_sessions: () => ({ data: [{ sid: "abcd1234", user_id: opts.owner ?? "u1", display_name: null, task_title: "Fix login" }] }),
        ideas: () => ({ data: { title: "Proj" } }),
      },
    });

  it("names the tab of each reply whose session is found, and skips the rest", async () => {
    const names = await sessionTabNamesForMessages(db().client as never, "i1", ["m1", "m2"]);
    expect(names.get("m1")).toBe("Fix login");
    expect(names.has("m2")).toBe(false); // no session found for it
  });

  const one = (over: Record<string, unknown>) =>
    fakeSupabase({
      tables: {
        team_chat_message_sessions: () => ({ data: [{ message_id: "m1", sid: "abcd1234", user_id: "u1" }] }),
        terminal_sessions: () => ({ data: [{ sid: "abcd1234", user_id: "u1", display_name: " ", auto_name: null, task_title: null, ...over }] }),
      },
    });

  it("leaves out a session with no name at all, and never shows part of its id (e90cd22f)", async () => {
    expect((await sessionTabNamesForMessages(one({}).client as never, "i1", ["m1"])).size).toBe(0);
  });

  it("uses the automatic name, asked for by name in the read", async () => {
    const f = one({ auto_name: "List sharing" });
    expect((await sessionTabNamesForMessages(f.client as never, "i1", ["m1"])).get("m1")).toBe("List sharing");
    const read = f.calls.find((c) => c.table === "terminal_sessions");
    expect(JSON.stringify(read)).toContain("auto_name");
  });

  it("names nothing when the session belongs to someone else", async () => {
    const names = await sessionTabNamesForMessages(db({ owner: "u2" }).client as never, "i1", ["m1"]);
    expect(names.size).toBe(0);
  });

  it("names nothing on a failed read, and asks nothing for no messages", async () => {
    expect((await sessionTabNamesForMessages(db({ linksError: true }).client as never, "i1", ["m1"])).size).toBe(0);
    const f = db();
    expect((await sessionTabNamesForMessages(f.client as never, "i1", [])).size).toBe(0);
    expect(f.calls.length).toBe(0);
  });
});
