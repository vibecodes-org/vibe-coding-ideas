import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/terminal/chat-nudge", () => ({ nudgeSessionForChat: vi.fn(async () => 1) }));
import {
  readySessions,
  choiceLabels,
  planHandover,
  handoverStatusText,
  mayPassOn,
  routeChatToSessions,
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
    ["not ready", { chat_state: "not_ready" }],
    ["never checked in", { chat_ready_at: null }],
    ["stale check-in", { chat_ready_at: new Date(NOW - READY_FRESH_MS - 1000).toISOString() }],
    ["old app", { chat_app_version: "0.4.15" }],
    ["no app version", { chat_app_version: null }],
    ["unknown tool", { agent: "other" }],
  ] as [string, Partial<SessionRow>][])("does not offer a %s session", (_n, o) => {
    expect(readySessions([row(o)], NOW)).toEqual([]);
  });
});

describe("choiceLabels", () => {
  it("uses Mac names when the Macs differ", () => {
    const l = choiceLabels([rs({ sid: "a", machine: "Studio" }), rs({ sid: "b", machine: "Laptop" })]);
    expect(l.map((x) => x.label)).toEqual(["Claude on Studio", "Claude on Laptop"]);
  });
  it("uses tab names when the Macs match", () => {
    const l = choiceLabels([rs({ sid: "a", tab: "docs" }), rs({ sid: "b", tab: "api" })]);
    expect(l.map((x) => x.label)).toEqual(["Claude on docs", "Claude on api"]);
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

describe("handoverStatusText", () => {
  it("says what happened in plain words", () => {
    expect(handoverStatusText({ state: "passed", tool: "claude", label: "Claude on Studio", passedAt: "2026-12-16T14:06:00Z" })).toBe("Passed to Claude on Studio at 14:06");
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
