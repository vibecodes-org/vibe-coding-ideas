import { z } from "zod";
import type { McpContext } from "../context";
import { workTokenSchema, resolveChatAuthor } from "../lib/work-token-auth";
import { postTeamChatMessage } from "../../../src/lib/team-chat/post";
import {
  listTeamChat,
  searchTeamChat,
  assertChatTeamMember,
} from "../../../src/lib/team-chat/read";
import { TEAM_CHAT_MAX_LENGTH } from "../../../src/lib/team-chat/validate";

export const getTeamChatSchema = z.object({
  idea_id: z.string().uuid().describe("The project (idea) whose team chat to read"),
  limit: z.number().int().min(1).max(50).default(30).describe("Max messages (default 30, max 50)"),
  before: z
    .string()
    .optional()
    .describe("ISO time: only messages older than this (to page back through history)"),
  since: z
    .string()
    .optional()
    .describe("ISO time: only messages newer than this (to catch up on what you missed)"),
  query: z
    .string()
    .optional()
    .describe("Search the whole chat history instead of reading recent messages (newest matches first)"),
});

export const postTeamChatSchema = z.object({
  idea_id: z.string().uuid().describe("The project (idea) whose team chat to post in"),
  content: z
    .string()
    .min(1)
    .max(TEAM_CHAT_MAX_LENGTH)
    .describe(
      "Plain text message. Write @Full Name to notify a teammate or agent, and #42 to link a card. " +
        "No markdown formatting."
    ),
  work_token: workTokenSchema,
});

function isoOrThrow(name: string, v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (Number.isNaN(Date.parse(v))) throw new Error(`${name} must be an ISO date-time`);
  return v;
}

export async function getTeamChat(ctx: McpContext, params: z.infer<typeof getTeamChatSchema>) {
  await assertChatTeamMember(ctx.supabase, params.idea_id, ctx.userId);

  const names = await chatNames(ctx, params.idea_id);

  if (params.query && params.query.trim()) {
    const hits = await searchTeamChat(ctx.supabase, {
      ideaId: params.idea_id,
      query: params.query,
      before: isoOrThrow("before", params.before) ?? null,
      limit: params.limit,
    });
    return {
      query: params.query,
      total: hits.length,
      messages: hits.map((h) => ({
        id: h.id,
        author: names.get(h.author_id) ?? "Unknown",
        posted_via: h.posted_via,
        created_at: h.created_at,
        text: h.body,
      })),
    };
  }

  const rows = await listTeamChat(ctx.supabase, {
    ideaId: params.idea_id,
    before: isoOrThrow("before", params.before),
    since: isoOrThrow("since", params.since),
    limit: params.limit,
  });
  return {
    total: rows.length,
    messages: rows.map((m) => ({
      id: m.id,
      author: names.get(m.author_id) ?? "Unknown",
      posted_via: m.posted_via,
      created_at: m.created_at,
      edited: !!m.edited_at,
      deleted: !!m.deleted_at,
      text: m.deleted_at ? null : m.body,
    })),
  };
}

async function chatNames(ctx: McpContext, ideaId: string): Promise<Map<string, string>> {
  const { data: authors, error } = await ctx.supabase
    .from("team_chat_messages")
    .select("author_id")
    .eq("idea_id", ideaId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Failed to read the chat: ${error.message}`);
  const ids = [...new Set((authors ?? []).map((a) => a.author_id))];
  if (ids.length === 0) return new Map();
  const { data: users, error: usersError } = await ctx.supabase
    .from("users")
    .select("id, full_name")
    .in("id", ids);
  if (usersError) throw new Error(`Failed to read the chat: ${usersError.message}`);
  return new Map((users ?? []).map((u) => [u.id, u.full_name ?? "Unknown"]));
}

export async function postTeamChat(ctx: McpContext, params: z.infer<typeof postTeamChatSchema>) {
  const attribution = await resolveChatAuthor(ctx, params.idea_id, params.work_token);
  const authorId = attribution?.authorId ?? ctx.userId;
  const result = await postTeamChatMessage(ctx.supabase, {
    ideaId: params.idea_id,
    authorId,
    // The person behind the session must be on the team, even when an agent's
    // work token supplies the voice.
    callerId: ctx.userId,
    body: params.content,
    postedVia: attribution ? "agent" : "ai_session",
  });
  // An agent that answers in the chat has dealt with its chat @mentions in this project.
  let markFailed = false;
  if (attribution) {
    const { error: markError } = await ctx.supabase
      .from("notifications")
      .update({ read: true })
      .eq("user_id", authorId)
      .eq("idea_id", params.idea_id)
      .eq("type", "team_chat_mention")
      .eq("read", false);
    markFailed = !!markError;
  }
  return {
    success: true,
    message_id: result.message.id,
    posted_as: attribution ? "the step's agent" : "your AI session",
    notified: result.mentionedCount,
    ...(result.notifyFailed || markFailed
      ? {
          warning: [
            result.notifyFailed ? "the people you mentioned may not have been notified" : null,
            markFailed ? "the agent's chat mentions could not be marked read" : null,
          ]
            .filter(Boolean)
            .join("; "),
        }
      : {}),
  };
}
