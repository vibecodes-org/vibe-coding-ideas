import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

type Client = SupabaseClient<Database>;

/** Most message ids one request may name. The browser sends its newest this many. */
export const MAX_HELD_IDS = 200;

/**
 * A comparable number for a stored time, to the microsecond. Stored times come back with
 * differing fraction lengths ("15.47+00:00" and "15.470512+00:00"), so strings do not sort.
 */
export function tsKey(ts: string): number {
  const ms = Date.parse(ts);
  const frac = /\.(\d+)/.exec(ts)?.[1] ?? "";
  const micros = Number((frac + "000000").slice(3, 6));
  return ms * 1000 + micros;
}

/** What the browser says it holds, and wants to mark read. */
export interface ReadClaim {
  /** The newest message the browser holds. */
  upToMessageId: string;
  /** Ids of the messages the browser holds (newest MAX_HELD_IDS). Must include upToMessageId. */
  heldIds: string[];
  /**
   * The oldest message of the block the browser holds without gaps. Older history than this is
   * not checked (a chat opened with a long unread backlog still clears it, as before).
   */
  floorId?: string | null;
  /** False: only check for a gap and move nothing. */
  mark: boolean;
}

export interface ReadResult {
  /** The message the read time now stands at because of this call, or null when none moved. */
  readUpToId: string | null;
  /** True when a message newer than the read point and not held by the browser sits in the way. */
  gap: boolean;
  /** Stored time of the first message in the way, so the browser knows how far back to load. */
  missingAt: string | null;
}

/**
 * Heartbeat and read marker for one person in one project's chat.
 *
 * Presence is always saved. The read time moves only as far as messages the browser says it
 * holds, and the server checks that claim: it lists the project's messages between the stored
 * read time (or the browser's gap-free floor, whichever is later) and the newest held message,
 * and stops at the first one the browser does not hold. The time comes from a stored message's
 * own created_at, never from the clock or the browser, so it keeps the database's microseconds
 * and cannot pass "now". It only moves forward, so a second tab that is behind cannot undo a
 * tab that is ahead. Every lookup runs as the signed-in person and is limited to this project.
 * At most MAX_HELD_IDS + 1 rows are read, far under the 1,000-row limit, and no id list is
 * sent to the database.
 *
 * With no claim nothing is marked read. A first visit still gets its read row, stamped now by
 * the table default.
 */
export async function recordChatPresence(
  client: Client,
  input: { ideaId: string; userId: string; claim?: ReadClaim | null }
): Promise<ReadResult> {
  const { ideaId, userId, claim } = input;
  const fail = (m: string) => new Error(`Could not update chat status: ${m}`);
  const { error } = await client
    .from("team_chat_reads")
    .upsert(
      { idea_id: ideaId, user_id: userId, last_seen_at: new Date().toISOString() },
      { onConflict: "idea_id,user_id" }
    );
  if (error) throw fail(error.message);
  if (!claim) return { readUpToId: null, gap: false, missingAt: null };

  if (claim.heldIds.length > MAX_HELD_IDS) throw fail("too many message ids");
  const held = new Set(claim.heldIds);
  if (!held.has(claim.upToMessageId)) throw fail("the newest message must be one you hold");

  const lookup = async (id: string) => {
    const { data, error: e } = await client
      .from("team_chat_messages")
      .select("id, created_at")
      .eq("id", id)
      .eq("idea_id", ideaId)
      .maybeSingle();
    if (e) throw fail(e.message);
    if (!data) throw fail("that message is not in this chat");
    return data;
  };
  const target = await lookup(claim.upToMessageId);
  const floor = claim.floorId ? await lookup(claim.floorId) : null;

  const { data: mine, error: mineError } = await client
    .from("team_chat_reads")
    .select("last_read_at")
    .eq("idea_id", ideaId)
    .eq("user_id", userId)
    .maybeSingle();
  if (mineError) throw fail(mineError.message);
  const lastRead = mine?.last_read_at ?? null;

  // Messages after the read time and (when given) from the floor up, to the newest held one.
  let q = client
    .from("team_chat_messages")
    .select("id, created_at")
    .eq("idea_id", ideaId)
    .lte("created_at", target.created_at);
  if (lastRead) q = q.gt("created_at", lastRead);
  if (floor && (!lastRead || tsKey(floor.created_at) > tsKey(lastRead))) q = q.gte("created_at", floor.created_at);
  const { data: rows, error: rowsError } = await q
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_HELD_IDS + 1);
  if (rowsError) throw fail(rowsError.message);

  let gap = false;
  let missingAt: string | null = null;
  let readTo: { id: string; created_at: string } | null = null;
  for (const r of rows ?? []) {
    if (!held.has(r.id)) {
      gap = true;
      missingAt = r.created_at;
      break;
    }
    // A held message that shares its stored time with the missing one cannot be marked alone.
    readTo = r;
  }
  if (gap && readTo) {
    const missing = (rows ?? []).find((r) => !held.has(r.id))!;
    if (tsKey(readTo.created_at) >= tsKey(missing.created_at)) {
      readTo = null;
      for (const r of rows ?? []) {
        if (tsKey(r.created_at) >= tsKey(missing.created_at)) break;
        readTo = r;
      }
    }
  }
  if (!claim.mark || !readTo) return { readUpToId: null, gap, missingAt };

  // Forward only: the filter makes this a no-op when a later read time is already stored.
  // .select() so the result says whether a row changed; the answer is not needed either way.
  const { error: readError } = await client
    .from("team_chat_reads")
    .update({ last_read_at: readTo.created_at })
    .eq("idea_id", ideaId)
    .eq("user_id", userId)
    .lt("last_read_at", readTo.created_at)
    .select("idea_id");
  if (readError) throw fail(readError.message);
  return { readUpToId: readTo.id, gap, missingAt };
}
