"use server";

import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { teamChatBodySchema } from "@/lib/team-chat/validate";
import { postTeamChatMessage, type TeamChatMessageRow } from "@/lib/team-chat/post";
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
        // My own typing is read; my own AI session's posts are not.
        .or(`author_id.neq.${user.id},posted_via.eq.ai_session`)
        .gt("created_at", lastReadAt)
    : Promise.resolve({ count: 0, error: null });

  const since = Date.now() - HERE_WINDOW_MS;
  const [unreadRes, hereRes, agentsRes] = await Promise.all([
    unread,
    supabase
      .from("team_chat_reads")
      .select("user_id, last_seen_at, user:users!team_chat_reads_user_id_fkey(id, full_name, avatar_url)")
      .eq("idea_id", ideaId)
      .order("last_seen_at", { ascending: false })
      .limit(100),
    supabase.from("idea_agents").select("id", { count: "exact", head: true }).eq("idea_id", ideaId),
  ]);
  const err = unreadRes.error ?? hereRes.error ?? agentsRes.error;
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
  return { lastReadAt, unreadCount: unreadRes.count ?? 0, here, away, agentCount: agentsRes.count ?? 0 };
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

export async function sendTeamChatMessage(
  ideaId: string,
  body: string
): Promise<ChatActionResult<{ message: TeamChatMessageRow; notifyFailed: boolean }>> {
  const { user, supabase } = await requireAuth();
  if (!uuid.safeParse(ideaId).success) return { ok: false, error: "Could not find this project" };
  const check = teamChatBodySchema.safeParse(body);
  if (!check.success) return { ok: false, error: check.error.issues[0]?.message ?? "Write a message first" };
  try {
    const { message, notifyFailed } = await postTeamChatMessage(supabase, {
      ideaId,
      authorId: user.id,
      body,
      postedVia: "board",
    });
    return { ok: true, message, notifyFailed };
  } catch (e) {
    return refusal(e, "Could not send the message");
  }
}

export async function editTeamChatMessage(messageId: string, body: string): Promise<ChatActionResult> {
  const { supabase } = await requireAuth();
  if (!uuid.safeParse(messageId).success) return { ok: false, error: "Could not find this message" };
  const check = teamChatBodySchema.safeParse(body);
  if (!check.success) return { ok: false, error: check.error.issues[0]?.message ?? "Write a message first" };
  const { error } = await supabase.rpc("edit_team_chat_message", { p_id: messageId, p_body: check.data });
  if (error) return { ok: false, error: error.message || "Could not edit the message" };
  return { ok: true };
}

export async function deleteTeamChatMessage(messageId: string): Promise<ChatActionResult> {
  const { supabase } = await requireAuth();
  if (!uuid.safeParse(messageId).success) return { ok: false, error: "Could not find this message" };
  const { error } = await supabase.rpc("delete_team_chat_message", { p_id: messageId });
  if (error) return { ok: false, error: error.message || "Could not delete the message" };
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

/** Heartbeat: "I have the board open" and, when asked, "I have read everything". */
export async function touchTeamChat(ideaId: string, markRead: boolean): Promise<void> {
  uuid.parse(ideaId);
  const { user, supabase } = await requireAuth();
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("team_chat_reads")
    .upsert(
      markRead
        ? { idea_id: ideaId, user_id: user.id, last_seen_at: now, last_read_at: now }
        : { idea_id: ideaId, user_id: user.id, last_seen_at: now },
      { onConflict: "idea_id,user_id" }
    );
  if (error) throw new Error(`Could not update chat status: ${error.message}`);
}
