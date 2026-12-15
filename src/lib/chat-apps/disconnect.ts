import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";

type Client = SupabaseClient<Database>;

/**
 * Removes everything we hold for one person and one outside app: waiting and finished sends (which
 * carry their Telegram id and message numbers), connect codes, incoming messages
 * (including any text still waiting for a project choice) and the link itself.
 *
 * The project switches (chat_app_mutes) are deliberately KEPT, with the "connected before" record: they
 * belong to the VibeCodes account and say nothing about the Telegram account, and deleting them
 * would turn every project back on at the next connection. They go with the account.
 *
 * One function for all three ways to disconnect (the button, /stop, and "Not you? Disconnect"), so
 * they cannot drift apart. Every delete is checked: on any failure it stops and says so, and the
 * link is still there, so the person can simply try again. The link goes last, then anything that
 * was queued for them in the meantime is removed.
 */
export async function disconnectApp(
  db: Client,
  userId: string,
  app: "telegram" | "whatsapp" = "telegram"
): Promise<{ ok: true } | { ok: false }> {
  const steps: [string, () => PromiseLike<{ error: { message: string } | null }>][] = [
    ["chat_app_deliveries", () => db.from("chat_app_deliveries").delete().eq("user_id", userId).eq("app", app)],
    ["chat_app_inbound", () => db.from("chat_app_inbound").delete().eq("user_id", userId).eq("app", app)],
    ["chat_app_connect_codes", () => db.from("chat_app_connect_codes").delete().eq("user_id", userId).eq("app", app)],
    ["chat_app_links", () => db.from("chat_app_links").delete().eq("user_id", userId).eq("app", app)],
    // Something may have been queued between the first delete and the link going.
    ["chat_app_deliveries", () => db.from("chat_app_deliveries").delete().eq("user_id", userId).eq("app", app)],
  ];
  for (const [table, run] of steps) {
    const { error } = await run();
    if (error) {
      logger.error("disconnect failed", { table, error: error.message });
      return { ok: false };
    }
  }
  return { ok: true };
}
