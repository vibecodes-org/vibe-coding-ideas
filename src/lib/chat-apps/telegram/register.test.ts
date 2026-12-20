import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTelegramRegistered } from "./register";

function fakeDb(state: unknown = null) {
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const db = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state, error: null }) }) }),
      upsert,
    }),
  };
  return { db: db as never, upsert };
}

describe("ensureTelegramRegistered", () => {
  beforeEach(() => vi.stubEnv("TELEGRAM_BOT_TOKEN", "fake-key-for-tests"));
  afterEach(() => vi.unstubAllEnvs());

  it("does nothing and answers null with a blank key", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "  ");
    const call = vi.fn();
    expect(await ensureTelegramRegistered(fakeDb().db, call as never)).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it("sets the webhook once and remembers it", async () => {
    const { db, upsert } = fakeDb();
    const call = vi.fn(async (m: string) => (m === "getMe" ? { kind: "ok", result: { username: "TestBot" } } : { kind: "ok", result: true }));
    expect(await ensureTelegramRegistered(db, call as never)).toBe("TestBot");
    expect(call).toHaveBeenCalledWith("setWebhook", expect.objectContaining({ url: expect.stringContaining("/api/telegram/webhook") }));
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("answers null, saves nothing and tries again next time when setWebhook fails", async () => {
    const { db, upsert } = fakeDb();
    const call = vi.fn(async (m: string) => (m === "getMe" ? { kind: "ok", result: { username: "TestBot" } } : { kind: "retry" }));
    expect(await ensureTelegramRegistered(db, call as never)).toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("the bot's / menu", () => {
  beforeEach(() => vi.stubEnv("TELEGRAM_BOT_TOKEN", "fake-key-for-tests"));
  afterEach(() => vi.unstubAllEnvs());

  it("registers /team and /stop, and a bot registered with the old menu registers again by itself", async () => {
    const { keyFingerprint, COMMANDS } = await import("./register");
    expect(COMMANDS.map((c) => c.command)).toEqual(["team", "stop"]);
    const oldFingerprint = (await import("node:crypto")).createHash("sha256").update("fake-key-for-tests|message,edited_message,callback_query,my_chat_member").digest("hex").slice(0, 16);
    expect(keyFingerprint()).not.toBe(oldFingerprint);
    const { db, upsert } = fakeDb({ key_fingerprint: oldFingerprint, webhook_set_at: "2026-12-01T00:00:00Z", bot_username: "TestBot" });
    const call = vi.fn(async (m: string) => (m === "getMe" ? { kind: "ok", result: { username: "TestBot" } } : { kind: "ok", result: true }));
    await ensureTelegramRegistered(db, call as never);
    expect(call).toHaveBeenCalledWith("setMyCommands", { commands: COMMANDS });
    expect(upsert).toHaveBeenCalledTimes(1);
  });
  it("does nothing when the stored fingerprint is current", async () => {
    const { keyFingerprint } = await import("./register");
    const { db } = fakeDb({ key_fingerprint: keyFingerprint(), webhook_set_at: "x", bot_username: "TestBot" });
    const call = vi.fn();
    expect(await ensureTelegramRegistered(db, call as never)).toBe("TestBot");
    expect(call).not.toHaveBeenCalled();
  });
});
