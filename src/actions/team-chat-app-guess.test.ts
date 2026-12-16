import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";

const service = vi.hoisted(() => ({ client: {} as unknown }));
vi.mock("@/lib/auth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => service.client }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { requireAuth } from "@/lib/auth";
import { getMyChatAppGuess } from "./team-chat";

const ME = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

type Row = { user_id: string; chat_app_version: string | null; created_at: string; status?: string };

/**
 * Answers like the table would: applies the user and "has a version" filters the call asked for,
 * then newest first, one row. (The shared fake records filters without applying them.)
 */
function setup(rows: Row[], fail = false) {
  const fake = fakeSupabase({
    tables: {
      terminal_sessions: (c: FakeCall) => {
        if (fail) return { error: { message: "boom" } };
        const user = (c.filters.find(([f, v]) => f === "eq" && Array.isArray(v) && v[0] === "user_id")?.[1] as unknown[] | undefined)?.[1];
        const needsVersion = c.filters.some(([f, v]) => f === "not" && Array.isArray(v) && v[0] === "chat_app_version");
        const found = rows
          .filter((r) => (user === undefined || r.user_id === user) && (!needsVersion || r.chat_app_version !== null))
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        return { data: found ? { chat_app_version: found.chat_app_version } : null };
      },
    },
  });
  service.client = fake.client;
  vi.mocked(requireAuth).mockResolvedValue({ user: { id: ME }, supabase: fake.client } as never);
  return fake;
}

beforeEach(() => vi.clearAllMocks());

describe("getMyChatAppGuess (the app version when no session is open)", () => {
  it("is yes when the newest session that recorded a version is recent enough, even though it has ended", async () => {
    setup([{ user_id: ME, chat_app_version: "0.4.16", created_at: "2026-12-10T00:00:00Z", status: "ended" }]);
    expect(await getMyChatAppGuess()).toEqual({ ok: true, recentEnough: true });
  });

  it("is no when the newest version is too old, even if an older session had a newer app", async () => {
    setup([
      { user_id: ME, chat_app_version: "0.4.15", created_at: "2026-12-12T00:00:00Z" },
      { user_id: ME, chat_app_version: "0.4.16", created_at: "2026-12-01T00:00:00Z" },
    ]);
    expect(await getMyChatAppGuess()).toEqual({ ok: true, recentEnough: false });
  });

  it("skips newer sessions that never recorded a version", async () => {
    setup([
      { user_id: ME, chat_app_version: null, created_at: "2026-12-14T00:00:00Z" },
      { user_id: ME, chat_app_version: "0.4.16", created_at: "2026-12-01T00:00:00Z" },
    ]);
    expect(await getMyChatAppGuess()).toEqual({ ok: true, recentEnough: true });
  });

  it("is no when no session ever recorded a version", async () => {
    setup([{ user_id: ME, chat_app_version: null, created_at: "2026-12-14T00:00:00Z" }]);
    expect(await getMyChatAppGuess()).toEqual({ ok: true, recentEnough: false });
  });

  it("ignores another person's newer session", async () => {
    setup([
      { user_id: OTHER, chat_app_version: "0.4.16", created_at: "2026-12-15T00:00:00Z" },
      { user_id: ME, chat_app_version: "0.4.15", created_at: "2026-12-01T00:00:00Z" },
    ]);
    expect(await getMyChatAppGuess()).toEqual({ ok: true, recentEnough: false });
  });

  it("answers an error (not yes, not no) when the read fails", async () => {
    setup([], true);
    const r = await getMyChatAppGuess();
    expect(r.ok).toBe(false);
  });

  it("asks for one column, one row, newest first, and never a session id", async () => {
    const fake = setup([{ user_id: ME, chat_app_version: "0.4.16", created_at: "2026-12-10T00:00:00Z" }]);
    const r = await getMyChatAppGuess();
    expect(Object.keys(r).sort()).toEqual(["ok", "recentEnough"]);
    const call = fake.calls[0];
    expect(call.columns).toBe("chat_app_version");
    expect(call.filters).toContainEqual(["limit", 1]);
    expect(call.filters).toContainEqual(["order", ["created_at", { ascending: false }]]);
  });
});
