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
  let lastReadAt = mine?.last_read_at ?? null;
  if (!mine) {
    // First visit: nothing is unread. Create the row now so messages that arrive later count.
    const now = new Date().toISOString();
    const { error: createError } = await supabase
      .from("team_chat_reads")
      .upsert(
        { idea_id: ideaId, user_id: user.id, last_seen_at: now, last_read_at: now },
        { onConflict: "idea_id,user_id", ignoreDuplicates: true }
      );
    if (createError) throw new Error(`Could not load chat status: ${createError.message}`);
    lastReadAt = now;
  }

  let unread = supabase
    .from("team_chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("idea_id", ideaId)
    .is("deleted_at", null)
    .neq("author_id", user.id);
  if (lastReadAt) unread = unread.gt("created_at", lastReadAt);

  const since = new Date(Date.now() - HERE_WINDOW_MS).toISOString();
  const [unreadRes, hereRes, agentsRes] = await Promise.all([
    unread,
    supabase
      .from("team_chat_reads")
      .select("user_id, user:users!team_chat_reads_user_id_fkey(id, full_name, avatar_url)")
      .eq("idea_id", ideaId)
      .gte("last_seen_at", since),
    supabase.from("idea_agents").select("id", { count: "exact", head: true }).eq("idea_id", ideaId),
  ]);
  const err = unreadRes.error ?? hereRes.error ?? agentsRes.error;
  if (err) throw new Error(`Could not load chat status: ${err.message}`);

  const here = (hereRes.data ?? [])
    .map((r) => (r as unknown as { user: { id: string; full_name: string | null; avatar_url: string | null } | null }).user)
    .filter((u): u is { id: string; full_name: string | null; avatar_url: string | null } => !!u);
  return { lastReadAt, unreadCount: unreadRes.count ?? 0, here, agentCount: agentsRes.count ?? 0 };
}

export async function sendTeamChatMessage(
  ideaId: string,
  body: string
): Promise<{ message: TeamChatMessageRow; notifyFailed: boolean }> {
  uuid.parse(ideaId);
  teamChatBodySchema.parse(body);
  const { user, supabase } = await requireAuth();
  const { message, notifyFailed } = await postTeamChatMessage(supabase, {
    ideaId,
    authorId: user.id,
    body,
    postedVia: "board",
  });
  return { message, notifyFailed };
}

export async function editTeamChatMessage(messageId: string, body: string): Promise<void> {
  uuid.parse(messageId);
  const parsed = teamChatBodySchema.parse(body);
  const { supabase } = await requireAuth();
  const { error } = await supabase.rpc("edit_team_chat_message", { p_id: messageId, p_body: parsed });
  if (error) throw new Error(error.message);
}

export async function deleteTeamChatMessage(messageId: string): Promise<void> {
  uuid.parse(messageId);
  const { supabase } = await requireAuth();
  const { error } = await supabase.rpc("delete_team_chat_message", { p_id: messageId });
  if (error) throw new Error(error.message);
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
