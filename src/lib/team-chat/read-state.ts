import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

type Client = SupabaseClient<Database>;

/**
 * Heartbeat and read marker for one person in one project's chat.
 *
 * Presence is always saved. A read time is saved only when the browser names the newest message
 * it actually holds, and the time comes from that message's own stored created_at, never from
 * the clock or from the browser: it cannot pass a message the browser has not loaded, cannot
 * pass "now", and keeps the database's microseconds. It only ever moves forward, so a second
 * tab that is behind cannot undo a tab that is ahead. The lookup runs as the signed-in person
 * and is limited to this project, so a message they cannot see, or one from another project,
 * is refused.
 *
 * With no message id nothing is marked read (an empty chat has nothing to read). A first visit
 * still gets its read row, stamped now by the table default.
 */
export async function recordChatPresence(
  client: Client,
  input: { ideaId: string; userId: string; readUpToMessageId?: string | null }
): Promise<void> {
  const { ideaId, userId, readUpToMessageId } = input;
  const { error } = await client
    .from("team_chat_reads")
    .upsert(
      { idea_id: ideaId, user_id: userId, last_seen_at: new Date().toISOString() },
      { onConflict: "idea_id,user_id" }
    );
  if (error) throw new Error(`Could not update chat status: ${error.message}`);
  if (!readUpToMessageId) return;

  const { data: msg, error: msgError } = await client
    .from("team_chat_messages")
    .select("created_at")
    .eq("id", readUpToMessageId)
    .eq("idea_id", ideaId)
    .maybeSingle();
  if (msgError) throw new Error(`Could not update chat status: ${msgError.message}`);
  if (!msg) throw new Error("Could not update chat status: that message is not in this chat");

  // Forward only: the filter makes this a no-op when a later read time is already stored.
  const { error: readError } = await client
    .from("team_chat_reads")
    .update({ last_read_at: msg.created_at })
    .eq("idea_id", ideaId)
    .eq("user_id", userId)
    .lt("last_read_at", msg.created_at);
  if (readError) throw new Error(`Could not update chat status: ${readError.message}`);
}
