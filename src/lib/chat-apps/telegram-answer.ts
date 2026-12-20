import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";

type Client = SupabaseClient<Database>;

/** How long after a Telegram message is passed to a session its posts still count as the answer. */
export const TELEGRAM_ANSWER_WINDOW_MS = 30 * 60 * 1000;

/**
 * Hand-over states that mean the message was NOT passed on: the person chose "Don't pass it on" (or the
 * hand-over was cancelled), or it could never be typed in. Such a Telegram message does not open the
 * window below. Every other state ("unsure", "expired", a still-open one) does. Nick, 20 Dec.
 */
export const NOT_PASSED_ON_STATES = ["cancelled", "refused"] as const;

/**
 * true when this AI session post comes from a session that, in the last
 * half hour, was passed a message this person sent from Telegram. null when a
 * read failed (try again, never skip for good).
 */
export async function answersTheirTelegram(
  db: Client,
  msg: { id: string; created_at: string; idea_id?: string; author_id?: string },
  userId: string,
): Promise<boolean | null> {
  const { data: sess, error: e1 } = await db.from("team_chat_message_sessions").select("sid").eq("message_id", msg.id).maybeSingle();
  if (e1) return null;
  if (!sess?.sid) return askedFromTelegramInProject(db, msg, userId);
  const postedAt = new Date(msg.created_at).getTime();
  const { data: handovers, error: e2 } = await db
    .from("team_chat_handovers")
    .select("message_id")
    .eq("target_sid", sess.sid)
    .eq("owner_id", userId)
    .eq("state", "passed")
    .gte("passed_at", new Date(postedAt - TELEGRAM_ANSWER_WINDOW_MS).toISOString())
    .lte("passed_at", msg.created_at);
  if (e2) return null;
  const ids = (handovers ?? []).map((h) => h.message_id);
  if (ids.length === 0) return askedFromTelegramInProject(db, msg, userId);
  const { data: asked, error: e3 } = await db
    .from("team_chat_messages")
    .select("id")
    .in("id", ids)
    .eq("author_id", userId)
    .eq("posted_via", "telegram")
    .limit(1);
  if (e3) return null;
  if ((asked ?? []).length > 0) return true;
  return askedFromTelegramInProject(db, msg, userId);
}

/**
 * Card b4074bb1. The post is the person's own AI session answering in the project where, in the
 * last half hour, they sent a message from Telegram that was handed to a session (any hand-over
 * state except cancelled or refused: "unsure" or an unnamed answer must not lose the copy). The session link above misses
 * those cases: a post made without naming its session has no link, and a hand-over that stayed
 * "unsure" never reached "passed". Needs the post's project and author; without them, false.
 */
async function askedFromTelegramInProject(
  db: Client,
  msg: { created_at: string; idea_id?: string; author_id?: string },
  userId: string,
): Promise<boolean | null> {
  if (!msg.idea_id || msg.author_id !== userId) return false;
  const postedAt = new Date(msg.created_at).getTime();
  const { data: handovers, error: e1 } = await db
    .from("team_chat_handovers")
    .select("message_id")
    .eq("owner_id", userId)
    .eq("idea_id", msg.idea_id)
    .not("state", "in", `(${NOT_PASSED_ON_STATES.join(",")})`)
    .gte("created_at", new Date(postedAt - TELEGRAM_ANSWER_WINDOW_MS).toISOString())
    .lte("created_at", msg.created_at);
  if (e1) return null;
  const ids = (handovers ?? []).map((h) => h.message_id);
  if (ids.length === 0) return false;
  const { data: asked, error: e2 } = await db
    .from("team_chat_messages")
    .select("id")
    .in("id", ids)
    .eq("author_id", userId)
    .eq("posted_via", "telegram")
    .limit(1);
  if (e2) return null;
  return (asked ?? []).length > 0;
}

/**
 * Nick, 18 Dec: an answer to someone's own Telegram message goes out within seconds. Copies are
 * normally held about 15 seconds when the person is on the website, then picked up by the
 * once-a-minute round; this makes the answer's copy due now and wakes the sender. Called once the
 * post's session link is saved. Never throws: at worst the copy goes out on the usual round.
 */
export async function hurryTelegramAnswer(db: Client, msg: { id: string; created_at: string }, userId: string): Promise<boolean> {
  try {
    if ((await answersTheirTelegram(db, msg, userId)) !== true) return false;
    const { data, error } = await db
      .from("chat_app_deliveries")
      .update({ due_at: new Date().toISOString() })
      .eq("message_id", msg.id)
      .eq("user_id", userId)
      .eq("kind", "post")
      .eq("state", "pending")
      .select("id");
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) return false;
    const { error: pingError } = await db.rpc("ping_chat_app_delivery");
    if (pingError) throw new Error(pingError.message);
    return true;
  } catch (e) {
    logger.warn("Could not hurry a Telegram answer", { messageId: msg.id, error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}
