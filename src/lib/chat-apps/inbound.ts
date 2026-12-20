import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import { postTeamChatMessage, fetchChatRoster } from "@/lib/team-chat/post";
import { TEAM_CHAT_MAX_LENGTH, extractToolMentions, extractMentions } from "@/lib/team-chat/validate";
import { routeChatToSessions, listSessionsForChat, choiceLabels, cancelHandover, type RoutedHandover } from "@/lib/team-chat/handover";
import { handoverStatusText } from "@/lib/team-chat/handover-status";
import { SESSION_TOOL_NAMES } from "@/lib/team-chat/session-label";
import { helperCanTakeChatHandover } from "@/lib/terminal/helper-version";
import { nudgeSessionForChat } from "@/lib/terminal/chat-nudge";
import { callTelegram } from "./telegram/api";
import { findPicture, parseRefs, saveTelegramPictures, type TgPictureFields, type TgPictureRef } from "./telegram/inbound-pictures";
import { formatPictureCount, MAX_PICTURES } from "@/lib/team-chat/pictures";
import { escapeHtml, cutText } from "./telegram/format";
import { siteUrl } from "./telegram/config";
import { disconnectApp } from "./disconnect";
import { hashConnectCode, looksLikeConnectCode } from "./codes";
import { ensureTelegramRegistered } from "./telegram/register";
import { buildEntries, filterEntries, pickKeyboard, listText, questionText, placeholderFor, type PickEntry } from "./team-picker";

type Client = SupabaseClient<Database>;
type Caller = typeof callTelegram;

export interface TelegramUpdate {
  update_id: number;
  message?: TgMessage;
  edited_message?: TgMessage;
  my_chat_member?: { chat: { id: number; type: string }; from: TgUser; new_chat_member?: { status?: string } };
  callback_query?: {
    id: string;
    from: TgUser;
    message?: { message_id: number; chat: { id: number; type: string } };
    data?: string;
  };
}
interface TgUser { id: number; is_bot?: boolean; username?: string; first_name?: string; last_name?: string }
interface TgMessage extends TgPictureFields {
  message_id: number;
  from?: TgUser;
  chat: { id: number; type: string };
  text?: string;
  reply_to_message?: { message_id: number };
}

/**
 * Our own database failed. The webhook answers 500 so Telegram sends the same update again,
 * instead of treating a failed read as "no".
 */
export class RetryUpdate extends Error {
  constructor(what: string) {
    super(`database problem: ${what}`);
    this.name = "RetryUpdate";
  }
}

const PAGE_SIZE = 8;
const RATE_LIMIT_PER_MINUTE = 20;

export const MSG = {
  notConnected: "Open Chat or Settings on VibeCodes to connect.",
  textOnly: "Only text and pictures can go to the chat for now, so this was not posted.",
  tooBig:
    "This picture is over 20 MB, the most Telegram lets the bot fetch, so it was not posted. Send it as a photo rather than a file and Telegram will shrink it.",
  notOnTeam: "You're no longer on that project's team, so this was not posted.",
  edited: "Changes made here don't reach the chat. Edit it on VibeCodes.",
  stopped:
    "You're disconnected. You won't get any more chat messages here. Your project switches are kept for next time. To connect again, open Chat or Settings on VibeCodes.",
  tooLong: `That's over the ${TEAM_CHAT_MAX_LENGTH.toLocaleString("en-GB")}-character limit for one chat message, so it was not posted. Please shorten it and send it again.`,
  noProjects: "You're not on a project's team yet, so there's nowhere to post this.",
  allOff: "All your projects are switched off for Telegram, so this was not posted. Switch one on in Settings on VibeCodes.",
  badCode: "That link has run out or was already used. Open Chat or Settings on VibeCodes to get a new one.",
  otherAccount:
    "This Telegram account is already connected to a different VibeCodes account. Send /stop here first, then try again.",
  otherTelegram:
    "Your VibeCodes account is already connected to a different Telegram account. Disconnect that one in Settings on VibeCodes first, then try again.",
  stopFailed: "Something went wrong, so you're still connected. Please send /stop again.",
  slowDown: "You're sending messages too fast, so this was not posted. Please slow down and try again in a minute.",
  // The sessions sentence is added only for someone with an open session on a recent Mac app (see helpText).
  help: (withSessions = false) =>
    `This bot sends you the chat of each project you've switched on in Settings on VibeCodes. Reply to a message and your words go to that project's chat. Type /team to pick who a message is for.${withSessions ? " Add @Claude, @Codex or @Antigravity to also pass it to your open session. On a project where you're the only person, a plain message goes to your open session too." : ""}\n\nSend /stop to disconnect. How we handle your data: ${siteUrl()}/privacy`,
  failed: "Something went wrong and this was not posted. Please try again.",
  questionExpired: "That question has run out, so this was not posted. Send /team to pick again.",
  memberGone: (mention: string) => `${mention} is no longer on that project's team, so this was not posted.`,
  nobody: (q: string) => `Nobody called "${q}" on your switched-on projects.`,
  stale: "That one has already been handled or has run out.",
};

/**
 * Whether this Telegram user has an open session on a Mac app recent enough to take a message
 * (the same version test as everywhere else). Only then does the help text mention sessions, so it
 * never promises something that cannot work for them. Any trouble reading counts as no.
 */
async function canPassToSessions(db: Client, tgId: number): Promise<boolean> {
  try {
    const link = await findLink(db, tgId);
    if (!link) return false;
    const { data } = await db
      .from("terminal_sessions")
      .select("chat_app_version")
      .eq("user_id", link.user_id)
      .eq("status", "active")
      .gt("expires_at", new Date().toISOString())
      .limit(50);
    return ((data ?? []) as { chat_app_version: string | null }[]).some((r) => helperCanTakeChatHandover(r.chat_app_version));
  } catch {
    return false;
  }
}

const displayName = (u: TgUser) => [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || null;

const isDup = (e: { code?: string } | null) => e?.code === "23505";

async function send(call: Caller, chatId: number | string, text: string, extra: Record<string, unknown> = {}) {
  return call("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
}

async function findLink(db: Client, tgId: number) {
  const { data, error } = await db
    .from("chat_app_links")
    .select("user_id, external_id, blocked_at")
    .eq("app", "telegram")
    .eq("external_id", String(tgId))
    .maybeSingle();
  // A failed read is not "not connected": ask Telegram to send it again.
  if (error) throw new RetryUpdate("reading the link");
  return data;
}

/** Anyone who can message the bot has not blocked it, so a "blocked" mark clears itself. */
async function clearBlocked(db: Client, link: { user_id: string; blocked_at: string | null } | null) {
  if (link?.blocked_at) {
    const { error } = await db.from("chat_app_links").update({ blocked_at: null }).eq("user_id", link.user_id).eq("app", "telegram");
    if (error) logger.warn("could not clear blocked mark", { error: error.message });
  }
}

async function stop(db: Client, call: Caller, chatId: number, tgId: number) {
  const link = await findLink(db, tgId);
  if (link) {
    const res = await disconnectApp(db, link.user_id, "telegram");
    if (!res.ok) return void (await send(call, chatId, MSG.stopFailed));
  }
  await send(call, chatId, MSG.stopped);
}

/** The person blocked or unblocked the bot. Only private chats; only for people who are connected. */
async function handleMyChatMember(db: Client, mcm: NonNullable<TelegramUpdate["my_chat_member"]>) {
  if (mcm.chat.type !== "private") return;
  const status = mcm.new_chat_member?.status;
  if (status !== "kicked" && status !== "member") return;
  const link = await findLink(db, mcm.from.id);
  if (!link) return;
  if (status === "member" && !link.blocked_at) return;
  const { error } = await db
    .from("chat_app_links")
    .update({ blocked_at: status === "kicked" ? new Date().toISOString() : null })
    .eq("user_id", link.user_id)
    .eq("app", "telegram");
  if (error) throw new RetryUpdate("saving the blocked mark");
}

async function handleStart(db: Client, call: Caller, m: TgMessage, arg: string) {
  const from = m.from!;
  if (!looksLikeConnectCode(arg)) {
    const link = await findLink(db, from.id);
    await clearBlocked(db, link);
    return void (await send(call, m.chat.id, link ? "You're already connected." : MSG.notConnected));
  }
  const { data, error } = await db.rpc("consume_chat_app_code", {
    p_app: "telegram",
    p_code_hash: hashConnectCode(arg),
    p_external_id: String(from.id),
    p_username: from.username ?? null,
    p_display_name: displayName(from),
  });
  if (error) {
    logger.error("consume_chat_app_code failed", { error: error.message });
    return void (await send(call, m.chat.id, MSG.failed));
  }
  const row = (data ?? [])[0];
  if (!row || row.outcome === "invalid") return void (await send(call, m.chat.id, MSG.badCode));
  if (row.outcome === "already_linked") return void (await send(call, m.chat.id, MSG.otherAccount));
  if (row.outcome === "other_connected") return void (await send(call, m.chat.id, MSG.otherTelegram));
  const { data: user } = await db.from("users").select("full_name").eq("id", row.owner_id!).maybeSingle();
  const name = escapeHtml(user?.full_name?.trim() || "your account");
  // The connection is already made, so a failed read must not ask Telegram to retry: send the neutral line.
  let projects: { title: string; on: boolean }[] | null = null;
  try {
    projects = await myProjects(db, row.owner_id!);
  } catch (e) {
    logger.warn("welcome: could not read projects", { error: e instanceof Error ? e.message : "unknown" });
  }
  await send(
    call,
    m.chat.id,
    `You're connected as <b>${name}</b> on VibeCodes.\n\n${welcomeMiddle(projects)} To answer, reply to a message and your words appear in that project's chat for the whole team.\n\nTelegram keeps its own copy of what's sent here. Send /stop at any time to disconnect.`,
    { reply_markup: { inline_keyboard: [[{ text: "Not you? Disconnect", callback_data: "d" }]] } }
  );
}

/** The welcome's middle paragraph, from the person's projects (null when the list could not be read). */
export function welcomeMiddle(projects: { title: string; on: boolean }[] | null): string {
  if (!projects) return "Chat messages from the projects you've switched on will arrive here.";
  if (projects.length === 0) {
    return "Nothing will arrive here yet, because you're not on any projects. When you are, switch them on in Settings on VibeCodes.";
  }
  const on = projects.filter((p) => p.on);
  if (on.length === 0) {
    return "Nothing will arrive here yet, because all your projects are switched off. To choose the ones you want, open Settings on VibeCodes.";
  }
  if (on.length === 1) {
    const first = `Chat messages from <b>${escapeHtml(on[0].title)}</b> will arrive here.`;
    return projects.length === 1 ? first : `${first} Your other projects are switched off. To switch one on, open Settings on VibeCodes.`;
  }
  return `Chat messages from the ${on.length} projects you've switched on will arrive here. To change them, open Settings on VibeCodes.`;
}

/** Every project the person is on. `on` is false when they switched it off for Telegram. */
async function myProjects(db: Client, userId: string) {
  const [{ data: own, error: e1 }, { data: collab, error: e2 }, { data: mutes, error: e3 }] = await Promise.all([
    db.from("ideas").select("id, title").eq("author_id", userId),
    db.from("collaborators").select("idea_id, ideas(id, title)").eq("user_id", userId),
    db.from("chat_app_mutes").select("idea_id").eq("user_id", userId).eq("app", "telegram"),
  ]);
  if (e1 || e2 || e3) throw new RetryUpdate("reading projects");
  const map = new Map<string, string>();
  for (const i of own ?? []) map.set(i.id, i.title);
  for (const c of (collab ?? []) as unknown as { ideas: { id: string; title: string } | null }[]) {
    if (c.ideas) map.set(c.ideas.id, c.ideas.title);
  }
  const off = new Set((mutes ?? []).map((m) => m.idea_id));
  return [...map].map(([id, title]) => ({ id, title, on: !off.has(id) })).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

async function postTo(
  db: Client,
  call: Caller,
  chatId: number,
  userId: string,
  ideaId: string,
  body: string,
  messageId: string,
  replyToMessageId: string | null = null,
  isReply = false,
  refs: TgPictureRef[] = [],
  handOver = true,
  chosenSid: string | null = null,
) {
  try {
    const pictures = refs.length ? await saveTelegramPictures(db, call, ideaId, userId, refs.slice(0, MAX_PICTURES)) : [];
    try {
      await postTeamChatMessage(db, { ideaId, authorId: userId, body, postedVia: "telegram", id: messageId, ...(pictures.length ? { pictures } : {}), ...(replyToMessageId ? { replyToMessageId } : {}) });
    } catch (e) {
      if (pictures.length) await db.storage.from("team-chat-pictures").remove(pictures.map((p) => p.path));
      throw e;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Only the project team")) await send(call, chatId, MSG.notOnTeam);
    else {
      logger.error("telegram inbound post failed", { error: msg });
      await send(call, chatId, MSG.failed);
    }
    return false;
  }
  // Passing on is best-effort and never undoes the saved message.
  if (!handOver) return true;
  try {
    await passOn(db, call, chatId, userId, ideaId, body, messageId, replyToMessageId, isReply, chosenSid);
  } catch (e) {
    logger.error("telegram pass-on failed", { error: e instanceof Error ? e.message : "unknown" });
  }
  return true;
}

/**
 * Posts what came in. Pictures become one chat message each (an album is several messages), the
 * words on the first; only the first is handed to the sender's sessions. Returns how many were posted.
 */
async function postEach(
  db: Client,
  call: Caller,
  chatId: number,
  userId: string,
  ideaId: string,
  body: string,
  firstId: string,
  replyToMessageId: string | null,
  isReply: boolean,
  refs: TgPictureRef[],
  chosenSid: string | null = null,
): Promise<number> {
  if (refs.length === 0) return (await postTo(db, call, chatId, userId, ideaId, body, firstId, replyToMessageId, isReply, [], true, chosenSid)) ? 1 : 0;
  let done = 0;
  for (const [i, ref] of refs.slice(0, MAX_PICTURES).entries()) {
    const first = i === 0;
    const ok = await postTo(db, call, chatId, userId, ideaId, first ? body : "", first ? firstId : crypto.randomUUID(), first ? replyToMessageId : null, first ? isReply : false, [ref], first, chosenSid);
    if (ok) done++;
  }
  return done;
}

const QUIET = { disable_notification: true };

/** Hands a posted Telegram message to the person's own sessions and says what happened, quietly. */
async function passOn(db: Client, call: Caller, chatId: number, userId: string, ideaId: string, body: string, messageId: string, replyToMessageId: string | null, isReply: boolean, chosenSid: string | null = null) {
  const roster = await fetchChatRoster(db, ideaId);
  const tools = extractToolMentions(body, roster);
  // A plain message (no @tool, not a reply of any kind, no AI agent mentioned) may still go to the
  // sender's own session when they are the only person on the project; the router counts the team.
  const agentIds = new Set(roster.filter((r) => r.is_bot).map((r) => r.id));
  const plain = tools.length === 0 && !replyToMessageId && !isReply && !extractMentions(body, roster).some((id) => agentIds.has(id));
  if (tools.length === 0 && !replyToMessageId && !plain) return;
  const routed = await routeChatToSessions(db, {
    messageId,
    ideaId,
    ownerId: userId,
    authorId: userId,
    postedVia: "telegram",
    body,
    tools,
    replyToMessageId,
    plainTelegram: plain,
    ...(chosenSid ? { chosenSid } : {}),
  });
  for (const h of routed) {
    if (!h.id) continue;
    const out = h.state === "choose" ? await askWhich(call, chatId, h) : await send(call, chatId, escapeHtml(statusOf(h)), QUIET);
    const mid = out.kind === "ok" ? (out.result as { message_id?: number })?.message_id : undefined;
    await db
      .from("team_chat_handovers")
      .update(h.state === "choose" ? { tg_chat_id: String(chatId), tg_question_message_id: mid != null ? String(mid) : null } : { tg_chat_id: String(chatId), tg_status_message_id: mid != null ? String(mid) : null })
      .eq("id", h.id);
  }
}

function statusOf(h: RoutedHandover): string {
  return handoverStatusText({ state: h.state === "choose" ? "choosing" : h.state, tool: h.tool, anyTool: h.anyTool, label: h.label, reason: h.reason });
}

function askWhich(call: Caller, chatId: number, h: RoutedHandover) {
  const rows = (h.options ?? []).map((o) => [{ text: cutText(o.label.replace(/^(\S+) on /, "$1 · "), 60), callback_data: `s:${h.id}:${o.sid.slice(0, 8)}` }]);
  rows.push([{ text: "Don't pass it on", callback_data: `n:${h.id}` }]);
  return send(call, chatId, escapeHtml(statusOf(h)), { ...QUIET, reply_markup: { inline_keyboard: rows } });
}

/** The two buttons under a "which one?" question. A stale or repeated press only gets the pop-up. */
async function handlePassOnPress(db: Client, call: Caller, cq: NonNullable<TelegramUpdate["callback_query"]>, userId: string, kind: "s" | "n", handoverId: string, prefix: string | undefined) {
  const chatId = cq.message!.chat.id;
  const stale = () => call("answerCallbackQuery", { callback_query_id: cq.id, text: "That one has already been handled or has run out." });
  const { data: h, error } = await db
    .from("team_chat_handovers")
    .select("id, idea_id, tool, any_tool, state, expires_at")
    .eq("id", handoverId)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new RetryUpdate("reading the question");
  if (!h || h.state !== "choosing" || Date.parse(h.expires_at) <= Date.now()) return void (await stale());
  const edit = (text: string) => call("editMessageText", { chat_id: chatId, message_id: cq.message!.message_id, text: escapeHtml(text), parse_mode: "HTML" });
  if (kind === "n") {
    if (!(await cancelHandover(db, handoverId, userId))) return void (await stale());
    await call("answerCallbackQuery", { callback_query_id: cq.id });
    await db.from("team_chat_handovers").update({ tg_question_message_id: null }).eq("id", handoverId);
    return void (await edit("Not passed on. It is still in the project's chat."));
  }
  // The buttons were drawn from the sessions then offered. One that has closed since (or is busy) still
  // takes the message: it waits for the person to resume it, so a late press never loses it.
  const { choosable } = await listSessionsForChat(db, userId, h.idea_id);
  // A plain Telegram message lists every session; a named tool lists that tool's sessions.
  const ofTool = h.any_tool ? choosable : choosable.filter((r) => r.tool === h.tool);
  const hits = ofTool.filter((r) => r.sid.startsWith(prefix ?? "\0"));
  if (hits.length !== 1) return void (await stale());
  const label = choiceLabels(ofTool).find((l) => l.sid === hits[0].sid)?.label ?? "";
  const { data: ok, error: rpcErr } = await db.rpc("choose_team_chat_handover", { p_id: handoverId, p_owner: userId, p_sid: hits[0].sid, p_label: label });
  if (rpcErr) throw new RetryUpdate("choosing the session");
  if (!ok) return void (await stale());
  await call("answerCallbackQuery", { callback_query_id: cq.id });
  // The question message becomes the status line, edited again as the message moves on.
  await db
    .from("team_chat_handovers")
    .update({ tg_question_message_id: null, tg_status_message_id: String(cq.message!.message_id), tg_chat_id: String(chatId) })
    .eq("id", handoverId);
  if (hits[0].closed) {
    await edit(handoverStatusText({ state: "waiting", reason: "closed", tool: hits[0].tool, label, expiresAt: h.expires_at }));
    return;
  }
  await edit(handoverStatusText({ state: "handing", tool: hits[0].tool, label }));
  await nudgeSessionForChat(userId, hits[0].sid);
}

/**
 * Brings the quiet status lines up to date: a passed, refused, cancelled or expired hand-over
 * edits its message once, and a question nobody answered in 24 hours says so.
 */
export async function syncHandoverMessages(db: Client, call: Caller = callTelegram): Promise<void> {
  const { data, error } = await db
    .from("team_chat_handovers")
    .select("id, tool, any_tool, state, label:target_label, reason, passed_at, tg_chat_id, tg_question_message_id, tg_status_message_id")
    .not("tg_chat_id", "is", null)
    .or("tg_question_message_id.not.is.null,tg_status_message_id.not.is.null")
    .in("state", ["passed", "unsure", "cancelled", "expired", "refused"])
    .limit(50);
  if (error) return void logger.error("handover message sync failed", { error: error.message });
  await syncWaitingReasons(db, call);
  for (const h of data ?? []) {
    const tool = h.tool as keyof typeof SESSION_TOOL_NAMES;
    const question = h.tg_question_message_id;
    const messageId = question ?? h.tg_status_message_id;
    if (!messageId || !h.tg_chat_id) continue;
    const text =
      question && h.state === "expired"
        ? `Not passed on, because you didn't choose ${h.any_tool ? "a session" : `a ${SESSION_TOOL_NAMES[tool]}`} within 24 hours. Send it again if you still need it.`
        : handoverStatusText({ state: h.state, tool, anyTool: h.any_tool, label: h.label, reason: h.reason, passedAt: h.passed_at });
    const out = await call("editMessageText", { chat_id: h.tg_chat_id, message_id: Number(messageId), text: escapeHtml(text), parse_mode: "HTML" });
    // Done, or the message is gone: either way do not try again.
    if (out.kind === "ok" || (out.kind === "failed" && out.code === 400) || out.kind === "blocked") {
      await db.from("team_chat_handovers").update({ tg_question_message_id: null, tg_status_message_id: null }).eq("id", h.id);
    }
  }
}

/** A page of project buttons: 8 at a time with Back and More, and "Don't send it" on every page. */
function projectKeyboard(inboundId: string, projects: { id: string; title: string }[], page: number, kinds = { pick: "p", page: "m" }) {
  const pages = Math.max(1, Math.ceil(projects.length / PAGE_SIZE));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const rows = projects
    .slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE)
    .map((p) => [{ text: cutText(p.title, 60), callback_data: `${kinds.pick}:${inboundId}:${p.id.slice(0, 8)}` }]);
  const nav: { text: string; callback_data: string }[] = [];
  if (at > 0) nav.push({ text: "Back", callback_data: `${kinds.page}:${inboundId}:${at - 1}` });
  if (at < pages - 1) nav.push({ text: "More", callback_data: `${kinds.page}:${inboundId}:${at + 1}` });
  if (nav.length) rows.push(nav);
  rows.push([{ text: "Don't send it", callback_data: `x:${inboundId}` }]);
  return rows;
}

/**
 * At most 20 incoming posts a minute per person (button presses count; an album counts once). The 21st gets one polite
 * reply and is not posted; anything after that is quietly dropped. Returns true when refused.
 */
async function overLimit(db: Client, call: Caller, chatId: number, userId: string, inboundId: string | null, press?: () => Promise<unknown>) {
  const since = new Date(Date.now() - 60_000).toISOString();
  const { data, error } = await db
    .from("chat_app_inbound")
    .select("id")
    .eq("app", "telegram")
    .eq("user_id", userId)
    .gte("created_at", since)
    // An album counts as one post: only its leader is counted, not each later picture.
    .or("media_group_id.is.null,album_leader.eq.true")
    .limit(RATE_LIMIT_PER_MINUTE + 2);
  if (error) throw new RetryUpdate("counting recent messages");
  const n = data?.length ?? 0;
  if (n <= RATE_LIMIT_PER_MINUTE) return false;
  if (inboundId) await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", inboundId);
  if (n === RATE_LIMIT_PER_MINUTE + 1) await send(call, chatId, MSG.slowDown);
  await press?.();
  return true;
}

const postedLine = (title: string, pictureCount: number, forName?: string) =>
  `Posted to <b>${escapeHtml(title)}</b>${forName ? ` for ${escapeHtml(forName)}` : ""}${pictureCount ? `, with ${formatPictureCount(pictureCount)}` : ""}.`;

/**
 * A later picture of an album (Telegram sends each as its own update, sometimes at the same moment).
 * The album's leader row is the one that was inserted first; this adds the picture to it in one
 * database step while it is still collecting, or posts it to the same project when the leader has
 * already been posted. Nothing here reads a list and writes it back.
 */
async function followAlbum(db: Client, call: Caller, update: TelegramUpdate, m: TgMessage, userId: string, ref: TgPictureRef) {
  const groupId = m.media_group_id!;
  const { error: insErr } = await db
    .from("chat_app_inbound")
    .insert({ app: "telegram", update_id: update.update_id, user_id: userId, media_group_id: groupId, state: "received" });
  if (insErr) {
    if (!isDup(insErr)) throw new RetryUpdate("saving the album picture");
    // The same update again: only carry on if the first try never finished.
    const { data: prev, error: prevErr } = await db.from("chat_app_inbound").select("state, user_id").eq("app", "telegram").eq("update_id", update.update_id).maybeSingle();
    if (prevErr) throw new RetryUpdate("reading the earlier try");
    if (!prev || prev.state !== "received" || prev.user_id !== userId) return;
  }
  const finish = async (state: "posted" | "refused") => {
    const { error } = await db.from("chat_app_inbound").update({ state }).eq("app", "telegram").eq("update_id", update.update_id);
    if (error) logger.warn("chat_app_inbound album row not closed", { error: error.message });
  };
  const { data: leader, error: lErr } = await db
    .from("chat_app_inbound")
    .select("id, state, idea_id")
    .eq("app", "telegram")
    .eq("user_id", userId)
    .eq("media_group_id", groupId)
    .eq("album_leader", true)
    .maybeSingle();
  if (lErr || !leader) throw new RetryUpdate("finding the album");
  const { data: result, error: rpcErr } = await db.rpc("append_inbound_album_picture", { p_leader: leader.id, p_ref: ref as never, p_max: MAX_PICTURES });
  if (rpcErr) throw new RetryUpdate("adding to the album");
  if (result === "appended") return void (await finish("posted"));
  if (result === "full") return void (await finish("refused"));
  // The leader is no longer collecting: post this picture to wherever it went, as its own message.
  const { data: now, error: nErr } = await db.from("chat_app_inbound").select("state, idea_id").eq("id", leader.id).maybeSingle();
  if (nErr) throw new RetryUpdate("reading the album");
  if (now?.state === "posted" && now.idea_id) {
    const ok = await postTo(db, call, m.chat.id, userId, now.idea_id, "", crypto.randomUUID(), null, false, [ref], false);
    return void (await finish(ok ? "posted" : "refused"));
  }
  await finish("refused");
}

async function handleText(db: Client, call: Caller, update: TelegramUpdate, m: TgMessage, userId: string, ref: TgPictureRef | null = null) {
  const body = (m.text ?? m.caption ?? "").trim();
  if (body.length > TEAM_CHAT_MAX_LENGTH) return void (await send(call, m.chat.id, MSG.tooLong));

  // Same update again: do nothing twice, unless the first try stored it and never finished.
  let row: { id: string; chat_message_id: string } | null = null;
  const { data: inserted, error: insErr } = await db
    .from("chat_app_inbound")
    .insert({
      app: "telegram",
      update_id: update.update_id,
      user_id: userId,
      body,
      ...(ref ? { pictures: [ref] as never, ...(m.media_group_id ? { media_group_id: m.media_group_id, album_leader: true } : {}) } : {}),
    })
    .select("id, chat_message_id")
    .maybeSingle();
  if (insErr) {
    // Another picture of this album became its leader first: this one is a follower.
    if (ref && m.media_group_id && isDup(insErr) && insErr.message.includes("album_leader")) return await followAlbum(db, call, update, m, userId, ref);
    if (!isDup(insErr)) {
      logger.error("chat_app_inbound insert failed", { error: insErr.message });
      throw new RetryUpdate("saving the message");
    }
    const { data: prev, error: prevErr } = await db
      .from("chat_app_inbound")
      .select("id, chat_message_id, state, user_id, album_leader, media_group_id")
      .eq("app", "telegram")
      .eq("update_id", update.update_id)
      .maybeSingle();
    if (prevErr) throw new RetryUpdate("reading the earlier try");
    if (!prev || prev.state !== "received" || prev.user_id !== userId) return;
    // An earlier try of a follower picture: carry on as a follower.
    if (ref && prev.media_group_id && !prev.album_leader) return await followAlbum(db, call, update, m, userId, ref);
    row = prev;
  } else {
    row = inserted;
  }
  if (!row) return;

  if (await overLimit(db, call, m.chat.id, userId, row.id)) return;

  const projects = await myProjects(db, userId);
  let ideaId: string | null = null;
  let replyToMessageId: string | null = null;

  // A reply to the /team question gets the picked name in front, and is posted at once.
  if (m.reply_to_message && (await replyToQuestion(db, call, m, userId, row, body, projects))) return;

  if (m.reply_to_message) {
    const { data: orig } = await db
      .from("chat_app_deliveries")
      .select("idea_id, message_id")
      .eq("app", "telegram")
      .eq("user_id", userId)
      .eq("external_chat_id", String(m.chat.id))
      .or(`external_message_id.eq.${m.reply_to_message.message_id},external_message_ids.cs.{${m.reply_to_message.message_id}}`)
      .limit(1)
      .maybeSingle();
    if (orig) {
      if (!projects.some((p) => p.id === orig.idea_id)) {
        await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", row.id);
        return void (await send(call, m.chat.id, MSG.notOnTeam));
      }
      ideaId = orig.idea_id;
      replyToMessageId = orig.message_id;
    }
  }
  // A new message only goes to switched-on projects. A reply to a copy still goes to that copy's project.
  const choices = projects.filter((p) => p.on);
  // A reply we can't trace may be about another project, so ask unless there is only one it could be.
  if (!ideaId && choices.length === 1 && (!m.reply_to_message || projects.length === 1)) ideaId = choices[0].id;
  if (!ideaId && choices.length === 0) {
    await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", row.id);
    return void (await send(call, m.chat.id, projects.length ? MSG.allOff : MSG.noProjects));
  }

  if (ideaId) {
    // Take it in one step (an album's later pictures may be arriving): whatever was added up to now is posted.
    const { data: claimed, error: claimErr } = await db
      .from("chat_app_inbound")
      .update({ state: "posted", idea_id: ideaId })
      .eq("id", row.id)
      .eq("state", "received")
      .select("pictures")
      .maybeSingle();
    if (claimErr) throw new RetryUpdate("taking the message");
    if (!claimed) return;
    const refs = parseRefs(claimed.pictures);
    const done = await postEach(db, call, m.chat.id, userId, ideaId, body, row.chat_message_id, replyToMessageId, !!m.reply_to_message, refs);
    await db.from("chat_app_inbound").update({ state: done > 0 ? "posted" : "refused", body: null, ...(done > 0 ? {} : { pictures: [] as never }) }).eq("id", row.id);
    // With one project switched on there is no question to answer, so say where it went.
    if (done > 0 && !m.reply_to_message) {
      const title = projects.find((p) => p.id === ideaId)?.title ?? "";
      await send(call, m.chat.id, postedLine(title, refs.length));
    }
    return;
  }

  const out = await send(call, m.chat.id, "Which project is this for?", { reply_markup: { inline_keyboard: projectKeyboard(row.id, choices, 0) } });
  const prompt = out.kind === "ok" ? (out.result as { message_id?: number })?.message_id : undefined;
  await db
    .from("chat_app_inbound")
    .update({ state: "awaiting_project", prompt_message_id: prompt != null ? String(prompt) : null })
    .eq("id", row.id)
    .eq("state", "received");
}

async function handleCallback(db: Client, call: Caller, cq: NonNullable<TelegramUpdate["callback_query"]>, updateId: number) {
  const answer = (text?: string) => call("answerCallbackQuery", { callback_query_id: cq.id, ...(text ? { text } : {}) });
  const chatId = cq.message?.chat.id;
  if (!chatId || cq.message?.chat.type !== "private") return void (await answer());
  const data = cq.data ?? "";
  if (data === "d") {
    await answer();
    return void (await stop(db, call, chatId, cq.from.id));
  }
  const link = await findLink(db, cq.from.id);
  if (!link) {
    await answer();
    return void (await send(call, chatId, MSG.notConnected));
  }
  const [kind, inboundId, prefix] = data.split(":");
  if ((kind !== "p" && kind !== "x" && kind !== "m" && kind !== "s" && kind !== "n" && kind !== "w" && kind !== "v" && kind !== "t" && kind !== "k") || !/^[0-9a-f-]{36}$/.test(inboundId ?? "")) return void (await answer());
  const projects = await myProjects(db, link.user_id);

  // A button press counts as one incoming post. The marker row also keeps a repeat of the same press from counting twice.
  const { error: markErr } = await db
    .from("chat_app_inbound")
    .insert({ app: "telegram", update_id: updateId, user_id: link.user_id, state: "refused", prompt_message_id: "cb" });
  if (markErr && !isDup(markErr)) throw new RetryUpdate("saving the button press");
  if (!markErr && (await overLimit(db, call, chatId, link.user_id, null, () => answer()))) return;

  if (kind === "w" || kind === "v" || kind === "t" || kind === "k") return await handleTeamPress(db, call, cq, link.user_id, kind, inboundId, prefix, projects);
  if (kind === "s" || kind === "n") return await handlePassOnPress(db, call, cq, link.user_id, kind, inboundId, prefix);

  if (kind === "m") {
    const { data: waiting, error: wErr } = await db
      .from("chat_app_inbound")
      .select("id")
      .eq("id", inboundId)
      .eq("user_id", link.user_id)
      .eq("state", "awaiting_project")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (wErr) throw new RetryUpdate("reading the waiting message");
    if (!waiting) return void (await answer("That one has already been handled or has run out."));
    await answer();
    return void (await call("editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cq.message!.message_id,
      reply_markup: { inline_keyboard: projectKeyboard(inboundId, projects.filter((p) => p.on), Number(prefix) || 0) },
    }));
  }
  // Take the waiting message in one step: whoever flips the state first wins, a second press does nothing.
  // Taking it as posted (with its project) at once also tells an album's late pictures where to go.
  const chosen = kind === "p" ? projects.find((p) => p.id.startsWith(prefix ?? "\0")) : undefined;
  const { data: taken } = await db
    .from("chat_app_inbound")
    .update(kind === "x" ? { state: "cancelled" } : chosen ? { state: "posted", idea_id: chosen.id } : { state: "refused" })
    .eq("id", inboundId)
    .eq("user_id", link.user_id)
    .eq("state", "awaiting_project")
    .gt("expires_at", new Date().toISOString())
    .select("id, body, chat_message_id, prompt_message_id, pictures")
    .maybeSingle();
  if (!taken) {
    // "Don't send it" under a /team list is a picker row, not a waiting message.
    if (kind === "x") {
      const { data: picked } = await db
        .from("chat_app_inbound")
        .update({ state: "cancelled", body: null })
        .eq("id", inboundId)
        .eq("user_id", link.user_id)
        .in("state", ["picking", "awaiting_words"])
        .select("id")
        .maybeSingle();
      if (picked) {
        await answer();
        return void (await call("editMessageText", { chat_id: chatId, message_id: cq.message!.message_id, text: "Not sent.", parse_mode: "HTML" }));
      }
    }
    await answer(MSG.stale);
    return;
  }
  const editPrompt = (text: string) =>
    call("editMessageText", { chat_id: chatId, message_id: cq.message!.message_id, text, parse_mode: "HTML" });
  if (kind === "x") {
    await db.from("chat_app_inbound").update({ body: null }).eq("id", inboundId);
    await answer();
    return void (await editPrompt("Not sent."));
  }
  const project = chosen;
  const refs = parseRefs(taken.pictures);
  if (!project || (!taken.body && refs.length === 0)) {
    await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", inboundId);
    await answer();
    return void (await editPrompt(MSG.notOnTeam));
  }
  // One chat message for each picture, the words on the first.
  const done = await postEach(db, call, chatId, link.user_id, project.id, taken.body ?? "", taken.chat_message_id, null, false, refs);
  await db.from("chat_app_inbound").update({ state: done > 0 ? "posted" : "refused", idea_id: project.id, body: null }).eq("id", inboundId);
  await answer();
  if (done > 0) await editPrompt(postedLine(project.title, refs.length));
}

/** Says once per message that edits here do not reach the chat. */
async function handleEdit(db: Client, call: Caller, update: TelegramUpdate, m: TgMessage) {
  const link = await findLink(db, m.from!.id);
  if (!link) return;
  const key = `edit:${m.chat.id}:${m.message_id}`;
  const { data: seen, error } = await db
    .from("chat_app_inbound")
    .select("id")
    .eq("app", "telegram")
    .eq("user_id", link.user_id)
    .eq("prompt_message_id", key)
    .maybeSingle();
  if (error) throw new RetryUpdate("reading edit notes");
  if (seen) return;
  const { error: insErr } = await db
    .from("chat_app_inbound")
    .insert({ app: "telegram", update_id: update.update_id, user_id: link.user_id, state: "refused", prompt_message_id: key });
  if (insErr) {
    if (isDup(insErr)) return;
    throw new RetryUpdate("saving the edit note");
  }
  await send(call, m.chat.id, MSG.edited);
}

/**
 * Handles one incoming update from Telegram. Private chats only. Throws only RetryUpdate (our own
 * database failed: the webhook answers 500 so Telegram sends it again); anything else is logged.
 */
export async function handleTelegramUpdate(db: Client, update: TelegramUpdate, call: Caller = callTelegram): Promise<void> {
  try {
    // Keeps the bot's "/" menu up to date by itself: one small read when nothing has changed.
    await ensureTelegramRegistered(db, call).catch((e) => logger.warn("telegram registration check failed", { error: e instanceof Error ? e.message : "unknown" }));
    if (update.my_chat_member) return await handleMyChatMember(db, update.my_chat_member);
    if (update.callback_query) return await handleCallback(db, call, update.callback_query, update.update_id);
    const edited = update.edited_message;
    const m = update.message ?? edited;
    if (!m || !m.from || m.from.is_bot || m.chat.type !== "private") return;
    if (edited) return await handleEdit(db, call, update, edited);
    const text = m.text;
    if (text !== undefined) {
      const [cmd, arg = ""] = text.trim().split(/\s+/, 2);
      const command = cmd.split("@")[0].toLowerCase();
      if (command === "/start") return await handleStart(db, call, m, arg);
      if (command === "/stop") return await stop(db, call, m.chat.id, m.from.id);
      if (command === "/team") return await handleTeam(db, call, update, m, text.trim().replace(/^\S+\s*/, "").trim());
      // Any other command is not a message for the team.
      if (command.startsWith("/")) return void (await send(call, m.chat.id, MSG.help(await canPassToSessions(db, m.from.id))));
    }
    const link = await findLink(db, m.from.id);
    if (!link) return void (await send(call, m.chat.id, MSG.notConnected));
    await clearBlocked(db, link);
    const found = findPicture(m);
    if (found.kind === "too_big") return void (await send(call, m.chat.id, MSG.tooBig));
    if (found.kind === "picture") return await handleText(db, call, update, m, link.user_id, found.ref);
    if (text === undefined || text.trim() === "") return void (await send(call, m.chat.id, MSG.textOnly));
    await handleText(db, call, update, m, link.user_id);
  } catch (e) {
    if (e instanceof RetryUpdate) throw e;
    logger.error("telegram update failed", { error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * A waiting hand-over's line changes by itself when the reason changes (its session closed, its Mac
 * went quiet): edited once per change, and the message is kept so it can still become "Passed".
 */
async function syncWaitingReasons(db: Client, call: Caller): Promise<void> {
  const { data, error } = await db
    .from("team_chat_handovers")
    .select("id, tool, label:target_label, reason, expires_at, tg_shown_reason, tg_chat_id, tg_status_message_id")
    .eq("state", "waiting")
    .not("tg_chat_id", "is", null)
    .not("tg_status_message_id", "is", null)
    .limit(50);
  if (error) return void logger.error("waiting message sync failed", { error: error.message });
  for (const h of data ?? []) {
    if ((h.reason ?? "") === (h.tg_shown_reason ?? "")) continue;
    const tool = h.tool as keyof typeof SESSION_TOOL_NAMES;
    const text = handoverStatusText({ state: "waiting", tool, label: h.label, reason: h.reason, expiresAt: h.expires_at });
    const out = await call("editMessageText", { chat_id: h.tg_chat_id!, message_id: Number(h.tg_status_message_id), text: escapeHtml(text), parse_mode: "HTML" });
    // Shown (or the message is gone, or Telegram says it is unchanged): do not edit for this reason again.
    if (out.kind === "ok" || (out.kind === "failed" && out.code === 400) || out.kind === "blocked") {
      await db.from("team_chat_handovers").update({ tg_shown_reason: h.reason ?? "" }).eq("id", h.id);
    }
  }
}

// ------------------------------------------------------------------ /team: pick who a message is for

type Project = { id: string; title: string; on: boolean };

/** Every name on the person's switched-on projects (or just the one project given). A failed read of the team asks Telegram to retry. */
async function entriesFor(db: Client, userId: string, projects: Project[]) {
  try {
    const parts = await Promise.all(projects.map((p) => buildEntries(db, userId, p)));
    return { entries: parts.flatMap((p) => p.entries), outdated: parts.reduce((n, p) => n + p.outdated, 0) };
  } catch (e) {
    logger.error("team picker: could not read the team", { error: e instanceof Error ? e.message : "unknown" });
    throw new RetryUpdate("reading the team");
  }
}

/** The name list for one project, or for the matches of a short cut across projects. */
async function showList(
  db: Client,
  call: Caller,
  chatId: number,
  userId: string,
  rowId: string,
  projects: Project[],
  query: string,
  page: number,
  opts: { messageId?: number; prefix?: string } = {},
) {
  const { entries, outdated } = await entriesFor(db, userId, projects);
  const shown = query ? filterEntries(entries, query) : entries;
  const text = `${opts.prefix ? `${opts.prefix} ` : ""}${listText({ projectTitle: projects[0]?.title, query: query || undefined, count: shown.length, outdated })}`;
  const markup = { inline_keyboard: pickKeyboard(rowId, shown, page, projects.length > 1) };
  if (opts.messageId) return void (await call("editMessageText", { chat_id: chatId, message_id: opts.messageId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: markup }));
  await send(call, chatId, text, { reply_markup: markup });
}

/** Takes the row in one step: whoever flips it from "picking" first wins. */
async function takePick(db: Client, rowId: string, userId: string, e: PickEntry): Promise<boolean> {
  const { data, error } = await db
    .from("chat_app_inbound")
    .update({ state: "awaiting_words", idea_id: e.ideaId, mention: e.mention, chosen_sid: e.sid ?? null, body: null })
    .eq("id", rowId)
    .eq("user_id", userId)
    .eq("state", "picking")
    .gt("expires_at", new Date().toISOString())
    .select("id")
    .maybeSingle();
  if (error) throw new RetryUpdate("saving the pick");
  return !!data;
}

/** The question with the reply bar open; its message id is what a reply is matched to. */
async function askForWords(db: Client, call: Caller, chatId: number, rowId: string, e: PickEntry) {
  const out = await send(call, chatId, questionText(e), { reply_markup: { force_reply: true, input_field_placeholder: placeholderFor(e) } });
  const mid = out.kind === "ok" ? (out.result as { message_id?: number })?.message_id : undefined;
  if (mid != null) await db.from("chat_app_inbound").update({ prompt_message_id: String(mid) }).eq("id", rowId);
}

async function handleTeam(db: Client, call: Caller, update: TelegramUpdate, m: TgMessage, words: string) {
  const link = await findLink(db, m.from!.id);
  if (!link) return void (await send(call, m.chat.id, MSG.notConnected));
  await clearBlocked(db, link);
  const userId = link.user_id;
  const chatId = m.chat.id;
  const query = words.slice(0, 100);
  const { data: row, error } = await db
    .from("chat_app_inbound")
    .insert({ app: "telegram", update_id: update.update_id, user_id: userId, state: "picking", body: query || null })
    .select("id")
    .maybeSingle();
  if (error) {
    if (isDup(error)) return; // the same update again
    logger.error("chat_app_inbound insert failed", { error: error.message });
    throw new RetryUpdate("saving /team");
  }
  if (!row) return;
  if (await overLimit(db, call, chatId, userId, row.id)) return;

  const projects = await myProjects(db, userId);
  const on = projects.filter((p) => p.on);
  if (on.length === 0) {
    await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", row.id);
    return void (await send(call, chatId, projects.length ? MSG.allOff : MSG.noProjects));
  }

  let prefix: string | undefined;
  if (query) {
    const { entries } = await entriesFor(db, userId, on);
    const hits = filterEntries(entries, query);
    if (hits.length === 1) {
      if (await takePick(db, row.id, userId, hits[0])) await askForWords(db, call, chatId, row.id, hits[0]);
      return;
    }
    if (hits.length > 1) {
      if (on.length === 1) await db.from("chat_app_inbound").update({ idea_id: on[0].id }).eq("id", row.id);
      return await showList(db, call, chatId, userId, row.id, on, query, 0);
    }
    // Nobody matches: say so, then carry on as plain /team.
    prefix = MSG.nobody(escapeHtml(query));
    await db.from("chat_app_inbound").update({ body: null }).eq("id", row.id);
  }
  if (on.length === 1) {
    await db.from("chat_app_inbound").update({ idea_id: on[0].id }).eq("id", row.id);
    return await showList(db, call, chatId, userId, row.id, on, "", 0, { prefix });
  }
  const out = await send(call, chatId, `${prefix ? `${prefix} ` : ""}Which project is this for?`, {
    reply_markup: { inline_keyboard: projectKeyboard(row.id, on, 0, { pick: "w", page: "v" }) },
  });
  const prompt = out.kind === "ok" ? (out.result as { message_id?: number })?.message_id : undefined;
  if (prompt != null) await db.from("chat_app_inbound").update({ prompt_message_id: String(prompt) }).eq("id", row.id);
}

/** Presses under a /team list: w (project), v (project page), t (name page), k (a name). */
async function handleTeamPress(
  db: Client,
  call: Caller,
  cq: NonNullable<TelegramUpdate["callback_query"]>,
  userId: string,
  kind: "w" | "v" | "t" | "k",
  rowId: string,
  prefix: string | undefined,
  projects: Project[],
) {
  const chatId = cq.message!.chat.id;
  const messageId = cq.message!.message_id;
  const answer = (text?: string) => call("answerCallbackQuery", { callback_query_id: cq.id, ...(text ? { text } : {}) });
  const { data: row, error } = await db
    .from("chat_app_inbound")
    .select("id, idea_id, body")
    .eq("id", rowId)
    .eq("user_id", userId)
    .eq("state", "picking")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw new RetryUpdate("reading the list");
  if (!row) return void (await answer(MSG.stale));
  const on = projects.filter((p) => p.on);
  const query = row.body ?? "";

  if (kind === "v") {
    await answer();
    return void (await call("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: projectKeyboard(rowId, on, Number(prefix) || 0, { pick: "w", page: "v" }) } }));
  }
  if (kind === "w") {
    const chosen = on.find((p) => p.id.startsWith(prefix ?? "\0"));
    if (!chosen) return void (await answer(MSG.stale));
    const { data: set } = await db.from("chat_app_inbound").update({ idea_id: chosen.id }).eq("id", rowId).eq("state", "picking").select("id").maybeSingle();
    if (!set) return void (await answer(MSG.stale));
    await answer();
    return await showList(db, call, chatId, userId, rowId, [chosen], "", 0, { messageId });
  }
  if (kind === "t") {
    const scope = query || on.length === 1 ? on : on.filter((p) => p.id === row.idea_id);
    if (scope.length === 0) return void (await answer(MSG.stale));
    await answer();
    return await showList(db, call, chatId, userId, rowId, scope, query, Number(prefix) || 0, { messageId });
  }
  // k: a name. "u<id8>" or "s<sid8>", plus ".<project8>" when the list spans projects.
  const [key, proj8] = (prefix ?? "").split(".");
  const project = proj8 ? on.find((p) => p.id.startsWith(proj8)) : on.find((p) => p.id === row.idea_id) ?? (on.length === 1 ? on[0] : undefined);
  if (!project) return void (await answer(MSG.stale));
  const { entries } = await entriesFor(db, userId, [project]);
  const hits = entries.filter((e) => e.key === key);
  if (hits.length !== 1) return void (await answer(MSG.stale));
  const pick = hits[0];
  if (!(await takePick(db, rowId, userId, pick))) return void (await answer(MSG.stale));
  await answer();
  await call("editMessageText", { chat_id: chatId, message_id: messageId, text: `Picked <b>${escapeHtml(pick.mention.slice(1) + (pick.kind === "session" && pick.tab ? ` (${pick.tab})` : ""))}</b> on <b>${escapeHtml(pick.ideaTitle)}</b>.`, parse_mode: "HTML" });
  await askForWords(db, call, chatId, rowId, pick);
}

/**
 * A reply to a /team question: posts it with the picked name in front. Returns true when this
 * message was dealt with (posted or refused); false when it is not a reply to a question, so the
 * normal route carries on.
 */
async function replyToQuestion(db: Client, call: Caller, m: TgMessage, userId: string, row: { id: string; chat_message_id: string }, body: string, projects: Project[]): Promise<boolean> {
  const { data: q, error } = await db
    .from("chat_app_inbound")
    .select("id, idea_id, mention, chosen_sid, expires_at")
    .eq("app", "telegram")
    .eq("user_id", userId)
    .eq("state", "awaiting_words")
    .eq("prompt_message_id", String(m.reply_to_message!.message_id))
    .maybeSingle();
  if (error) throw new RetryUpdate("reading the question");
  if (!q || !q.idea_id || !q.mention) return false;
  const refuse = async (text: string) => {
    await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", row.id);
    await send(call, m.chat.id, text);
  };
  // Take the question in one step so a second reply does not post again.
  const { data: taken, error: takeErr } = await db.from("chat_app_inbound").update({ state: Date.parse(q.expires_at) <= Date.now() ? "cancelled" : "posted" }).eq("id", q.id).eq("state", "awaiting_words").select("id").maybeSingle();
  if (takeErr) throw new RetryUpdate("taking the question");
  if (!taken) return false;
  if (Date.parse(q.expires_at) <= Date.now()) { await refuse(MSG.questionExpired); return true; }
  const project = projects.find((p) => p.id === q.idea_id);
  if (!project || !project.on) { await refuse(MSG.notOnTeam); return true; }
  if (!q.chosen_sid) {
    // A person or agent: still on the team?
    let roster: Awaited<ReturnType<typeof fetchChatRoster>>;
    try {
      roster = await fetchChatRoster(db, q.idea_id);
    } catch {
      throw new RetryUpdate("reading the team");
    }
    if (extractMentions(q.mention, roster).length === 0) { await refuse(MSG.memberGone(q.mention)); return true; }
  }
  const full = body ? `${q.mention} ${body}` : q.mention;
  if (full.length > TEAM_CHAT_MAX_LENGTH) { await refuse(MSG.tooLong); return true; }
  const { data: claimed, error: claimErr } = await db
    .from("chat_app_inbound")
    .update({ state: "posted", idea_id: q.idea_id })
    .eq("id", row.id)
    .eq("state", "received")
    .select("pictures")
    .maybeSingle();
  if (claimErr) throw new RetryUpdate("taking the message");
  if (!claimed) return true;
  const refs = parseRefs(claimed.pictures);
  const done = await postEach(db, call, m.chat.id, userId, q.idea_id, full, row.chat_message_id, null, false, refs, q.chosen_sid);
  await db.from("chat_app_inbound").update({ state: done > 0 ? "posted" : "refused", body: null, ...(done > 0 ? {} : { pictures: [] as never }) }).eq("id", row.id);
  if (done > 0) await send(call, m.chat.id, postedLine(project.title, refs.length, q.mention));
  return true;
}
