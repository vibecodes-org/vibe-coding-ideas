import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { callTelegram } from "./api";
import { getTelegramBotToken, siteUrl, telegramWebhookSecret } from "./config";

type Client = SupabaseClient<Database>;
type Caller = typeof callTelegram;

/** A short fingerprint of the key, so we notice a changed key without ever storing the key. */
export function keyFingerprint(token = getTelegramBotToken()): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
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
  if (me.kind !== "ok") return null;
  const username = (me.result as { username?: string } | null)?.username ?? null;
  if (!username) return null;
  const hook = await call("setWebhook", {
    url: `${siteUrl()}/api/telegram/webhook`,
    secret_token: telegramWebhookSecret(),
    allowed_updates: ["message", "edited_message", "callback_query"],
    max_connections: 10,
  });
  if (hook.kind !== "ok") return null;
  await call("setMyCommands", { commands: [{ command: "stop", description: "Disconnect from VibeCodes" }] });
  await db.from("chat_app_state").upsert({
    app: "telegram",
    bot_username: username,
    key_fingerprint: fp,
    webhook_set_at: new Date().toISOString(),
  });
  return username;
}
