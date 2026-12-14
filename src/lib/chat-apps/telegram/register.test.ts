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
