import { describe, it, expect, afterEach, vi } from "vitest";
import { getTelegramBotToken, isTelegramEnabled, telegramWebhookSecret, verifyTelegramSecret, verifyBearer } from "./config";

afterEach(() => vi.unstubAllEnvs());

describe("telegram config", () => {
  it("treats a missing or blank key as off (a blank value must not count as set)", () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect(isTelegramEnabled()).toBe(false);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "   \n");
    expect(getTelegramBotToken()).toBe("");
    expect(isTelegramEnabled()).toBe(false);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", " 123:fake \n");
    expect(getTelegramBotToken()).toBe("123:fake");
    expect(isTelegramEnabled()).toBe(true);
  });

  it("accepts only the matching secret header, and nothing when off", () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:fake");
    const secret = telegramWebhookSecret();
    expect(verifyTelegramSecret(secret)).toBe(true);
    expect(verifyTelegramSecret(secret + "x")).toBe(false);
    expect(verifyTelegramSecret("")).toBe(false);
    expect(verifyTelegramSecret(null)).toBe(false);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect(verifyTelegramSecret(secret)).toBe(false);
  });

  it("the secret is not the key and changes with it", () => {
    expect(telegramWebhookSecret("123:fake")).not.toContain("123:fake");
    expect(telegramWebhookSecret("123:fake")).not.toBe(telegramWebhookSecret("124:fake"));
  });

  it("checks the bearer secret in full and refuses a blank expected secret", () => {
    expect(verifyBearer("Bearer abc", "abc")).toBe(true);
    expect(verifyBearer("Bearer abd", "abc")).toBe(false);
    expect(verifyBearer("abc", "abc")).toBe(false);
    expect(verifyBearer(null, "abc")).toBe(false);
    expect(verifyBearer("Bearer ", "")).toBe(false);
    expect(verifyBearer("Bearer ", undefined)).toBe(false);
  });
});
