/*
 * Scrubbing for what Sentry sends, shared by the server and edge Sentry files.
 *
 * The Telegram bot key is part of the web address we call (https://api.telegram.org/bot<key>/...).
 * Sentry records the address of outgoing calls (as breadcrumbs and as trace data) and attaches them
 * to errors and traces it sends, so the key must never get that far. Two guards:
 *   1. Calls to Telegram are not recorded at all.
 *   2. Everything that is sent anyway (error text, breadcrumbs, spans, request headers) has any
 *      "/bot<id>:<key>" piece, and the key itself if it is set, replaced before it leaves.
 * Nothing else about Sentry is weakened.
 */

export const TELEGRAM_API = "https://api.telegram.org/";
const REDACTED = "[redacted]";
// Telegram keys look like 123456789:AAH... (digits, a colon, then letters, digits, _ and -).
const BOT_ADDRESS = /\/bot\d+:[A-Za-z0-9_-]+/gi;
const BARE_KEY = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
const SECRET_HEADER = "x-telegram-bot-api-secret-token";

export function scrubString(s: string): string {
  let out = s.replace(BOT_ADDRESS, `/bot${REDACTED}`).replace(BARE_KEY, REDACTED);
  const key = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  if (key.length >= 8 && out.includes(key)) out = out.split(key).join(REDACTED);
  return out;
}

/** Walks anything Sentry is about to send and scrubs every string in it, in place. */
export function scrubDeep<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value === "string") return scrubString(value) as unknown as T;
  if (!value || typeof value !== "object") return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = scrubDeep(value[i], seen);
    return value;
  }
  const rec = value as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    // Some objects Sentry hands over have read-only fields; leave those alone rather than throw.
    const d = Object.getOwnPropertyDescriptor(rec, k);
    if (!d || !("value" in d) || !d.writable) continue;
    rec[k] = k.toLowerCase() === SECRET_HEADER ? REDACTED : scrubDeep(rec[k], seen);
  }
  return value;
}

export const scrubEvent = <T extends object>(event: T): T => scrubDeep(event);
export const scrubBreadcrumb = <T extends object>(crumb: T): T => scrubDeep(crumb);
