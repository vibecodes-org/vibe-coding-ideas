import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import { postTeamChatMessage } from "@/lib/team-chat/post";
import { TEAM_CHAT_MAX_LENGTH } from "@/lib/team-chat/validate";
import { callTelegram } from "./telegram/api";
import { escapeHtml } from "./telegram/format";
import { hashConnectCode, looksLikeConnectCode } from "./codes";

type Client = SupabaseClient<Database>;
type Caller = typeof callTelegram;

export interface TelegramUpdate {
  update_id: number;
  message?: TgMessage;
  edited_message?: TgMessage;
  callback_query?: {
    id: string;
    from: TgUser;
    message?: { message_id: number; chat: { id: number; type: string } };
    data?: string;
  };
}
interface TgUser { id: number; is_bot?: boolean; username?: string; first_name?: string; last_name?: string }
interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: { id: number; type: string };
  text?: string;
  reply_to_message?: { message_id: number };
}

export const MSG = {
  notConnected: "Open Team chat or Settings on VibeCodes to connect.",
  textOnly: "Only text can go to the team chat for now, so this was not posted.",
  notOnTeam: "You're no longer on that project's team, so this was not posted.",
  edited: "Changes made here don't reach the team chat. Edit it on VibeCodes.",
  stopped:
    "You're disconnected. You won't get any more team chat messages here. To connect again, open Team chat or Settings on VibeCodes.",
  tooLong: `That's over the ${TEAM_CHAT_MAX_LENGTH.toLocaleString("en-GB")}-character limit for team chat, so it was not posted. Please shorten it and send it again.`,
  noProjects: "You're not on a project's team yet, so there's nowhere to post this.",
  badCode: "That link has run out or was already used. Open Team chat or Settings on VibeCodes to get a new one.",
  otherAccount:
    "This Telegram account is already connected to a different VibeCodes account. Send /stop here first, then try again.",
  failed: "Something went wrong and this was not posted. Please try again.",
};

const displayName = (u: TgUser) => [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || null;

async function send(call: Caller, chatId: number | string, text: string, extra: Record<string, unknown> = {}) {
  return call("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
}

async function findLink(db: Client, tgId: number) {
  const { data } = await db
    .from("chat_app_links")
    .select("user_id, external_id, blocked_at")
    .eq("app", "telegram")
    .eq("external_id", String(tgId))
    .maybeSingle();
  return data;
}

/** Anyone who can message the bot has not blocked it, so a "blocked" mark clears itself. */
async function clearBlocked(db: Client, link: { user_id: string; blocked_at: string | null } | null) {
  if (link?.blocked_at) {
    await db.from("chat_app_links").update({ blocked_at: null }).eq("user_id", link.user_id).eq("app", "telegram");
  }
}

async function stop(db: Client, call: Caller, chatId: number, tgId: number) {
  const link = await findLink(db, tgId);
  if (link) {
    await db.from("chat_app_deliveries").update({ state: "skipped", reason: "disconnected" }).eq("user_id", link.user_id).eq("app", "telegram").eq("state", "pending");
    await db.from("chat_app_links").delete().eq("user_id", link.user_id).eq("app", "telegram");
  }
  await send(call, chatId, MSG.stopped);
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
  if (row.outcome === "already_linked" || row.outcome === "other_connected") {
    return void (await send(call, m.chat.id, MSG.otherAccount));
  }
  const { data: user } = await db.from("users").select("full_name").eq("id", row.owner_id!).maybeSingle();
  const name = escapeHtml(user?.full_name?.trim() || "your account");
  await send(
    call,
    m.chat.id,
    `You're connected as <b>${name}</b> on VibeCodes.\n\nTeam chat messages from your projects will arrive here. To answer, reply to a message and your words appear in that project's chat for the whole team.\n\nTelegram keeps its own copy of what's sent here. Send /stop at any time to disconnect.`,
    { reply_markup: { inline_keyboard: [[{ text: "Not you? Disconnect", callback_data: "d" }]] } }
  );
}

async function myProjects(db: Client, userId: string) {
  const [{ data: own }, { data: collab }] = await Promise.all([
    db.from("ideas").select("id, title").eq("author_id", userId),
    db.from("collaborators").select("idea_id, ideas(id, title)").eq("user_id", userId),
  ]);
  const map = new Map<string, string>();
  for (const i of own ?? []) map.set(i.id, i.title);
  for (const c of (collab ?? []) as unknown as { ideas: { id: string; title: string } | null }[]) {
    if (c.ideas) map.set(c.ideas.id, c.ideas.title);
  }
  return [...map].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

async function postTo(db: Client, call: Caller, chatId: number, userId: string, ideaId: string, body: string, messageId: string) {
  try {
    await postTeamChatMessage(db, { ideaId, authorId: userId, body, postedVia: "telegram", id: messageId });
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("Only the project team")) await send(call, chatId, MSG.notOnTeam);
    else {
      logger.error("telegram inbound post failed", { error: msg });
      await send(call, chatId, MSG.failed);
    }
    return false;
  }
}

async function handleText(db: Client, call: Caller, update: TelegramUpdate, m: TgMessage, userId: string) {
  const body = (m.text ?? "").trim();
  if (body.length > TEAM_CHAT_MAX_LENGTH) return void (await send(call, m.chat.id, MSG.tooLong));

  // Same update again: do nothing twice.
  const { data: row, error: insErr } = await db
    .from("chat_app_inbound")
    .insert({ app: "telegram", update_id: update.update_id, user_id: userId, body })
    .select("id, chat_message_id")
    .maybeSingle();
  if (insErr) {
    if (insErr.code === "23505") return;
    logger.error("chat_app_inbound insert failed", { error: insErr.message });
    return void (await send(call, m.chat.id, MSG.failed));
  }
  if (!row) return;

  const projects = await myProjects(db, userId);
  let ideaId: string | null = null;

  if (m.reply_to_message) {
    const { data: orig } = await db
      .from("chat_app_deliveries")
      .select("idea_id")
      .eq("app", "telegram")
      .eq("user_id", userId)
      .eq("external_chat_id", String(m.chat.id))
      .eq("external_message_id", String(m.reply_to_message.message_id))
      .maybeSingle();
    if (orig) {
      if (!projects.some((p) => p.id === orig.idea_id)) {
        await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", row.id);
        return void (await send(call, m.chat.id, MSG.notOnTeam));
      }
      ideaId = orig.idea_id;
    }
  }
  if (!ideaId && projects.length === 1) ideaId = projects[0].id;
  if (!ideaId && projects.length === 0) {
    await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", row.id);
    return void (await send(call, m.chat.id, MSG.noProjects));
  }

  if (ideaId) {
    const ok = await postTo(db, call, m.chat.id, userId, ideaId, body, row.chat_message_id);
    await db.from("chat_app_inbound").update({ state: ok ? "posted" : "refused", idea_id: ideaId, body: null }).eq("id", row.id);
    return;
  }

  const shown = projects.slice(0, 20);
  const keyboard = shown.map((p) => [{ text: p.title.slice(0, 60), callback_data: `p:${row.id}:${p.id.slice(0, 8)}` }]);
  keyboard.push([{ text: "Don't send it", callback_data: `x:${row.id}` }]);
  const out = await send(call, m.chat.id, "Which project is this for?", { reply_markup: { inline_keyboard: keyboard } });
  const prompt = out.kind === "ok" ? (out.result as { message_id?: number })?.message_id : undefined;
  await db
    .from("chat_app_inbound")
    .update({ state: "awaiting_project", prompt_message_id: prompt != null ? String(prompt) : null })
    .eq("id", row.id);
}

async function handleCallback(db: Client, call: Caller, cq: NonNullable<TelegramUpdate["callback_query"]>) {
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
  if ((kind !== "p" && kind !== "x") || !/^[0-9a-f-]{36}$/.test(inboundId ?? "")) return void (await answer());
  // Take the waiting message in one step: whoever flips the state first wins, a second press does nothing.
  const { data: taken } = await db
    .from("chat_app_inbound")
    .update({ state: kind === "x" ? "cancelled" : "received" })
    .eq("id", inboundId)
    .eq("user_id", link.user_id)
    .eq("state", "awaiting_project")
    .gt("expires_at", new Date().toISOString())
    .select("id, body, chat_message_id, prompt_message_id")
    .maybeSingle();
  if (!taken) {
    await answer("That one has already been handled or has run out.");
    return;
  }
  const editPrompt = (text: string) =>
    call("editMessageText", { chat_id: chatId, message_id: cq.message!.message_id, text, parse_mode: "HTML" });
  if (kind === "x") {
    await db.from("chat_app_inbound").update({ body: null }).eq("id", inboundId);
    await answer();
    return void (await editPrompt("Not sent."));
  }
  const project = (await myProjects(db, link.user_id)).find((p) => p.id.startsWith(prefix ?? "\0"));
  if (!project || !taken.body) {
    await db.from("chat_app_inbound").update({ state: "refused", body: null }).eq("id", inboundId);
    await answer();
    return void (await editPrompt(MSG.notOnTeam));
  }
  const ok = await postTo(db, call, chatId, link.user_id, project.id, taken.body, taken.chat_message_id);
  await db.from("chat_app_inbound").update({ state: ok ? "posted" : "refused", idea_id: project.id, body: null }).eq("id", inboundId);
  await answer();
  if (ok) await editPrompt(`Posted to <b>${escapeHtml(project.title)}</b>.`);
}

/** Handles one incoming update from Telegram. Private chats only. Never throws. */
export async function handleTelegramUpdate(db: Client, update: TelegramUpdate, call: Caller = callTelegram): Promise<void> {
  try {
    if (update.callback_query) return await handleCallback(db, call, update.callback_query);
    const edited = update.edited_message;
    const m = update.message ?? edited;
    if (!m || !m.from || m.from.is_bot || m.chat.type !== "private") return;
    if (edited) {
      return void (await send(call, m.chat.id, MSG.edited));
    }
    const text = m.text;
    if (text !== undefined) {
      const [cmd, arg = ""] = text.trim().split(/\s+/, 2);
      const command = cmd.split("@")[0].toLowerCase();
      if (command === "/start") return await handleStart(db, call, m, arg);
      if (command === "/stop") return await stop(db, call, m.chat.id, m.from.id);
    }
    const link = await findLink(db, m.from.id);
    if (!link) return void (await send(call, m.chat.id, MSG.notConnected));
    await clearBlocked(db, link);
    if (text === undefined || text.trim() === "") return void (await send(call, m.chat.id, MSG.textOnly));
    await handleText(db, call, update, m, link.user_id);
  } catch (e) {
    logger.error("telegram update failed", { error: e instanceof Error ? e.message : String(e) });
  }
}
