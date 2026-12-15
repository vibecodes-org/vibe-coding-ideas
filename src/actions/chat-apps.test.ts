import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall, type FakeResult } from "@/test/fake-supabase";

const state = vi.hoisted(() => ({ client: null as unknown, enabled: true, username: "VibeBot" as string | null }));
vi.mock("@/lib/auth", () => ({ requireAuth: vi.fn(async () => ({ user: { id: "u1" } })) }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => state.client }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/chat-apps/telegram/config", () => ({ isTelegramEnabled: () => state.enabled }));
vi.mock("@/lib/chat-apps/telegram/register", () => ({ ensureTelegramRegistered: vi.fn(async () => state.username) }));
vi.mock("@/lib/team-chat/post", () => ({ isChatTeamMember: vi.fn(async () => true) }));

import { isChatTeamMember } from "@/lib/team-chat/post";
import {
  getTelegramStatus,
  startTelegramConnect,
  getTelegramConnectResult,
  disconnectTelegram,
  saveTelegramProjects,
  getTelegramTeamCount,
} from "./chat-apps";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const P3 = "33333333-3333-4333-8333-333333333333";

interface Opts {
  link?: Record<string, unknown> | null;
  linkError?: boolean;
  code?: Record<string, unknown> | null;
  failTable?: string;
  failOp?: string;
  mutes?: string[];
  setup?: boolean;
}
function setup(o: Opts = {}) {
  const fail = (c: FakeCall, table: string): FakeResult | null =>
    o.failTable === table && (!o.failOp || o.failOp === c.op) ? { data: null, error: { message: "db down" } } : null;
  const fake = fakeSupabase({
    tables: {
      chat_app_links: (c) =>
        fail(c, "chat_app_links") ?? (o.linkError && c.op === "select" ? { data: null, error: { message: "x" } } : { data: c.op === "select" ? (o.link ?? null) : null }),
      chat_app_state: () => ({ data: { bot_username: "VibeBot" } }),
      chat_app_setups: () => ({ data: o.setup ? { user_id: "u1" } : null }),
      chat_app_connect_codes: (c) => fail(c, "chat_app_connect_codes") ?? { data: c.op === "select" ? (o.code ?? null) : null },
      chat_app_mutes: (c) => fail(c, "chat_app_mutes") ?? { data: c.op === "select" ? (o.mutes ?? []).map((idea_id) => ({ idea_id, user_id: "u1" })) : null },
      chat_app_deliveries: (c) => fail(c, "chat_app_deliveries") ?? { data: null },
      chat_app_inbound: (c) => fail(c, "chat_app_inbound") ?? { data: null },
      ideas: (c) => fail(c, "ideas") ?? { data: c.columns === "author_id" ? { author_id: "u1" } : [{ id: P1, title: "Alpha" }, { id: P2, title: "Beta" }] },
      collaborators: (c) => ({ data: c.columns?.includes("ideas(") ? [{ idea_id: P3, ideas: { id: P3, title: "Gamma" } }] : [{ user_id: "u2" }] }),
    },
  });
  state.client = fake.client;
  return fake;
}

beforeEach(() => {
  state.enabled = true;
  state.username = "VibeBot";
});

describe("getTelegramStatus", () => {
  it("is off when Telegram is not switched on", async () => {
    setup();
    state.enabled = false;
    expect(await getTelegramStatus()).toEqual({ enabled: false });
  });
  it("not connected: no projects, bot name for the button", async () => {
    setup();
    expect(await getTelegramStatus()).toMatchObject({ enabled: true, connected: false, connectedBefore: false, botUsername: "VibeBot", projects: [] });
    setup({ setup: true });
    expect(await getTelegramStatus()).toMatchObject({ connected: false, connectedBefore: true });
  });
  it("connected: keeps the @name and the display name apart, lists projects with their switches", async () => {
    setup({ link: { username: null, display_name: "Ann Lee", connected_at: "2026-12-14T00:00:00Z", blocked_at: null }, mutes: [P2] });
    const s = await getTelegramStatus();
    expect(s).toMatchObject({ connected: true, username: null, displayName: "Ann Lee", blocked: false });
    if (!s.enabled) throw new Error("expected enabled");
    expect(s.projects.map((p) => [p.title, p.on])).toEqual([["Alpha", true], ["Beta", false], ["Gamma", true]]);
  });
  it("reports blocked", async () => {
    setup({ link: { username: "ann", display_name: "Ann", connected_at: "x", blocked_at: "y" } });
    expect(await getTelegramStatus()).toMatchObject({ blocked: true, username: "ann" });
  });
  it("a failed read throws (so the screen shows an error, not 'not connected')", async () => {
    setup({ linkError: true });
    await expect(getTelegramStatus()).rejects.toThrow("Could not load Telegram status");
  });
});

describe("startTelegramConnect", () => {
  it("makes a one-time link that carries the code, and stores only a hash", async () => {
    const fake = setup();
    const r = await startTelegramConnect();
    expect(r).toMatchObject({ ok: true, url: expect.stringMatching(/^https:\/\/t\.me\/VibeBot\?start=/) });
    const code = (r as { url: string }).url.split("start=")[1];
    const stored = fake.writesTo("chat_app_connect_codes", "upsert")[0].payload as { code_hash: string; user_id: string };
    expect(stored.user_id).toBe("u1");
    expect(JSON.stringify(stored)).not.toContain(code);
  });
  it("carries the board the person started from, null when there is none", async () => {
    const fake = setup();
    await startTelegramConnect();
    expect(fake.writesTo("chat_app_connect_codes", "upsert")[0].payload).toMatchObject({ idea_id: null });
  });
  it("connecting from a board with a valid project stores that project on the code", async () => {
    const fake = setup();
    const r = await startTelegramConnect(P1);
    expect(r.ok).toBe(true);
    expect(isChatTeamMember).toHaveBeenCalledWith(expect.anything(), P1, "u1");
    expect(fake.writesTo("chat_app_connect_codes", "upsert")[0].payload).toMatchObject({ idea_id: P1 });
  });
  it("refuses a project the person is not on, and writes no code", async () => {
    const fake = setup();
    vi.mocked(isChatTeamMember).mockResolvedValueOnce(false);
    expect(await startTelegramConnect(P1)).toMatchObject({ ok: false, error: expect.stringContaining("not on that project") });
    expect(fake.writesTo("chat_app_connect_codes", "upsert")).toHaveLength(0);
  });
  it("rejects a board id that is not a uuid", async () => {
    setup();
    expect((await startTelegramConnect("nope")).ok).toBe(false);
  });
  it("says so when Telegram can't be reached", async () => {
    setup();
    state.username = null;
    expect(await startTelegramConnect()).toMatchObject({ ok: false, error: expect.stringContaining("couldn't reach Telegram") });
  });
  it("says so when saving the code fails", async () => {
    setup({ failTable: "chat_app_connect_codes" });
    expect(await startTelegramConnect()).toMatchObject({ ok: false, error: expect.stringContaining("try again") });
  });
  it("is unavailable when switched off", async () => {
    setup();
    state.enabled = false;
    expect((await startTelegramConnect()).ok).toBe(false);
  });
});

describe("getTelegramConnectResult", () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  it("connected once a link exists", async () => {
    setup({ link: { user_id: "u1" } });
    expect(await getTelegramConnectResult()).toEqual({ status: "connected" });
  });
  it("waiting while the code is fresh and unused", async () => {
    setup({ code: { expires_at: future, used_at: null, result: null } });
    expect(await getTelegramConnectResult()).toEqual({ status: "waiting" });
  });
  it.each(["already_linked", "other_connected"])("passes %s through", async (result) => {
    setup({ code: { expires_at: future, used_at: "x", result } });
    expect(await getTelegramConnectResult()).toEqual({ status: result });
  });
  it("expired when old, used or missing", async () => {
    setup({ code: { expires_at: new Date(Date.now() - 1000).toISOString(), used_at: null, result: null } });
    expect(await getTelegramConnectResult()).toEqual({ status: "expired" });
    setup({ code: null });
    expect(await getTelegramConnectResult()).toEqual({ status: "expired" });
  });
});

describe("disconnectTelegram", () => {
  it("removes everything held for this person, not someone else", async () => {
    const fake = setup();
    expect(await disconnectTelegram()).toEqual({ ok: true });
    const tables = fake.calls.filter((c) => c.op === "delete").map((c) => c.table);
    for (const t of ["chat_app_deliveries", "chat_app_inbound", "chat_app_connect_codes", "chat_app_links"]) expect(tables).toContain(t);
    // The project switches are kept, so they are the same if the person connects again.
    expect(tables).not.toContain("chat_app_mutes");
    for (const c of fake.calls.filter((x) => x.op === "delete")) expect(c.filters).toContainEqual(["eq", ["user_id", "u1"]]);
  });
  it.each(["chat_app_deliveries", "chat_app_inbound", "chat_app_connect_codes", "chat_app_links"])("shows an error when the delete from %s fails", async (t) => {
    setup({ failTable: t, failOp: "delete" });
    expect(await disconnectTelegram()).toMatchObject({ ok: false, error: expect.stringContaining("try again") });
  });
});

describe("saveTelegramProjects", () => {
  it("adds the new off switches first, then removes only the ones turned on", async () => {
    const fake = setup();
    expect(await saveTelegramProjects([{ ideaId: P1, on: false }, { ideaId: P2, on: true }, { ideaId: "44444444-4444-4444-8444-444444444444", on: false }])).toEqual({ ok: true });
    const order = fake.calls.filter((c) => c.table === "chat_app_mutes" && (c.op === "upsert" || c.op === "delete")).map((c) => c.op);
    expect(order).toEqual(["upsert", "delete"]);
    const up = fake.writesTo("chat_app_mutes", "upsert")[0];
    expect(up.payload).toEqual([{ user_id: "u1", app: "telegram", idea_id: P1 }]);
    expect(up.options).toMatchObject({ ignoreDuplicates: true });
    const del = fake.writesTo("chat_app_mutes", "delete")[0];
    expect(del.filters).toContainEqual(["eq", ["user_id", "u1"]]);
    expect(del.filters).toContainEqual(["in", ["idea_id", [P2]]]);
  });
  it("with no changes, writes nothing (a project made while the box was open stays off)", async () => {
    const fake = setup();
    expect(await saveTelegramProjects([])).toEqual({ ok: true });
    expect(fake.writesTo("chat_app_mutes", "upsert")).toHaveLength(0);
    expect(fake.writesTo("chat_app_mutes", "delete")).toHaveLength(0);
  });
  it("rejects bad input", async () => {
    setup();
    expect((await saveTelegramProjects([{ ideaId: "nope", on: true }])).ok).toBe(false);
  });
  it("if adding fails nothing is deleted, and an error is returned", async () => {
    const fake = setup({ failTable: "chat_app_mutes", failOp: "upsert" });
    expect(await saveTelegramProjects([{ ideaId: P1, on: false }, { ideaId: P2, on: true }])).toMatchObject({ ok: false, error: expect.stringContaining("try again") });
    expect(fake.writesTo("chat_app_mutes", "delete")).toHaveLength(0);
  });
  it("an error when removing fails", async () => {
    setup({ failTable: "chat_app_mutes", failOp: "delete" });
    expect(await saveTelegramProjects([{ ideaId: P1, on: true }])).toMatchObject({ ok: false });
  });
});

describe("getTelegramTeamCount", () => {
  it("counts team members who are connected, not blocked, and not switched off", async () => {
    const fake = fakeSupabase({
      tables: {
        ideas: () => ({ data: { author_id: "u1" } }),
        collaborators: () => ({ data: [{ user_id: "u2" }, { user_id: "u3" }] }),
        chat_app_links: () => ({ data: [{ user_id: "u1" }, { user_id: "u2" }] }),
        chat_app_mutes: () => ({ data: [{ user_id: "u2" }] }),
      },
    });
    state.client = fake.client;
    expect(await getTelegramTeamCount(P1)).toBe(1);
  });
  it("is 0 when switched off, and rejects a bad id", async () => {
    setup();
    state.enabled = false;
    expect(await getTelegramTeamCount(P1)).toBe(0);
    await expect(getTelegramTeamCount("x")).rejects.toThrow();
  });
});
