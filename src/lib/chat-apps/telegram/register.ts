import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import { callTelegram } from "./api";
import { getTelegramBotToken, siteUrl, telegramWebhookSecret } from "./config";

type Client = SupabaseClient<Database>;
type Caller = typeof callTelegram;

/** The bot's "/" menu. Part of the fingerprint, so a changed list re-registers by itself. */
export const COMMANDS = [
  { command: "team", description: "Write to someone on a project: people, agents or your coding sessions" },
  { command: "stop", description: "Disconnect from VibeCodes" },
];

const ALLOWED_UPDATES = ["message", "edited_message", "callback_query", "my_chat_member"];

/** A short fingerprint of the key, so we notice a changed key without ever storing the key. */
export function keyFingerprint(token = getTelegramBotToken()): string {
  // The list of update types and the command menu are part of it, so changing either re-registers.
  return createHash("sha256").update(`${token}|${ALLOWED_UPDATES.join(",")}|${JSON.stringify(COMMANDS)}`).digest("hex").slice(0, 16);
}

/**
 * Makes sure the bot is registered with Telegram for this key: asks who the bot is, points the
 * webhook at our address with the secret, and remembers the result. Runs once per key; returns the
 * bot's username, or null if Telegram could not be reached (the caller shows a plain error).
 */
export async function ensureTelegramRegistered(db: Client, call: Caller = callTelegram): Promise<string | null> {
  if (!getTelegramBotToken()) return null;
  const fp = keyFingerprint();
  const { data: state } = await db.from("chat_app_state").select("*").eq("app", "telegram").maybeSingle();
  if (state?.key_fingerprint === fp && state.webhook_set_at && state.bot_username) return state.bot_username;

  const me = await call("getMe", {});
  if (me.kind !== "ok") {
    logger.warn("telegram registration: getMe failed", { kind: me.kind });
    return null;
  }
  const username = (me.result as { username?: string } | null)?.username ?? null;
  if (!username) {
    logger.warn("telegram registration: getMe returned no username");
    return null;
  }
  const hook = await call("setWebhook", {
    url: `${siteUrl()}/api/telegram/webhook`,
    secret_token: telegramWebhookSecret(),
    allowed_updates: ALLOWED_UPDATES,
    max_connections: 10,
  });
  if (hook.kind !== "ok") {
    logger.warn("telegram registration: setWebhook failed", { kind: hook.kind });
    return null;
  }
  await call("setMyCommands", { commands: COMMANDS });
  const { error } = await db.from("chat_app_state").upsert({
    app: "telegram",
    bot_username: username,
    key_fingerprint: fp,
    webhook_set_at: new Date().toISOString(),
  });
  if (error) {
    // The webhook is set, but the record is not saved: the next connect attempt registers again, which is safe.
    logger.warn("telegram registration: could not save state", { error: error.message });
    return null;
  }
  return username;
}
