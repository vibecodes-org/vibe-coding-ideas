import { describe, it, expect, vi } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import type { ChatAppDelivery } from "@/types";
import { processDeliveries, backoffSeconds } from "./deliver";
import type { TelegramOutcome } from "./telegram/api";

const delivery = (over: Partial<ChatAppDelivery> = {}): ChatAppDelivery => ({
  id: "d1", app: "telegram", user_id: "u1", idea_id: "i1", message_id: "m1", kind: "post", state: "sending",
  due_at: "", lease_until: null, attempts: 1, external_chat_id: null, external_message_id: null, external_message_ids: null, reason: null,
  created_at: "", sent_at: null, ...over,
});

function setup(opts: { d?: ChatAppDelivery; read?: string | null; muted?: boolean; deleted?: boolean; onTeam?: boolean; blockedLink?: boolean; origSent?: object | null; failRead?: string; postedVia?: string; sessionTool?: string; msgAt?: string; sid?: string | null; handovers?: { message_id: string }[]; asked?: boolean; failHandover?: boolean; pictures?: unknown; body?: string; authorId?: string }) {
  let claimed = false;
  const fake = fakeSupabase({
    rpc: () => {
      if (claimed) return { data: [] };
      claimed = true;
      return { data: [opts.d ?? delivery()] };
    },
    tables: {
      team_chat_message_sessions: () => ({ data: opts.sid ? { sid: opts.sid } : null }),
      team_chat_handovers: () => (opts.failHandover ? { data: null, error: { message: "db down" } } : { data: opts.handovers ?? [] }),
      team_chat_messages: (c: FakeCall) => c.columns === "id" ? { data: opts.asked ? [{ id: "t1" }] : [] } : ({ data: { id: "m1", idea_id: "i1", author_id: opts.authorId ?? "a1", body: opts.body ?? "hello", pictures: opts.pictures ?? [], posted_via: opts.postedVia ?? "board", session_tool: opts.sessionTool ?? null, deleted_at: opts.deleted ? "x" : null, created_at: opts.msgAt ?? "2026-12-14T10:00:00Z" } }),
      chat_app_links: (c: FakeCall) => ({ data: c.op === "select" ? { external_id: "555", blocked_at: opts.blockedLink ? "x" : null } : null }),
      chat_app_mutes: () => ({ data: opts.muted ? { idea_id: "i1" } : null }),
      team_chat_reads: () => ({ data: opts.read ? { last_read_at: opts.read } : null }),
      ideas: (c: FakeCall) => (opts.failRead === "ideas" ? { data: null, error: { message: "db down" } } : { data: c.columns === "title" ? { title: "Proj" } : opts.onTeam === false ? null : { id: "i1" } }),
      collaborators: () => ({ data: null }),
      users: () => ({ data: { full_name: "Ann", is_bot: false } }),
      chat_app_state: () => ({ data: null }),
      chat_app_deliveries: (c: FakeCall) => (c.op === "select" ? (opts.failRead === "orig" ? { data: null, error: { message: "db down" } } :  { data: opts.origSent ?? null }) : { data: null }),
    },
  });
  return fake;
}
const last = (f: ReturnType<typeof setup>) => f.writesTo("chat_app_deliveries", "update").at(-1)?.payload as Record<string, unknown>;
const run = (f: ReturnType<typeof setup>, out: TelegramOutcome) => {
  const call = vi.fn(async () => out);
  return processDeliveries(f.client, call as never, 0).then(() => call);
};

describe("processDeliveries", () => {
  it("sends and records the copy's ids so replies can be matched", async () => {
    const f = setup({});
    const call = await run(f, { kind: "ok", result: { message_id: 77 } });
    expect(call).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ chat_id: "555", parse_mode: "HTML" }));
    expect(last(f)).toMatchObject({ state: "sent", external_chat_id: "555", external_message_id: "77" });
  });
  it("names a proven AI session post, and leaves an unnamed one as it was", async () => {
    const named = await run(setup({ postedVia: "ai_session", sessionTool: "claude" }), { kind: "ok", result: { message_id: 1 } });
    expect(named).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ text: expect.stringContaining("<b>Claude · Ann's session</b> (AI)") }));
    const plain = await run(setup({ postedVia: "ai_session" }), { kind: "ok", result: { message_id: 2 } });
    expect(plain).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ text: expect.stringContaining("<b>Ann</b> (AI session)") }));
  });
  it.each([
    ["already read", { read: "2026-12-14T10:00:01Z" }],
    ["switched off", { muted: true }],
    ["deleted", { deleted: true }],
    ["left the team", { onTeam: false }],
    ["blocked link", { blockedLink: true }],
  ])("skips without calling Telegram when %s", async (_n, o) => {
    const f = setup(o);
    const call = await run(f, { kind: "ok", result: {} });
    expect(call).not.toHaveBeenCalled();
    expect(last(f)).toMatchObject({ state: "skipped" });
  });
  it("keeps the microseconds: a read time a hair before the message does not count as read", async () => {
    // Both fall in the same millisecond, so a JS Date comparison would call them equal.
    const f = setup({ read: "2026-12-14T10:00:00.000100Z", msgAt: "2026-12-14T10:00:00.000900Z" });
    const call = await run(f, { kind: "ok", result: { message_id: 3 } });
    expect(call).toHaveBeenCalled();
    const g = setup({ read: "2026-12-14T10:00:00.000900+00:00", msgAt: "2026-12-14T10:00:00.000900Z" });
    const call2 = await run(g, { kind: "ok", result: {} });
    expect(call2).not.toHaveBeenCalled();
    expect(last(g)).toMatchObject({ state: "skipped", reason: "already read" });
  });
  describe("an answer to the person's own Telegram message", () => {
    const answer = { read: "2026-12-14T10:00:01Z", postedVia: "ai_session", sessionTool: "claude", sid: "s1", handovers: [{ message_id: "t1" }], asked: true };
    it("is sent even when the site already showed it", async () => {
      const f = setup(answer);
      const call = await run(f, { kind: "ok", result: { message_id: 9 } });
      expect(call).toHaveBeenCalledWith("sendMessage", expect.anything());
      expect(last(f)).toMatchObject({ state: "sent" });
      const h = f.calls.find((c) => c.table === "team_chat_handovers");
      expect(h?.filters).toEqual(expect.arrayContaining([["eq", ["target_sid", "s1"]], ["eq", ["owner_id", "u1"]], ["eq", ["state", "passed"]]]));
      const t = f.calls.find((c) => c.table === "team_chat_messages" && c.columns === "id");
      expect(t?.filters).toEqual(expect.arrayContaining([["eq", ["author_id", "u1"]], ["eq", ["posted_via", "telegram"]]]));
    });
    it.each([
      ["no session behind the post", { sid: null }],
      ["no message passed to that session lately", { handovers: [] }],
      ["the passed message was not theirs from Telegram", { asked: false }],
      ["the post is not from an AI session", { postedVia: "board" }],
    ])("is still skipped as read when %s", async (_n, o) => {
      const f = setup({ ...answer, ...o });
      const call = await run(f, { kind: "ok", result: {} });
      expect(call).not.toHaveBeenCalled();
      expect(last(f)).toMatchObject({ state: "skipped", reason: "already read" });
    });
    // Card b4074bb1: the session that answered was not named (or the hand-over never reached "passed"),
    // so the session-linked check above found nothing and the answer was skipped as read.
    describe("when the answering session cannot be tied to the hand-over", () => {
      const own = { read: "2026-12-14T10:00:01Z", postedVia: "ai_session", authorId: "u1", sid: null, handovers: [{ message_id: "t1" }], asked: true };
      it("is still sent: the person asked from Telegram in this project a moment ago", async () => {
        const f = setup(own);
        const call = await run(f, { kind: "ok", result: { message_id: 9 } });
        expect(call).toHaveBeenCalledWith("sendMessage", expect.anything());
        expect(last(f)).toMatchObject({ state: "sent" });
        const h = f.calls.find((c) => c.table === "team_chat_handovers" && c.filters.some(([n, a]) => n === "eq" && (a as string[])[0] === "idea_id"));
        expect(h?.filters).toEqual(expect.arrayContaining([["eq", ["owner_id", "u1"]], ["eq", ["idea_id", "i1"]]]));
      });
      it("only looks at hand-overs that were not cancelled or refused, in the 30 minutes before the reply", async () => {
        const f = setup({ ...own, msgAt: "2026-12-14T10:40:00Z", read: "2026-12-14T10:40:01Z" });
        await run(f, { kind: "ok", result: { message_id: 9 } });
        const h = f.calls.find((c) => c.table === "team_chat_handovers" && c.filters.some(([n, a]) => n === "eq" && (a as string[])[0] === "idea_id"));
        expect(h?.filters).toEqual(expect.arrayContaining([
          ["not", ["state", "in", "(cancelled,refused)"]],
          ["gte", ["created_at", "2026-12-14T10:10:00.000Z"]],
          ["lte", ["created_at", "2026-12-14T10:40:00Z"]],
        ]));
      });
      it("a reply more than 30 minutes after the Telegram message is still skipped as read", async () => {
        // The fake does not apply filters: the database finds no hand-over inside the window, as it would here.
        const f = setup({ ...own, msgAt: "2026-12-14T11:00:00Z", read: "2026-12-14T11:00:01Z", handovers: [] });
        const call = await run(f, { kind: "ok", result: {} });
        expect(call).not.toHaveBeenCalled();
        expect(last(f)).toMatchObject({ state: "skipped", reason: "already read" });
        // And the question asked is "in the 30 minutes before the reply", not any longer.
        const h = f.calls.find((c) => c.table === "team_chat_handovers" && c.filters.some(([n, a]) => n === "eq" && (a as string[])[0] === "idea_id"));
        expect(h?.filters).toEqual(expect.arrayContaining([["gte", ["created_at", "2026-12-14T10:30:00.000Z"]]]));
      });
      it.each([
        ["nothing was handed over lately", { handovers: [] }],
        ["the handed-over message was not theirs from Telegram", { asked: false }],
        ["the AI session is someone else's", { authorId: "a1" }],
      ])("is still skipped as read when %s", async (_n, o) => {
        const f = setup({ ...own, ...o });
        const call = await run(f, { kind: "ok", result: {} });
        expect(call).not.toHaveBeenCalled();
        expect(last(f)).toMatchObject({ state: "skipped", reason: "already read" });
      });
    });
    it("a failed read means try again soon, not skip", async () => {
      const f = setup({ ...answer, failHandover: true });
      const call = await run(f, { kind: "ok", result: {} });
      expect(call).not.toHaveBeenCalled();
      expect(last(f)).toMatchObject({ state: "pending" });
    });
  });
  it("waits on a rate limit, retries a server fault, never resends an unknown result", async () => {
    let f = setup({});
    await run(f, { kind: "rate_limited", retryAfterSec: 9 });
    expect(last(f)).toMatchObject({ state: "pending" });
    f = setup({});
    await run(f, { kind: "retry" });
    expect(last(f)).toMatchObject({ state: "pending", reason: "retrying" });
    f = setup({});
    await run(f, { kind: "unknown" });
    expect(last(f)).toMatchObject({ state: "unknown" });
  });
  it("a 'slow down' from Telegram pauses sending for everyone", async () => {
    const f = setup({});
    await run(f, { kind: "rate_limited", retryAfterSec: 9 });
    const w = f.writesTo("chat_app_state", "upsert");
    expect(w).toHaveLength(1);
    expect(w[0].payload).toMatchObject({ app: "telegram", paused_until: expect.any(String) });
    expect(new Date((w[0].payload as { paused_until: string }).paused_until).getTime()).toBeGreaterThan(Date.now() + 5000);
  });
  it("a failed read means try again soon, never 'left the team'", async () => {
    const f = setup({ failRead: "ideas" });
    const call = await run(f, { kind: "ok", result: {} });
    expect(call).not.toHaveBeenCalled();
    expect(last(f)).toMatchObject({ state: "pending" });
    const g = setup({ d: delivery({ kind: "remove" }), failRead: "orig" });
    await run(g, { kind: "ok", result: true });
    expect(last(g)).toMatchObject({ state: "pending" });
  });
  it("removing a copy is retried after a timeout", async () => {
    const f = setup({ d: delivery({ kind: "remove" }), origSent: { external_chat_id: "555", external_message_id: "77", sent_at: new Date().toISOString() } });
    await run(f, { kind: "unknown" });
    expect(last(f)).toMatchObject({ state: "pending" });
  });
  it("marks the link blocked on a 403 and drops the person's other waiting sends", async () => {
    const f = setup({});
    await run(f, { kind: "blocked" });
    expect(f.writesTo("chat_app_links", "update")[0].payload).toMatchObject({ blocked_at: expect.any(String) });
    expect(f.writesTo("chat_app_deliveries", "update").some((c) => (c.payload as { state?: string }).state === "skipped")).toBe(true);
    expect(last(f)).toMatchObject({ state: "failed" });
  });
  it("fails other 4xx and survives a crash by marking the result unknown", async () => {
    let f = setup({});
    await run(f, { kind: "failed", code: 400, description: "x" });
    expect(last(f)).toMatchObject({ state: "failed" });
    f = setup({});
    await processDeliveries(f.client, (async () => { throw new Error("boom"); }) as never, 0);
    expect(last(f)).toMatchObject({ state: "unknown" });
  });
  it("deletes a young copy and edits an old one to 'Message deleted'", async () => {
    const young = setup({ d: delivery({ kind: "remove" }), origSent: { external_chat_id: "555", external_message_id: "77", sent_at: new Date().toISOString() } });
    expect(await run(young, { kind: "ok", result: true })).toHaveBeenCalledWith("deleteMessage", { chat_id: "555", message_id: 77 });
    const old = setup({ d: delivery({ kind: "remove" }), origSent: { external_chat_id: "555", external_message_id: "77", sent_at: new Date(Date.now() - 49 * 3600e3).toISOString() } });
    expect(await run(old, { kind: "ok", result: true })).toHaveBeenCalledWith("editMessageText", expect.objectContaining({ text: "Message deleted" }));
  });
  describe("a message with pictures", () => {
    const MB = 1024 * 1024;
    const P = (name: string, size = MB) => ({ path: `i1/a1/${name}`, name, mime: "image/png", size });
    const withStorage = (f: ReturnType<typeof setup>, opts: { missing?: boolean } = {}) => {
      const createSignedUrls = vi.fn(async (paths: string[]) => ({
        data: opts.missing ? [] : paths.map((path) => ({ path, signedUrl: `https://files/${path}` })),
        error: null,
      }));
      const client = Object.assign(Object.create(f.client), { storage: { from: () => ({ createSignedUrls }) } });
      return { client, createSignedUrls };
    };
    const runPics = async (f: ReturnType<typeof setup>, outs: TelegramOutcome[], opts: { missing?: boolean } = {}) => {
      const { client } = withStorage(f, opts);
      let i = 0;
      const call = vi.fn(async (..._a: unknown[]) => outs[Math.min(i++, outs.length - 1)]);
      await processDeliveries(client, call as never, 0);
      return call;
    };
    it("sends one small picture as a photo and records its id", async () => {
      const f = setup({ pictures: [P("a.png")] });
      const call = await runPics(f, [{ kind: "ok", result: { message_id: 80 } }]);
      expect(call).toHaveBeenCalledWith("sendPhoto", expect.objectContaining({ chat_id: "555", photo: "https://files/i1/a1/a.png", parse_mode: "HTML" }), undefined, undefined);
      expect(last(f)).toMatchObject({ state: "sent", external_chat_id: "555", external_message_id: "80", external_message_ids: ["80"] });
    });
    it("sends an album and saves every message id, the first in the old column", async () => {
      const f = setup({ pictures: [P("a.png"), P("b.png")], body: "" });
      const call = await runPics(f, [{ kind: "ok", result: [{ message_id: 90 }, { message_id: 91 }] }]);
      expect(call).toHaveBeenCalledWith("sendMediaGroup", expect.anything(), undefined, undefined);
      expect(last(f)).toMatchObject({ state: "sent", external_message_id: "90", external_message_ids: ["90", "91"] });
    });
    it("sends long words first, then the pictures, and saves both ids", async () => {
      const f = setup({ pictures: [P("a.png")], body: "word ".repeat(300) });
      const call = await runPics(f, [{ kind: "ok", result: { message_id: 10 } }, { kind: "ok", result: { message_id: 11 } }]);
      expect(call.mock.calls.map((c) => c[0])).toEqual(["sendMessage", "sendPhoto"]);
      expect(last(f)).toMatchObject({ state: "sent", external_message_ids: ["10", "11"] });
    });
    it("never resends what already went out: a later failure keeps the ids and stops", async () => {
      const f = setup({ pictures: [P("a.png")], body: "word ".repeat(300) });
      await runPics(f, [{ kind: "ok", result: { message_id: 10 } }, { kind: "retry" }]);
      expect(last(f)).toMatchObject({ state: "failed", reason: "partly sent", external_message_ids: ["10"] });
    });
    it("an early failure follows the usual retry rule", async () => {
      const f = setup({ pictures: [P("a.png")] });
      await runPics(f, [{ kind: "retry" }]);
      expect(last(f)).toMatchObject({ state: "pending", reason: "retrying" });
    });
    it("fails (and says why) when a picture file is gone", async () => {
      const f = setup({ pictures: [P("a.png")] });
      const call = await runPics(f, [{ kind: "ok", result: {} }], { missing: true });
      expect(call).not.toHaveBeenCalled();
      expect(last(f)).toMatchObject({ state: "failed", reason: "picture file missing" });
    });
    it("removes every Telegram message of an album, or edits the first after 48 hours", async () => {
      const young = setup({ d: delivery({ kind: "remove" }), origSent: { external_chat_id: "555", external_message_id: "90", external_message_ids: ["90", "91"], sent_at: new Date().toISOString() } });
      expect(await run(young, { kind: "ok", result: true })).toHaveBeenCalledWith("deleteMessages", { chat_id: "555", message_ids: [90, 91] });
      const old = setup({ d: delivery({ kind: "remove" }), origSent: { external_chat_id: "555", external_message_id: "90", external_message_ids: ["90", "91"], sent_at: new Date(Date.now() - 49 * 3600e3).toISOString() } });
      const call = vi.fn<(...a: unknown[]) => Promise<unknown>>()
        .mockResolvedValueOnce({ kind: "failed", code: 400, description: "Bad Request: there is no text in the message to edit" })
        .mockResolvedValueOnce({ kind: "ok", result: true });
      await processDeliveries(old.client, call as never, 0);
      expect(call).toHaveBeenNthCalledWith(2, "editMessageCaption", { chat_id: "555", message_id: 90, caption: "Message deleted" });
      expect(last(old)).toMatchObject({ state: "sent" });
    });
  });
  it("backs off 5s, 30s, 2m, 10m, then hourly", () => {
    expect([1, 2, 3, 4, 5, 9].map(backoffSeconds)).toEqual([5, 30, 120, 600, 3600, 3600]);
  });
});
