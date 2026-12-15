import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { TEAM_CHAT_COLUMNS, isChatTeamMember, type TeamChatMessageRow } from "./post";

type Client = SupabaseClient<Database>;

export const TEAM_CHAT_PAGE = 50;
export const TEAM_CHAT_SEARCH_PAGE = 20;

export interface ListTeamChatInput {
  ideaId: string;
  /** Only messages older than this time (paging back). */
  before?: string;
  /** Only messages newer than this time. */
  since?: string;
  limit?: number;
}

/**
 * Messages in a project's chat, returned oldest to newest within the page.
 * Without `since` it returns the latest page (or the page before `before`).
 */
export async function listTeamChat(client: Client, input: ListTeamChatInput): Promise<TeamChatMessageRow[]> {
  const limit = Math.min(Math.max(input.limit ?? TEAM_CHAT_PAGE, 1), TEAM_CHAT_PAGE);
  let q = client.from("team_chat_messages").select(TEAM_CHAT_COLUMNS).eq("idea_id", input.ideaId);
  if (input.before) q = q.lt("created_at", input.before);
  if (input.since) q = q.gt("created_at", input.since);
  const { data, error } = await q.order("created_at", { ascending: !!input.since && !input.before }).limit(limit);
  if (error) throw new Error(`Could not load the chat: ${error.message}`);
  const rows = (data ?? []) as TeamChatMessageRow[];
  return input.since && !input.before ? rows : rows.reverse();
}

export interface TeamChatSearchHit {
  id: string;
  idea_id: string;
  author_id: string;
  body: string;
  snippet: string;
  posted_via: string;
  created_at: string;
  edited_at: string | null;
  session_tool?: "claude" | "codex" | "antigravity" | null;
}

export async function searchTeamChat(
  client: Client,
  input: { ideaId: string; query: string; before?: string | null; limit?: number }
): Promise<TeamChatSearchHit[]> {
  const query = input.query.trim();
  if (!query) return [];
  const { data, error } = await client.rpc("search_team_chat", {
    p_idea_id: input.ideaId,
    p_query: query,
    p_before: input.before ?? null,
    p_limit: input.limit ?? TEAM_CHAT_SEARCH_PAGE,
  });
  if (error) throw new Error(`Search failed: ${error.message}`);
  const hits = (data ?? []) as TeamChatSearchHit[];
  // The search function doesn't return the tool name, so look it up for this page's ids only.
  const aiIds = hits.filter((h) => h.posted_via === "ai_session").map((h) => h.id);
  if (aiIds.length === 0) return hits;
  const { data: tools, error: toolError } = await client
    .from("team_chat_messages")
    .select("id, session_tool")
    .eq("idea_id", input.ideaId)
    .in("id", aiIds);
  if (toolError) throw new Error(`Search failed: ${toolError.message}`);
  const byId = new Map((tools ?? []).map((t) => [t.id, t.session_tool]));
  return hits.map((h) => (h.posted_via === "ai_session" ? { ...h, session_tool: byId.get(h.id) ?? null } : h));
}

export async function getTeamChatContext(
  client: Client,
  input: { ideaId: string; messageId: string }
): Promise<TeamChatMessageRow[]> {
  const { data, error } = await client.rpc("team_chat_context", {
    p_idea_id: input.ideaId,
    p_message_id: input.messageId,
  });
  if (error) throw new Error(`Could not load that message: ${error.message}`);
  return (data ?? []) as TeamChatMessageRow[];
}

/** For the agent tools: the local agent connection has full database access, so check the team here. */
export async function assertChatTeamMember(client: Client, ideaId: string, userId: string): Promise<void> {
  if (!(await isChatTeamMember(client, ideaId, userId))) {
    throw new Error("Only the project team can use this chat");
  }
}
