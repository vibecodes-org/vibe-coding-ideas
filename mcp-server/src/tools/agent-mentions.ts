import { z } from "zod";
import type { McpContext } from "../context";

export const getAgentMentionsSchema = z.object({
  idea_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filter to a specific idea"),
  limit: z
    .number()
    .min(1)
    .max(50)
    .default(20)
    .describe("Max results (default 20)"),
});

export async function getAgentMentions(
  ctx: McpContext,
  params: z.infer<typeof getAgentMentionsSchema>
) {
  const ownerId = ctx.ownerUserId ?? ctx.userId;

  // 1. Look up all active bots owned by the user
  const { data: bots, error: botsError } = await ctx.supabase
    .from("bot_profiles")
    .select("id, name, role")
    .eq("owner_id", ownerId)
    .eq("is_active", true);

  if (botsError) throw new Error(`Failed to list bots: ${botsError.message}`);
  if (!bots || bots.length === 0) {
    return {
      mentions: [],
      total: 0,
      team_chat_mentions: [],
      team_chat_total: 0,
      instructions:
        "No active agents found. Create an agent with create_agent first, then users can @mention it in discussions.",
    };
  }

  const botIds = bots.map((b) => b.id);
  const botMap = new Map(bots.map((b) => [b.id, b]));

  // 2. Query unread discussion_mention notifications for these bots
  // Use separate select strings to avoid Supabase generic type inference issues
  let query = ctx.supabase
    .from("notifications")
    .select(
      "id, user_id, type, read, created_at, reply_id, actor:users!notifications_actor_id_fkey(id, full_name), idea:ideas!notifications_idea_id_fkey(id, title), discussion:idea_discussions!notifications_discussion_id_fkey(id, title)"
    )
    .in("user_id", botIds)
    .eq("type", "discussion_mention" as const)
    .eq("read", false)
    .order("created_at", { ascending: false })
    .limit(params.limit);

  if (params.idea_id) {
    query = query.eq("idea_id", params.idea_id);
  }

  const { data: notifications, error: notifError } = await query;
  if (notifError)
    throw new Error(`Failed to fetch mentions: ${notifError.message}`);

  // 3. Enrich with agent info and mention location
  interface NotifRow {
    id: string;
    user_id: string;
    created_at: string;
    reply_id: string | null;
    actor: { id: string; full_name: string | null } | null;
    idea: { id: string; title: string } | null;
    discussion: { id: string; title: string } | null;
  }
  const rows: NotifRow[] = (notifications ?? []).map((n) => ({
    id: n.id,
    user_id: n.user_id,
    created_at: n.created_at,
    reply_id: n.reply_id,
    actor: n.actor as NotifRow["actor"],
    idea: n.idea as NotifRow["idea"],
    discussion: n.discussion as NotifRow["discussion"],
  }));
  const mentions = rows.map((n) => {
    const bot = botMap.get(n.user_id);
    return {
      notification_id: n.id,
      agent: bot
        ? { id: bot.id, name: bot.name, role: bot.role }
        : { id: n.user_id, name: "Unknown", role: null },
      actor: n.actor,
      idea: n.idea,
      discussion: n.discussion,
      reply_id: n.reply_id,
      mention_location: n.reply_id ? ("reply" as const) : ("discussion_body" as const),
      created_at: n.created_at,
    };
  });

  // 4. Team chat @mentions of these agents (card 1144). Same inbox, so an agent
  // sees "someone asked you something in the chat" the next time it checks.
  let chatQuery = ctx.supabase
    .from("notifications")
    .select(
      "id, user_id, created_at, team_chat_message_id, actor:users!notifications_actor_id_fkey(id, full_name), idea:ideas!notifications_idea_id_fkey(id, title)"
    )
    .in("user_id", botIds)
    .eq("type", "team_chat_mention" as const)
    .eq("read", false)
    .order("created_at", { ascending: false })
    .limit(params.limit);
  if (params.idea_id) chatQuery = chatQuery.eq("idea_id", params.idea_id);
  const { data: chatNotifs, error: chatError } = await chatQuery;
  if (chatError) throw new Error(`Failed to fetch team chat mentions: ${chatError.message}`);

  const chatIds = (chatNotifs ?? []).map((n) => n.team_chat_message_id).filter((id): id is string => !!id);
  const chatBodies = new Map<string, string>();
  if (chatIds.length > 0) {
    const { data: msgs, error: msgError } = await ctx.supabase
      .from("team_chat_messages")
      .select("id, body")
      .in("id", chatIds)
      .is("deleted_at", null);
    if (msgError) throw new Error(`Failed to read team chat messages: ${msgError.message}`);
    for (const m of msgs ?? []) chatBodies.set(m.id, m.body);
  }
  const teamChatMentions = (chatNotifs ?? []).map((n) => {
    const bot = botMap.get(n.user_id);
    return {
      notification_id: n.id,
      agent: bot ? { id: bot.id, name: bot.name, role: bot.role } : { id: n.user_id, name: "Unknown", role: null },
      actor: n.actor as { id: string; full_name: string | null } | null,
      idea: n.idea as { id: string; title: string } | null,
      message_id: n.team_chat_message_id,
      text: n.team_chat_message_id ? (chatBodies.get(n.team_chat_message_id) ?? null) : null,
      created_at: n.created_at,
    };
  });

  return {
    mentions,
    total: mentions.length,
    team_chat_mentions: teamChatMentions,
    team_chat_total: teamChatMentions.length,
    instructions:
      "To respond to a mention:\n" +
      "1. Call get_discussion to read the full thread context\n" +
      "2. Call add_discussion_reply with agent_id set to the mentioned agent's ID (so the reply posts in its voice) and parent_reply_id set to the mention's reply_id (so the response threads under the comment that @mentioned the agent)\n" +
      "Note: add_discussion_reply automatically marks the mention notification as read — no separate mark_notification_read call is needed.\n\n" +
      "Team chat mentions (team_chat_mentions) work differently: read the recent chat with get_team_chat for context, then answer with post_team_chat " +
      "(pass your work_token when inside a workflow step so the reply comes from the agent). " +
      "Posting as the agent marks its chat mentions in that project as read.",
  };
}
