import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/database";
import { logger } from "@/lib/logger";
import { hurryTelegramAnswer } from "@/lib/chat-apps/telegram-answer";
import type { SessionTool } from "./session-label";
import { checkBodyWithPictures, extractMentions, type ChatRosterMember } from "./validate";
import { MAX_PICTURES, type ChatPicture } from "./pictures";

type Client = SupabaseClient<Database>;

export type TeamChatPostedVia = "board" | "ai_session" | "agent" | "telegram";

/** AI posts allowed per author per project in the window. */
export const AI_POST_LIMIT = 10;
export const AI_POST_WINDOW_MS = 5 * 60 * 1000;
export const AI_RATE_LIMIT_MESSAGE =
  "Too many AI posts, try again in a few minutes. (Limit: 10 per 5 minutes in a project.)";

export interface TeamChatMessageRow {
  id: string;
  idea_id: string;
  author_id: string;
  body: string;
  posted_via: Database["public"]["Tables"]["team_chat_messages"]["Row"]["posted_via"];
  mentions: string[];
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
  session_tool: SessionTool | null;
  reply_to_message_id: string | null;
  /** Checked pictures (see pictures.ts parsePictures); absent on rows read without the column. */
  pictures?: Json;
}

export const TEAM_CHAT_COLUMNS =
  "id, idea_id, author_id, body, posted_via, mentions, edited_at, deleted_at, created_at, session_tool, reply_to_message_id, pictures";

const ROSTER_COLUMNS = "id, full_name, is_bot, notification_preferences";

/** The people and agents who are on a project's team (owner, collaborators, project agents). */
export async function fetchChatRoster(client: Client, ideaId: string): Promise<ChatRosterMember[]> {
  const [idea, collabs, agents] = await Promise.all([
    client.from("ideas").select("author_id").eq("id", ideaId).maybeSingle(),
    client.from("collaborators").select("user_id").eq("idea_id", ideaId),
    client.from("idea_agents").select("bot_id").eq("idea_id", ideaId),
  ]);
  const err = idea.error ?? collabs.error ?? agents.error;
  if (err) {
    logger.error("Could not read the project team", { error: err.message });
    throw new Error("Could not send the message. Try again.");
  }
  if (!idea.data) throw new Error("Project not found");
  const ids = new Set<string>([idea.data.author_id]);
  for (const c of collabs.data ?? []) ids.add(c.user_id);
  for (const a of agents.data ?? []) ids.add(a.bot_id);
  const { data: users, error } = await client.from("users").select(ROSTER_COLUMNS).in("id", [...ids]);
  if (error) {
    logger.error("Could not read the project team", { error: error.message });
    throw new Error("Could not send the message. Try again.");
  }
  return (users ?? []) as ChatRosterMember[];
}

/** Is this user on the project's team? Checked in code because the local agent connection skips row rules. */
export async function isChatTeamMember(client: Client, ideaId: string, userId: string): Promise<boolean> {
  const [idea, collab, agent] = await Promise.all([
    client.from("ideas").select("id").eq("id", ideaId).eq("author_id", userId).maybeSingle(),
    client.from("collaborators").select("id").eq("idea_id", ideaId).eq("user_id", userId).maybeSingle(),
    client.from("idea_agents").select("id").eq("idea_id", ideaId).eq("bot_id", userId).maybeSingle(),
  ]);
  return !!(idea.data || collab.data || agent.data);
}

/** How many AI posts this author made in this project in the limit window. Throws a message fit to show. */
export async function aiPostsInWindow(client: Client, ideaId: string, authorId: string): Promise<number> {
  const since = new Date(Date.now() - AI_POST_WINDOW_MS).toISOString();
  const { count, error } = await client
    .from("team_chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("idea_id", ideaId)
    .eq("author_id", authorId)
    .in("posted_via", ["ai_session", "agent"])
    .gte("created_at", since);
  if (error) {
    logger.error("Could not check the AI post limit", { error: error.message });
    throw new Error("Could not send the message. Try again.");
  }
  return count ?? 0;
}

export interface PostTeamChatInput {
  ideaId: string;
  /** Who the message is from (a person, or an agent's user id). */
  authorId: string;
  /** Who is making the call. Must be on the team. Defaults to authorId. */
  callerId?: string;
  body: string;
  /**
   * Pictures already checked by the server (verifyChatPictures): path inside the author's folder,
   * with the size and kind read from storage. Never pass what a browser sent.
   */
  pictures?: ChatPicture[];
  postedVia: TeamChatPostedVia;
  /**
   * Optional message id, chosen by the caller before posting. A repeat with the same id is a
   * harmless no-op (the existing message comes back), which is how an outside app's repeated
   * incoming call posts once.
   */
  id?: string;
  /** The message this one replies to (same project; the database refuses another project's). */
  replyToMessageId?: string | null;
  /**
   * A session whose proof the SERVER has already checked. Never pass a value from a browser.
   * Sets the visible tool name (session_tool) and records the session id privately.
   */
  session?: { tool: SessionTool; sid: string; userId: string };
  /**
   * A server-only (service role) client, passed only by server code that has verified `session`.
   * The browser rule refuses `session_tool` and signed-in users cannot touch the private session
   * table, so a named post is written through this client. Without it the post goes up unnamed.
   */
  serverClient?: Client;
}

export interface PostTeamChatResult {
  message: TeamChatMessageRow;
  mentionedCount: number;
  /** True when the message posted but a mention notification could not be created. */
  notifyFailed: boolean;
}

export async function postTeamChatMessage(client: Client, input: PostTeamChatInput): Promise<PostTeamChatResult> {
  const pictures = input.pictures ?? [];
  if (pictures.length > MAX_PICTURES) throw new Error(`You can send up to ${MAX_PICTURES} pictures in one message`);
  const parsed = checkBodyWithPictures(input.body, pictures.length);
  if (!parsed.ok) throw new Error(parsed.error);
  const body = parsed.body;

  const callerId = input.callerId ?? input.authorId;
  if (!(await isChatTeamMember(client, input.ideaId, callerId))) {
    throw new Error("Only the project team can use this chat");
  }

  // The AI limit is for AI posts only: a person replying from an outside app is not one.
  if (input.postedVia === "ai_session" || input.postedVia === "agent") {
    const count = await aiPostsInWindow(client, input.ideaId, input.authorId);
    if (count >= AI_POST_LIMIT) throw new Error(AI_RATE_LIMIT_MESSAGE);
  }

  const roster = await fetchChatRoster(client, input.ideaId);
  const mentioned = extractMentions(body, roster).filter((id) => id !== input.authorId);

  const baseRow = {
    idea_id: input.ideaId,
    author_id: input.authorId,
    body,
    posted_via: input.postedVia,
    mentions: mentioned,
    ...(pictures.length > 0 ? { pictures: pictures as unknown as Json } : {}),
    ...(input.replyToMessageId ? { reply_to_message_id: input.replyToMessageId } : {}),
  };
  // The server-only insert skips row rules, so do here everything the browser rule checks:
  // the caller is on the team (checked above), posted_via is ai_session, the author is the
  // caller, and the session belongs to the caller. Anything else posts unnamed through the
  // caller's own client.
  const serverMayName =
    !!input.serverClient &&
    !!input.session &&
    input.postedVia === "ai_session" &&
    input.authorId === callerId &&
    input.session.userId === callerId;

  // One id for every attempt: a reply lost after a save can then never become a second row.
  const callerChoseId = !!input.id;
  const messageId = input.id ?? randomUUID();
  const row = { ...baseRow, id: messageId };

  type Insert = { data: unknown; error: { code?: string; message: string } | null };
  let inserted: Insert | null = null;
  if (serverMayName) {
    // The name goes in with the row, so the phone copy and live updates never see it unnamed.
    const named: Insert = await input.serverClient!
      .from("team_chat_messages")
      .insert({ ...row, session_tool: input.session!.tool })
      .select(TEAM_CHAT_COLUMNS)
      .single();
    if ((!named.error && named.data) || named.error?.code === "23505") inserted = named;
    else logger.error("Named post failed, posting unnamed", { error: named.error?.message });
  }
  if (!inserted) {
    // Same id as above. If the first attempt did save (its reply was lost), this hits 23505.
    inserted = await client.from("team_chat_messages").insert(row).select(TEAM_CHAT_COLUMNS).single();
  }
  let message = inserted.data as TeamChatMessageRow | null;
  const error = inserted.error;
  if (error?.code === "23505") {
    const { data: existing } = await client
      .from("team_chat_messages")
      .select(TEAM_CHAT_COLUMNS)
      .eq("id", messageId)
      .eq("idea_id", input.ideaId)
      .maybeSingle();
    if (existing && callerChoseId) {
      // The same caller-chosen id again: it already posted, so hand back that message and do nothing more.
      return { message: existing as TeamChatMessageRow, mentionedCount: 0, notifyFailed: false };
    }
    // Our own first attempt saved but its reply was lost: carry on as a normal success.
    if (existing) message = existing as TeamChatMessageRow;
  }
  if (!message) {
    logger.error("Could not send the message", { error: error?.message ?? "no row returned" });
    throw new Error("Could not send the message. Try again.");
  }

  // Which session wrote it, kept server-side only (live updates publish the messages table).
  // Losing this record costs only a later reply-to-session feature, so the post stays.
  if (input.session && input.serverClient && input.session.userId === callerId) {
    const { error: sessError } = await input.serverClient
      .from("team_chat_message_sessions")
      .insert({ message_id: message.id, sid: input.session.sid, user_id: input.session.userId });
    if (sessError) {
      logger.error("Failed to record the posting session", { error: sessError.message, messageId: message.id });
    } else if (message.posted_via === "ai_session") {
      await hurryTelegramAnswer(input.serverClient, message, callerId);
    }
  }

  // Only people (and agents) on the team, never the author, and not anyone who
  // switched team chat mentions off. Agents have no preferences, so they always get theirs.
  const targets = mentioned.filter((id) => {
    const m = roster.find((r) => r.id === id);
    return !!m && m.notification_preferences?.team_chat_mentions !== false;
  });
  let notifyFailed = false;
  if (targets.length > 0) {
    const { error: notifError } = await client.from("notifications").insert(
      targets.map((userId) => ({
        user_id: userId,
        actor_id: input.authorId,
        type: "team_chat_mention" as const,
        idea_id: input.ideaId,
        team_chat_message_id: message.id,
      }))
    );
    if (notifError) {
      notifyFailed = true;
      logger.error("Failed to create team chat mention notifications", {
        error: notifError.message,
        ideaId: input.ideaId,
        messageId: message.id,
      });
    }
  }

  return { message: message as TeamChatMessageRow, mentionedCount: targets.length, notifyFailed };
}
