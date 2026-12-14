import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The Telegram bot key. Read with .trim() because a blank value stored by the host must
 * count as "not set". Blank means every Telegram feature is off and both addresses refuse.
 */
export function getTelegramBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
}

export function isTelegramEnabled(): boolean {
  return getTelegramBotToken() !== "";
}

const WEBHOOK_LABEL = "vibecodes-telegram-webhook-v1";

/** The secret Telegram sends back on every call. Derived from the bot key, so nothing extra to store. */
export function telegramWebhookSecret(token = getTelegramBotToken()): string {
  return createHmac("sha256", token).update(WEBHOOK_LABEL).digest("hex");
}

/** Constant-time compare of the header Telegram sends against the expected secret. */
export function verifyTelegramSecret(header: string | null, token = getTelegramBotToken()): boolean {
  if (!token || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(telegramWebhookSecret(token));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Constant-time check of the "Bearer <secret>" header the database sends to the deliver address. */
export function verifyBearer(header: string | null, expected: string | undefined): boolean {
  const secret = (expected ?? "").trim();
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://vibecodes.co.uk").trim().replace(/\/$/, "") || "https://vibecodes.co.uk";
}
