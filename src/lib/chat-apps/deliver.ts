import type { SupabaseClient } from "@supabase/supabase-js";
import { isAtOrAfter } from "@/lib/team-chat/timestamps";
import type { Database } from "@/types/database";
import type { ChatAppDelivery } from "@/types";
import type { ChatApp } from "@/types/database";
import { logger } from "@/lib/logger";
import { callTelegram, type TelegramOutcome, type TelegramFiles } from "./telegram/api";
import { syncHandoverMessages } from "./inbound";
import { formatCopy } from "./telegram/format";
import { buildPictureCalls, messageIdsFrom, type PictureCall } from "./telegram/pictures";
import { parsePictures, PICTURE_BUCKET, type ChatPicture } from "@/lib/team-chat/pictures";
import { parseSessionTool } from "@/lib/team-chat/session-label";
import { answersTheirTelegram } from "./telegram-answer";
import { sessionTabNamesForMessages } from "@/lib/team-chat/handover";

type Client = SupabaseClient<Database>;
type Caller = typeof callTelegram;

/** 5s, 30s, 2m, 10m, then hourly. Anything older than 6 hours is failed by the sweep. */
const BACKOFF_SEC = [5, 30, 120, 600];
export function backoffSeconds(attempts: number): number {
  return attempts <= BACKOFF_SEC.length ? BACKOFF_SEC[Math.max(attempts, 1) - 1] : 3600;
}

const DELETE_WINDOW_MS = 48 * 60 * 60 * 1000;
const BATCH = 25;
const TIME_BUDGET_MS = 50_000;

interface Finish {
  state: "pending" | "sent" | "skipped" | "failed" | "unknown";
  dueInSec?: number;
  reason?: string;
  externalChatId?: string;
  externalMessageId?: string;
  /** Every Telegram message a send created (an album, or text plus pictures). */
  externalMessageIds?: string[];
}

async function finish(db: Client, d: ChatAppDelivery, f: Finish) {
  const patch: Database["public"]["Tables"]["chat_app_deliveries"]["Update"] = {
    state: f.state,
    lease_until: null,
    reason: f.reason ?? null,
  };
  if (f.state === "pending") patch.due_at = new Date(Date.now() + (f.dueInSec ?? 5) * 1000).toISOString();
  if (f.state === "sent") {
    patch.sent_at = new Date().toISOString();
    patch.external_chat_id = f.externalChatId ?? null;
    patch.external_message_id = f.externalMessageId ?? null;
  }
  if (f.externalMessageIds?.length) {
    patch.external_chat_id = f.externalChatId ?? null;
    patch.external_message_id = f.externalMessageIds[0];
    patch.external_message_ids = f.externalMessageIds;
  }
  const { error } = await db.from("chat_app_deliveries").update(patch).eq("id", d.id);
  if (error) logger.error("chat app delivery update failed", { id: d.id, error: error.message });
}

async function markBlocked(db: Client, d: ChatAppDelivery) {
  await db.from("chat_app_links").update({ blocked_at: new Date().toISOString() }).eq("user_id", d.user_id).eq("app", d.app);
  await db
    .from("chat_app_deliveries")
    .update({ state: "skipped", reason: "link blocked" })
    .eq("user_id", d.user_id)
    .eq("app", d.app)
    .eq("state", "pending")
    .neq("id", d.id);
}

/** Telegram said "slow down": hold back every send for everyone until it says we may go on. */
async function pauseSending(db: Client, app: ChatApp, seconds: number) {
  const { error } = await db
    .from("chat_app_state")
    .upsert({ app, paused_until: new Date(Date.now() + seconds * 1000).toISOString() }, { onConflict: "app" });
  if (error) logger.error("could not pause sending", { error: error.message });
}

async function settle(db: Client, d: ChatAppDelivery, out: TelegramOutcome, ok: Finish, retryIfUnknown = false): Promise<void> {
  switch (out.kind) {
    case "ok":
      return finish(db, d, ok);
    case "rate_limited":
      await pauseSending(db, d.app, out.retryAfterSec);
      return finish(db, d, { state: "pending", dueInSec: out.retryAfterSec, reason: "rate limited" });
    case "retry":
      return finish(db, d, { state: "pending", dueInSec: backoffSeconds(d.attempts), reason: "retrying" });
    case "unknown":
      // Removing a copy is safe to repeat; sending one is not (it may have arrived).
      if (retryIfUnknown) return finish(db, d, { state: "pending", dueInSec: backoffSeconds(d.attempts), reason: "retrying" });
      return finish(db, d, { state: "unknown", reason: "timed out after sending" });
    case "blocked":
      await markBlocked(db, d);
      return finish(db, d, { state: "failed", reason: "blocked by the person" });
    case "failed":
      return finish(db, d, { state: "failed", reason: `telegram ${out.code}` });
  }
}

/** true, false, or null when a read failed (which must never be taken for "left the team"). */
async function isOnTeam(db: Client, ideaId: string, userId: string): Promise<boolean | null> {
  const [{ data: idea, error: e1 }, { data: collab, error: e2 }] = await Promise.all([
    db.from("ideas").select("id").eq("id", ideaId).eq("author_id", userId).maybeSingle(),
    db.from("collaborators").select("id").eq("idea_id", ideaId).eq("user_id", userId).maybeSingle(),
  ]);
  if (e1 || e2) return null;
  return !!(idea || collab);
}

/** A failed read is "try again soon", never a reason to skip a copy for good. */
function readFailed(db: Client, d: ChatAppDelivery, what: string) {
  logger.warn("chat app delivery read failed", { id: d.id, what });
  return finish(db, d, { state: "pending", dueInSec: backoffSeconds(d.attempts), reason: "database problem, retrying" });
}

async function handlePost(db: Client, d: ChatAppDelivery, call: Caller) {
  const [{ data: msg, error: msgErr }, { data: link, error: linkErr }] = await Promise.all([
    db.from("team_chat_messages").select("id, idea_id, author_id, body, posted_via, session_tool, deleted_at, created_at, pictures").eq("id", d.message_id).maybeSingle(),
    db.from("chat_app_links").select("external_id, blocked_at").eq("user_id", d.user_id).eq("app", d.app).maybeSingle(),
  ]);
  if (msgErr || linkErr) return readFailed(db, d, "message or link");
  if (!msg || msg.deleted_at) return finish(db, d, { state: "skipped", reason: "message deleted" });
  if (!link || link.blocked_at) return finish(db, d, { state: "skipped", reason: "not connected" });
  const [{ data: mute, error: muteErr }, { data: read, error: readErr }, { data: idea, error: ideaErr }, { data: author, error: authorErr }, onTeam] = await Promise.all([
    db.from("chat_app_mutes").select("idea_id").eq("user_id", d.user_id).eq("app", d.app).eq("idea_id", d.idea_id).maybeSingle(),
    db.from("team_chat_reads").select("last_read_at").eq("user_id", d.user_id).eq("idea_id", d.idea_id).maybeSingle(),
    db.from("ideas").select("title").eq("id", d.idea_id).maybeSingle(),
    db.from("users").select("full_name, is_bot").eq("id", msg.author_id).maybeSingle(),
    isOnTeam(db, d.idea_id, d.user_id),
  ]);
  if (muteErr || readErr || ideaErr || authorErr || onTeam === null) return readFailed(db, d, "send checks");
  if (!onTeam) return finish(db, d, { state: "skipped", reason: "left the team" });
  if (mute) return finish(db, d, { state: "skipped", reason: "project switched off" });
  if (read && isAtOrAfter(read.last_read_at, msg.created_at)) {
    // Nick, 18 Dec: a person who asked from Telegram gets the answer there,
    // even if the site is open somewhere and already showed it.
    const answers = msg.posted_via === "ai_session" ? await answersTheirTelegram(db, msg, d.user_id) : false;
    if (answers === null) return readFailed(db, d, "telegram handover");
    if (!answers) return finish(db, d, { state: "skipped", reason: "already read" });
  }
  // Which tab wrote a session reply; a failed read just leaves the name out.
  const tabNames =
    msg.posted_via === "ai_session" ? await sessionTabNamesForMessages(db, d.idea_id, [msg.id]).catch(() => null) : null;
  const kind = msg.posted_via === "ai_session" ? "ai_session" : author?.is_bot || msg.posted_via === "agent" ? "agent" : "person";
  const text = formatCopy({
    projectTitle: idea?.title ?? "Project",
    senderName: author?.full_name?.trim() || "Someone",
    senderKind: kind,
    sessionTool: parseSessionTool(msg.session_tool),
    sessionName: tabNames?.get(msg.id) ?? null,
    body: msg.body,
    ideaId: d.idea_id,
  });
  const pictures = parsePictures(msg.pictures);
  if (pictures.length > 0) return sendWithPictures(db, d, call, { chatId: link.external_id, text, pictures });
  const out = await call("sendMessage", {
    chat_id: link.external_id,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });
  const sent = out.kind === "ok" ? (out.result as { message_id?: number } | null) : null;
  return settle(db, d, out, {
    state: "sent",
    externalChatId: link.external_id,
    externalMessageId: sent?.message_id != null ? String(sent.message_id) : undefined,
  });
}

const LINK_SECONDS = 600;

/** Sends a message that has pictures: signed links for Telegram to fetch, bytes only where it cannot. */
async function sendWithPictures(db: Client, d: ChatAppDelivery, call: Caller, input: { chatId: string; text: string; pictures: ChatPicture[] }) {
  const bucket = db.storage.from(PICTURE_BUCKET);
  const { data: signed, error: signErr } = await bucket.createSignedUrls(input.pictures.map((p) => p.path), LINK_SECONDS);
  const links: Record<string, string> = {};
  for (const row of signed ?? []) if (row.path && row.signedUrl) links[row.path] = row.signedUrl;
  if (signErr || input.pictures.some((p) => !links[p.path])) {
    // A picture that cannot be found is not going to appear on a later try: a copy of the words alone would mislead.
    const missing = !signErr;
    logger.warn("chat picture link failed", { id: d.id, error: signErr?.message });
    if (missing) return finish(db, d, { state: "failed", reason: "picture file missing" });
    return readFailed(db, d, "picture links");
  }
  const calls: PictureCall[] = buildPictureCalls({ chatId: input.chatId, text: input.text, pictures: input.pictures, links });
  const ids: string[] = [];
  for (const c of calls) {
    const files: TelegramFiles = {};
    for (const u of c.uploads) {
      const res = await fetch(links[u.path]);
      if (!res.ok) {
        logger.warn("chat picture download failed", { id: d.id, status: res.status });
        if (ids.length === 0) return finish(db, d, { state: "pending", dueInSec: backoffSeconds(d.attempts), reason: "picture download failed, retrying" });
        return finish(db, d, { state: "failed", reason: "partly sent", externalChatId: input.chatId, externalMessageIds: ids });
      }
      files[u.attach] = { blob: new Blob([await res.arrayBuffer()], { type: u.mime }), filename: u.filename };
    }
    const out = await call(c.method, c.payload, undefined, c.uploads.length > 0 ? files : undefined);
    if (out.kind !== "ok") {
      // Nothing has gone out yet: the usual rules (wait, retry, block). Part has gone out: never send it again.
      if (ids.length === 0) return settle(db, d, out, { state: "sent" });
      logger.warn("chat copy partly sent", { id: d.id, sent: ids.length, kind: out.kind });
      return finish(db, d, { state: "failed", reason: "partly sent", externalChatId: input.chatId, externalMessageIds: ids });
    }
    ids.push(...messageIdsFrom(out.result));
  }
  return finish(db, d, { state: "sent", externalChatId: input.chatId, externalMessageId: ids[0], externalMessageIds: ids });
}

async function handleRemove(db: Client, d: ChatAppDelivery, call: Caller) {
  const { data: orig, error: origErr } = await db
    .from("chat_app_deliveries")
    .select("external_chat_id, external_message_id, external_message_ids, sent_at, state")
    .eq("message_id", d.message_id).eq("user_id", d.user_id).eq("app", d.app).eq("kind", "post")
    .maybeSingle();
  if (origErr) return readFailed(db, d, "the copy to remove");
  // Older rows hold one id in the single column; newer ones hold every id.
  const ids = (orig?.external_message_ids?.length ? orig.external_message_ids : orig?.external_message_id ? [orig.external_message_id] : []).map(Number);
  if (!orig || ids.length === 0 || !orig.external_chat_id) {
    return finish(db, d, { state: "skipped", reason: "no copy to remove" });
  }
  const age = Date.now() - new Date(orig.sent_at ?? Date.now()).getTime();
  let out: TelegramOutcome;
  if (age < DELETE_WINDOW_MS) {
    out =
      ids.length === 1
        ? await call("deleteMessage", { chat_id: orig.external_chat_id, message_id: ids[0] })
        : await call("deleteMessages", { chat_id: orig.external_chat_id, message_ids: ids });
  } else {
    // Telegram will not delete after 48 hours: say "Message deleted" in the first message instead.
    // Words and pictures are edited differently, and the first message may be either.
    const base = { chat_id: orig.external_chat_id, message_id: ids[0] };
    out = await call("editMessageText", { ...base, text: "Message deleted" });
    if (out.kind === "failed" && out.code === 400 && /no text in the message/i.test(out.description)) {
      out = await call("editMessageCaption", { ...base, caption: "Message deleted" });
    }
  }
  // Already gone or already says "deleted": nothing left to do.
  if (out.kind === "failed" && out.code === 400) return finish(db, d, { state: "sent", reason: "already gone" });
  return settle(db, d, out, { state: "sent" }, true);
}

/** Works through due sends, oldest first per person, until none are due or the time budget is spent. */
export async function processDeliveries(db: Client, call: Caller = callTelegram, pauseMs = 1200): Promise<number> {
  const started = Date.now();
  let done = 0;
  while (Date.now() - started < TIME_BUDGET_MS) {
    const { data, error } = await db.rpc("claim_chat_app_deliveries", { p_limit: BATCH, p_app: "telegram" });
    if (error) {
      logger.error("claim_chat_app_deliveries failed", { error: error.message });
      break;
    }
    const rows = (data ?? []) as ChatAppDelivery[];
    if (rows.length === 0) break;
    await Promise.all(
      rows.map(async (d) => {
        try {
          if (d.kind === "remove") await handleRemove(db, d, call);
          else await handlePost(db, d, call);
        } catch (e) {
          logger.error("chat app delivery crashed", { id: d.id, error: e instanceof Error ? e.message : String(e) });
          // Result unknown: never resend something that may have gone out.
          await finish(db, d, { state: "unknown", reason: "server error while sending" });
        }
        done++;
      })
    );
    // The same person's next message is held back about a second, so wait a moment and drain the rest.
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  try {
    await syncHandoverMessages(db, call);
  } catch (e) {
    logger.error("handover message sync crashed", { error: e instanceof Error ? e.message : String(e) });
  }
  return done;
}
