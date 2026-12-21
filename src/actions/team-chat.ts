"use server";

import { z } from "zod";
import { logger } from "@/lib/logger";
import { requireAuth } from "@/lib/auth";
import { teamChatBodySchema, checkBodyWithPictures, extractToolMentions } from "@/lib/team-chat/validate";
import { verifyChatPictures, removeChatPictureFiles, type PictureRef } from "@/lib/team-chat/pictures-server";
import { parsePictures, MAX_PICTURES } from "@/lib/team-chat/pictures";
import { helperCanTakeChatHandover } from "@/lib/terminal/helper-version";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { listReadySessions, listSessionsForChat, sessionTabNamesForMessages, choiceLabels, planHandover, routeChatToSessions, type RoutedHandover } from "@/lib/team-chat/handover";
import { postTeamChatMessage, fetchChatRoster, type TeamChatMessageRow } from "@/lib/team-chat/post";
import { recordChatPresence, MAX_HELD_IDS, type ReadClaim, type ReadResult } from "@/lib/team-chat/read-state";
import {
  listTeamChat,
  searchTeamChat as searchChat,
  getTeamChatContext as getChatContext,
  type TeamChatSearchHit,
} from "@/lib/team-chat/read";

const uuid = z.string().uuid();

/** Chat state for the button and panel: unread count, who is here, how many agents. */
export interface TeamChatSummary {
  lastReadAt: string | null;
  unreadCount: number;
  here: { id: string; full_name: string | null; avatar_url: string | null }[];
  /** People who have opened the chat before but not in the last 2 minutes, most recent first. */
  away: { id: string; full_name: string | null; avatar_url: string | null; last_seen_at: string }[];
  agentCount: number;
  /** The newest message in the chat (any author, deleted or not), so an open chat can tell it missed one. Null when none, or on a first visit. */
  newest: { id: string; created_at: string } | null;
}

const HERE_WINDOW_MS = 2 * 60 * 1000;

export async function getTeamChatSummary(ideaId: string): Promise<TeamChatSummary> {
  uuid.parse(ideaId);
  const { user, supabase } = await requireAuth();

  const { data: mine, error: mineError } = await supabase
    .from("team_chat_reads")
    .select("last_read_at")
    .eq("idea_id", ideaId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (mineError) throw new Error(`Could not load chat status: ${mineError.message}`);
  const lastReadAt = mine?.last_read_at ?? null;

  // No read row yet is a first visit: nothing is unread. The provider creates the row on mount
  // (touchTeamChat), so only messages that arrive after that count.
  const unread = lastReadAt
    ? supabase
        .from("team_chat_messages")
        .select("id", { count: "exact", head: true })
        .eq("idea_id", ideaId)
        .is("deleted_at", null)
        // What I typed on the website is read; my own AI session's posts and what I sent from
        // Telegram are not (same rule as countsAsUnread in src/lib/team-chat/unread.ts).
        .or(`author_id.neq.${user.id},posted_via.in.(ai_session,telegram)`)
        .gt("created_at", lastReadAt)
    : Promise.resolve({ count: 0, error: null });

  const since = Date.now() - HERE_WINDOW_MS;
  const newestQuery = lastReadAt
    ? supabase
        .from("team_chat_messages")
        .select("id, created_at")
        .eq("idea_id", ideaId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
    : Promise.resolve({ data: null, error: null });
  const [unreadRes, hereRes, agentsRes, newestRes] = await Promise.all([
    unread,
    supabase
      .from("team_chat_reads")
      .select("user_id, last_seen_at, user:users!team_chat_reads_user_id_fkey(id, full_name, avatar_url)")
      .eq("idea_id", ideaId)
      .order("last_seen_at", { ascending: false })
      .limit(100),
    supabase.from("idea_agents").select("id", { count: "exact", head: true }).eq("idea_id", ideaId),
    newestQuery,
  ]);
  const err = unreadRes.error ?? hereRes.error ?? agentsRes.error ?? newestRes.error;
  if (err) throw new Error(`Could not load chat status: ${err.message}`);

  type Seen = { id: string; full_name: string | null; avatar_url: string | null };
  const here: Seen[] = [];
  const away: TeamChatSummary["away"] = [];
  for (const r of hereRes.data ?? []) {
    const row = r as unknown as { last_seen_at: string; user: Seen | null };
    if (!row.user) continue;
    if (new Date(row.last_seen_at).getTime() >= since) here.push(row.user);
    else away.push({ ...row.user, last_seen_at: row.last_seen_at });
  }
  const newestRow = (newestRes.data as { id: string; created_at: string }[] | null)?.[0] ?? null;
  return {
    lastReadAt,
    unreadCount: unreadRes.count ?? 0,
    here,
    away,
    agentCount: agentsRes.count ?? 0,
    newest: newestRow ? { id: newestRow.id, created_at: newestRow.created_at } : null,
  };
}

/**
 * Chat actions that people trigger (send, edit, delete) return their refusal as a result
 * instead of throwing: a thrown message from a server action is replaced by a generic
 * "An error occurred in the Server Components render" in production, so the reader would
 * never see why (for example "Messages can be at most 4000 characters").
 */
export type ChatActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

function refusal(e: unknown, fallback: string): { ok: false; error: string } {
  return { ok: false, error: e instanceof Error && e.message ? e.message : fallback };
}

export interface SendChoice {
  tool: "claude" | "codex" | "antigravity";
  options: { sid: string; label: string }[];
}

export type SendTeamChatResult = ChatActionResult<
  | { message: TeamChatMessageRow; notifyFailed: boolean; handovers: RoutedHandover[]; needsChoice?: undefined }
  // Several of your sessions match an @name: nothing was posted yet; pick one and send again.
  | { needsChoice: SendChoice[]; message?: undefined }
>;

export async function sendTeamChatMessage(
  ideaId: string,
  body: string,
  opts: { replyToMessageId?: string | null; chosenSid?: string | null; chosenSids?: string[]; passOn?: boolean; pictures?: PictureRef[] } = {}
): Promise<SendTeamChatResult> {
  const { user, supabase } = await requireAuth();
  if (!uuid.safeParse(ideaId).success) return { ok: false, error: "Could not find this project" };
  if (opts.replyToMessageId && !uuid.safeParse(opts.replyToMessageId).success) return { ok: false, error: "Could not find the message you are replying to" };
  const refs = Array.isArray(opts.pictures) ? opts.pictures : [];
  if (refs.length > MAX_PICTURES) return { ok: false, error: `You can send up to ${MAX_PICTURES} pictures in one message` };
  const check = checkBodyWithPictures(body, refs.length);
  if (!check.ok) return { ok: false, error: check.error };
  try {
    const roster = await fetchChatRoster(supabase, ideaId);
    const tools = extractToolMentions(check.body, roster);
    const service = createServiceRoleClient();
    // The files must exist in this person's own folder for this project; size and kind come from storage.
    const pictures = refs.length > 0 ? await verifyChatPictures(service, ideaId, user.id, refs) : [];
    const replyToSession = opts.replyToMessageId ? await isOwnSessionMessage(service, opts.replyToMessageId, user.id) : false;

    // Ask before posting when an @name matches several of the person's own sessions.
    // "Don't pass it on" (passOn false) posts to the team only: no question, no hand-over.
    const passOn = opts.passOn !== false;
    const picks = [...(opts.chosenSids ?? []), ...(opts.chosenSid ? [opts.chosenSid] : [])];
    if (passOn && tools.length > 0 && !replyToSession) {
      const open = await listReadySessions(service, user.id, ideaId);
      // Ask only about tools that have several sessions and no pick yet: one question per tool.
      const unanswered = tools.filter((t) => !open.some((s) => s.tool === t && picks.includes(s.sid)));
      const plans = planHandover({ tools: unanswered, sessions: open });
      const choices = plans.flatMap((p) => (p.kind === "choose" ? [{ tool: p.tool, options: p.options }] : []));
      if (choices.length > 0) return { ok: true, needsChoice: choices };
    }

    const { message, notifyFailed } = await postTeamChatMessage(supabase, {
      ideaId,
      authorId: user.id,
      body,
      pictures,
      postedVia: "board",
      replyToMessageId: opts.replyToMessageId ?? null,
    });
    // Passing on is best-effort and never undoes the saved message.
    const handovers = !passOn ? [] : await routeChatToSessions(service, {
      messageId: message.id,
      ideaId,
      ownerId: user.id,
      authorId: message.author_id,
      postedVia: message.posted_via,
      body: message.body,
      tools,
      chosenSids: picks,
      replyToMessageId: message.reply_to_message_id,
    });
    return { ok: true, message, notifyFailed, handovers };
  } catch (e) {
    return refusal(e, "Could not send the message");
  }
}

/**
 * What would happen to a reply to one of the caller's OWN session messages, so the box can say so
 * before sending (only the team sees it / it waits for the session to be resumed). The answer is a
 * word only: the session id never leaves the server, and a message that is not the caller's own
 * session's is answered "none" without saying whether it belongs to anyone else.
 */
export type ReplyTargetState = "ready" | "closed" | "old" | "gone" | "none";

export async function getReplyTargetState(ideaId: string, messageId: string): Promise<ChatActionResult<{ state: ReplyTargetState }>> {
  const { user } = await requireAuth();
  if (!uuid.safeParse(ideaId).success || !uuid.safeParse(messageId).success) return { ok: false, error: "Could not find this message" };
  try {
    const service = createServiceRoleClient();
    const { data: link, error: linkError } = await service
      .from("team_chat_message_sessions")
      .select("sid")
      .eq("message_id", messageId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (linkError) throw new Error(linkError.message);
    if (!link?.sid) return { ok: true, state: "none" };
    const { data: sess, error } = await service
      .from("terminal_sessions")
      .select("status, expires_at, chat_app_version")
      .eq("sid", link.sid)
      .eq("user_id", user.id)
      .eq("idea_id", ideaId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!sess) return { ok: true, state: "gone" };
    if (!helperCanTakeChatHandover(sess.chat_app_version)) return { ok: true, state: "old" };
    if (sess.status !== "active" || Date.parse(sess.expires_at) <= Date.now()) return { ok: true, state: "closed" };
    return { ok: true, state: "ready" };
  } catch (e) {
    return refusal(e, "Could not check that session");
  }
}

/** Is this message one that one of the caller's own AI sessions wrote? Private table, server only. */
async function isOwnSessionMessage(service: ReturnType<typeof createServiceRoleClient>, messageId: string, userId: string): Promise<boolean> {
  const { data } = await service
    .from("team_chat_message_sessions")
    .select("sid")
    .eq("message_id", messageId)
    .eq("user_id", userId)
    .maybeSingle();
  return !!data;
}

export async function editTeamChatMessage(messageId: string, body: string): Promise<ChatActionResult> {
  const { supabase } = await requireAuth();
  if (!uuid.safeParse(messageId).success) return { ok: false, error: "Could not find this message" };
  // Empty words are allowed only on a message with pictures: the database decides which kind this is.
  const empty = body.trim() === "";
  const check = teamChatBodySchema.safeParse(body);
  if (!check.success && !empty) return { ok: false, error: check.error.issues[0]?.message ?? "Write a message first" };
  const { error } = await supabase.rpc("edit_team_chat_message", { p_id: messageId, p_body: check.success ? check.data : "" });
  if (error) return { ok: false, error: empty ? "Write a message first" : error.message || "Could not edit the message" };
  return { ok: true };
}

export async function deleteTeamChatMessage(messageId: string): Promise<ChatActionResult> {
  const { supabase } = await requireAuth();
  if (!uuid.safeParse(messageId).success) return { ok: false, error: "Could not find this message" };
  const { error } = await supabase.rpc("delete_team_chat_message", { p_id: messageId });
  if (error) return { ok: false, error: error.message || "Could not delete the message" };
  // The message is gone; now remove its picture files (a failed clean-up is logged, never shown as a failed delete).
  try {
    const service = createServiceRoleClient();
    const { data: gone } = await service.from("team_chat_messages").select("pictures").eq("id", messageId).maybeSingle();
    const paths = parsePictures(gone?.pictures).map((p) => p.path);
    if (paths.length > 0) {
      await removeChatPictureFiles(service, paths);
      await service.from("team_chat_messages").update({ pictures: [] }).eq("id", messageId);
    }
  } catch (e) {
    logger.error("could not clear a deleted message's pictures", { error: e instanceof Error ? e.message : String(e) });
  }
  return { ok: true };
}

export async function loadTeamChat(
  ideaId: string,
  before?: string
): Promise<TeamChatMessageRow[]> {
  uuid.parse(ideaId);
  const { supabase } = await requireAuth();
  return listTeamChat(supabase, { ideaId, before });
}

export async function searchTeamChat(
  ideaId: string,
  query: string,
  before?: string | null
): Promise<TeamChatSearchHit[]> {
  uuid.parse(ideaId);
  const { supabase } = await requireAuth();
  return searchChat(supabase, { ideaId, query, before });
}

export async function getTeamChatContext(ideaId: string, messageId: string): Promise<TeamChatMessageRow[]> {
  uuid.parse(ideaId);
  uuid.parse(messageId);
  const { supabase } = await requireAuth();
  return getChatContext(supabase, { ideaId, messageId });
}

const readClaimSchema = z.object({
  upToMessageId: uuid,
  heldIds: z.array(uuid).max(MAX_HELD_IDS),
  floorId: uuid.nullish(),
  mark: z.boolean(),
});

/**
 * Heartbeat: "I have the board open" and, with a claim, "I hold these messages, mark me read up
 * to the newest" (or, with mark false, "tell me if I am missing one"). The server checks the
 * claim against the stored messages; see recordChatPresence.
 */
export async function touchTeamChat(ideaId: string, claim?: ReadClaim | null): Promise<ReadResult> {
  uuid.parse(ideaId);
  const parsed = claim ? readClaimSchema.parse(claim) : null;
  const { user, supabase } = await requireAuth();
  return recordChatPresence(supabase, { ideaId, userId: user.id, claim: parsed });
}

/**
 * With NO session open there is no app version to check, so the chat guesses from the person's
 * most recent session that recorded one, on any of their projects. Only the answer yes/no leaves
 * the server: not the version, not a session id. It reads the signed-in person's own rows only,
 * newest first, one row. Ended sessions keep the version (nothing clears it when a session ends),
 * which is the point: the app they used last is the best evidence of the app on their Mac now.
 *
 * It is a guess. If the Mac the chat is later used from is older, the existing "app too old"
 * message on the message itself covers it. A failed read answers an error, which the page treats
 * the same as "no" (today's wording).
 */
export async function getMyChatAppGuess(): Promise<{ ok: true; recentEnough: boolean } | { ok: false; error: string }> {
  const { user } = await requireAuth();
  try {
    const service = createServiceRoleClient();
    const { data, error } = await service
      .from("terminal_sessions")
      .select("chat_app_version")
      .eq("user_id", user.id)
      .not("chat_app_version", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return { ok: true, recentEnough: helperCanTakeChatHandover(data?.chat_app_version) };
  } catch (e) {
    return refusal(e, "Could not check your Mac app version");
  }
}

/** The sessions the signed-in person has ready to take a chat message here (a hint for the composer). */
export async function listMyChatSessions(
  ideaId: string
): Promise<{ ok: true; sessions: { sid: string; tool: "claude" | "codex" | "antigravity"; label: string; machine: string | null; old: boolean }[] } | { ok: false; error: string }> {
  const { user } = await requireAuth();
  if (!uuid.safeParse(ideaId).success) return { ok: false, error: "Could not find this project" };
  try {
    const service = createServiceRoleClient();
    const { ready, outdated } = await listSessionsForChat(service, user.id, ideaId);
    const labels = choiceLabels(ready);
    const sessions: { sid: string; tool: "claude" | "codex" | "antigravity"; label: string; machine: string | null; old: boolean }[] = ready.map((r, i) => ({
      sid: r.sid,
      tool: r.tool,
      label: labels[i].label,
      machine: r.machine,
      old: false,
    }));
    for (const tool of outdated) {
      if (!ready.some((r) => r.tool === tool)) sessions.push({ sid: `old-${tool}`, tool, label: tool, machine: null, old: true });
    }
    return { ok: true, sessions };
  } catch (e) {
    return refusal(e, "Could not check your open sessions");
  }
}

/**
 * The tab names behind AI session replies, keyed by message id, so a reply's sign-off can say
 * which tab wrote it (card 1158 follow-up). Only messages the caller can already read are looked
 * up (the read goes through their own access rules). A failure answers with no names: the
 * replies then show as before.
 */
export async function getChatSessionNames(ideaId: string, messageIds: string[]): Promise<Record<string, string>> {
  if (!uuid.safeParse(ideaId).success) return {};
  const ids = Array.from(new Set(messageIds.filter((id) => uuid.safeParse(id).success))).slice(0, 200);
  if (ids.length === 0) return {};
  try {
    const { supabase } = await requireAuth();
    const { data, error } = await supabase
      .from("team_chat_messages")
      .select("id")
      .eq("idea_id", ideaId)
      .eq("posted_via", "ai_session")
      .in("id", ids);
    if (error || !data || data.length === 0) return {};
    const names = await sessionTabNamesForMessages(createServiceRoleClient(), ideaId, data.map((m) => m.id));
    return Object.fromEntries(names);
  } catch (e) {
    logger.warn("Could not load the session names for chat replies", { error: e instanceof Error ? e.message : String(e) });
    return {};
  }
}
