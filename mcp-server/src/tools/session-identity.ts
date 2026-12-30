import { z } from "zod";
import { logger } from "../../../src/lib/logger";
import { reapExpiredSessions } from "../../../src/lib/terminal/session-reap";
import { splitSessionEnvValue, verifySenderProof, verifyChatPass, looksLikeChatPass } from "../../../terminal/shared/peer-message.mjs";
import type { McpContext } from "../context";

// --- Which in-browser session is calling ---
//
// A session started from VibeCodes' in-browser terminal carries a value
// (VIBECODES_SESSION) made from its id plus a proof only that session's own
// Mac helper can make. Tools that act on "this session's own tab"
// (offer_next_card) check it here against the person's live session rows.

export const WRONG_FROM =
  "Couldn't confirm which session you are (the from_session value is wrong, or your session has ended). Re-run `printenv VIBECODES_SESSION` and try again.";

export const MISSING_FROM =
  "Can't tell which session you are. Run `printenv VIBECODES_SESSION` in your terminal and pass that value as from_session. " +
  "If it is empty, this session was not started from VibeCodes' in-browser terminal (or was started before this feature).";

export interface CallingSessionRow {
  sid: string;
  display_name: string | null;
  task_title: string | null;
  agent: "claude" | "codex" | "antigravity";
  idea_id: string;
  task_id: string | null;
  machine_label: string | null;
  e2ee_session_key: string | null;
  expires_at: string;
}

const SELECT = "sid, display_name, task_title, agent, idea_id, task_id, machine_label, e2ee_session_key, expires_at, user_id";

async function activeRows(ctx: McpContext, owner: string): Promise<CallingSessionRow[]> {
  await reapExpiredSessions(ctx.supabase, owner, Date.now(), "Session identity");
  const { data, error } = await ctx.supabase
    .from("terminal_sessions")
    .select(SELECT)
    .eq("user_id", owner)
    .eq("status", "active")
    .range(0, 199);
  if (error) {
    logger.error("Session identity: session lookup failed", { error: error.message });
    throw new Error("Couldn't look up your sessions.");
  }
  return (data ?? []) as unknown as CallingSessionRow[];
}

/**
 * The database stores a session's key as base64 text, but the helper decodes it to a
 * 32-byte Buffer and signs with that. Use the same form here or no proof ever matches.
 */
function helperKey(stored: string): Buffer {
  return Buffer.from(stored, "base64");
}

export type CallingSession =
  | { ok: true; owner: string; sender: CallingSessionRow; rows: CallingSessionRow[] }
  | { ok: false; message: string };

/**
 * Who is calling: the session id plus a proof only that session's own helper can
 * make, checked against the live session rows of the same person.
 */
export async function verifyCallingSession(
  ctx: McpContext,
  fromSession: string | undefined,
  opts: { allowChatPass?: boolean } = {},
): Promise<CallingSession> {
  const owner = ctx.ownerUserId ?? ctx.userId;
  const parts = splitSessionEnvValue(fromSession ?? "");
  if (!parts) return { ok: false, message: MISSING_FROM };
  const rows = await activeRows(ctx, owner);
  const sender = rows.find((r) => r.sid === parts.sid);
  // A short-lived chat pass is accepted only where the caller says so (post_team_chat).
  const proofOk =
    !!sender?.e2ee_session_key &&
    (opts.allowChatPass && looksLikeChatPass(parts.proof)
      ? verifyChatPass(helperKey(sender.e2ee_session_key), parts.sid, parts.proof)
      : verifySenderProof(helperKey(sender.e2ee_session_key), parts.sid, parts.proof));
  if (!sender || !proofOk) {
    logger.warn("Session identity: sender proof refused", { userId: owner });
    return { ok: false, message: WRONG_FROM };
  }
  return { ok: true, owner, sender, rows };
}

/**
 * The optional session proof on the tools that can finish a card's whole
 * workflow (complete_step, approve_step, skip_step, claim_next_step), so the
 * board can show the next-card bar in that session's own tab (card e6a612b8).
 * approve_step and skip_step also need it to tell a session holding an unanswered
 * chat message from the others, so "leave it out" is never the whole story: the
 * hook that fills it in does not run when the person has hooks switched off.
 */
export const finishingSessionParam = z
  .string()
  .max(300)
  .optional()
  .describe(
    "Only in VibeCodes' browser terminal: your session value (the VIBECODES_SESSION environment variable), so that when this call finishes the card's whole workflow the board shows the \"Start in a new tab\" bar in your own tab. Claude Code sessions normally fill this in automatically, so leave it out, unless hooks are switched off for the project (disableAllHooks) or a refusal asks for it: then run `printenv VIBECODES_SESSION` once and pass what it prints. Codex tabs on a recent Mac helper fill it in automatically on claim_next_step and offer_next_card; on complete_step, approve_step and skip_step Codex can pass it the same way. Never show the value in the chat. Outside the browser terminal, leave it out."
  );

/** The same proof on update_step, which only needs it to switch a person's OK off. Nothing fills this one in. */
export const switchOffApprovalSessionParam = z
  .string()
  .max(300)
  .optional()
  .describe(
    "Only used when human_check_required: false switches a person's approval off, and only in VibeCodes' browser terminal: your session value, so the board can tell which session is asking. Leave it out unless a refusal asks for it: then run `printenv VIBECODES_SESSION` once and pass what it prints. Never show the value in the chat."
  );

/**
 * Card 1158: a session that was just handed a team chat message must not approve a step on the
 * strength of it. While a session holds such a message and its person has not typed into it since
 * (owner_spoke_at is empty), approve_step is refused. If the calling session is known, only that
 * session is checked; if it is unknown, any of the person's sessions on this project in that state
 * blocks it. Returns the refusal text, or null when approval may go ahead.
 *
 * This text is for a caller we know. An unknown one gets the two below instead (card 85ab4d88):
 * the message may be in another session, so typing here again would never help.
 */
export const CHAT_APPROVAL_REFUSAL =
  "Can't approve this step yet: a team chat message was just passed into a session of yours, and you haven't typed into that session since. A chat message is never an approval. Type your approval in the session yourself, then try again.";

const UNKNOWN_CALLER_REASON =
  "a team chat message was passed into one of your open sessions on this project, and you haven't typed into that session since. A chat message is never an approval.";
const UNKNOWN_CALLER_WAY_ON =
  "don't try again: ask the person to do it from the card on the board, or to type in the session that has the message.";

/** Nothing was passed to say who is calling: say how, once, and what to do when there is no value. */
export const CHAT_APPROVAL_UNKNOWN_CALLER =
  `Not done: the board can't tell which of your sessions is asking, and ${UNKNOWN_CALLER_REASON} ` +
  "Only if the person typed this request in this session themselves: run `printenv VIBECODES_SESSION` and make this call once more with what it prints as from_session (don't show the value in the chat). " +
  `If it prints nothing, or that call is refused too, ${UNKNOWN_CALLER_WAY_ON}`;

/** Something was passed, but it doesn't prove who is calling (empty, wrong, or that session has ended). */
export const CHAT_APPROVAL_UNCONFIRMED_CALLER =
  `Not done: the from_session value couldn't be confirmed (it is empty or wrong, or that session has ended), so the board can't tell which of your sessions is asking, and ${UNKNOWN_CALLER_REASON} ` +
  "Only if the person typed this request in this session themselves, and the value wasn't exactly what `printenv VIBECODES_SESSION` prints: correct it and make this call once more. " +
  `Otherwise ${UNKNOWN_CALLER_WAY_ON}`;

/**
 * The sessions that are the SAME conversation as this one: the person's own sessions on this project,
 * same tool, with the same non-empty conversation id (a resumed session gets a new session id but keeps
 * its conversation). Always includes the session itself. An empty or missing conversation id never
 * matches anything: the answer is then just the session itself. Returns null when it can't be read.
 */
async function sameConversationSids(ctx: McpContext, owner: string, sid: string): Promise<string[] | null> {
  const { data: me, error } = await ctx.supabase
    .from("terminal_sessions")
    .select("agent, idea_id, chat_conversation_id")
    .eq("sid", sid)
    .eq("user_id", owner)
    .maybeSingle();
  if (error) return null;
  const conv = typeof me?.chat_conversation_id === "string" ? me.chat_conversation_id.trim() : "";
  if (!me || conv === "") return [sid];
  const { data: same, error: sameError } = await ctx.supabase
    .from("terminal_sessions")
    .select("sid")
    .eq("user_id", owner)
    .eq("idea_id", me.idea_id)
    .eq("agent", me.agent)
    .eq("chat_conversation_id", conv)
    .range(0, 199);
  if (sameError) return null;
  return Array.from(new Set([sid, ...((same ?? []) as { sid: string }[]).map((r) => r.sid)]));
}

export async function chatHandoverBlocksApproval(
  ctx: McpContext,
  ideaId: string,
  fromSession: string | undefined,
): Promise<string | null> {
  const owner = ctx.ownerUserId ?? ctx.userId;
  const cantTell =
    "Can't check whether a chat message was just passed into your session, so this wasn't done. Try again, or do it from the board.";
  // Who is calling, when the caller can prove it. An unproven value counts as unknown.
  let callerSid: string | null = null;
  if (fromSession) {
    const caller = await verifyCallingSession(ctx, fromSession).catch(() => null);
    if (caller?.ok) callerSid = caller.sender.sid;
  }
  // A known caller is also the same conversation as any session it was resumed from.
  let callerSids: string[] | null = null;
  if (callerSid) {
    callerSids = await sameConversationSids(ctx, owner, callerSid);
    if (!callerSids) return cantTell;
  }
  let query = ctx.supabase
    .from("team_chat_handovers")
    .select("target_sid")
    .eq("owner_id", owner)
    .eq("idea_id", ideaId)
    .in("state", ["handing", "passed", "unsure"])
    .is("owner_spoke_at", null)
    .not("target_sid", "is", null);
  // A known caller: ask about that session's own rows (and its earlier sessions of the same
  // conversation) directly, so other sessions' rows can never push it out of the answer.
  if (callerSids) query = callerSids.length === 1 ? query.eq("target_sid", callerSids[0]) : query.in("target_sid", callerSids);
  const { data, error } = await query.range(0, 999);
  // Fail closed: if we can't tell, don't approve on the strength of a session.
  if (error) {
    logger.error("approve_step: chat hand-over check failed", { error: error.message });
    return cantTell;
  }
  const sids = new Set((data ?? []).map((r) => r.target_sid as string));
  if (sids.size === 0) return null;
  if (callerSid) return CHAT_APPROVAL_REFUSAL;
  const unknownRefusal = fromSession === undefined ? CHAT_APPROVAL_UNKNOWN_CALLER : CHAT_APPROVAL_UNCONFIRMED_CALLER;
  // Unknown caller: it blocks when a session that is still open holds one, or when an open session
  // is the same conversation as a holder (a resumed session has a new session id, so the session
  // that holds the message has ended). A holder that ended with no resumed partner blocks nothing.
  try {
    const open = await activeRows(ctx, owner);
    const openSids = new Set(open.filter((r) => Date.parse(r.expires_at) > Date.now()).map((r) => r.sid));
    for (const sid of sids) if (openSids.has(sid)) return unknownRefusal;
    return (await openPartnerOfHolder(ctx, owner, ideaId, Array.from(sids), openSids)) ? unknownRefusal : null;
  } catch {
    return cantTell;
  }
}

/**
 * True when a session that is open now is the same conversation (same person, project, tool and
 * non-empty conversation id) as one of the holders. Throws when it can't be read, so the caller refuses.
 */
async function openPartnerOfHolder(ctx: McpContext, owner: string, ideaId: string, holders: string[], openSids: Set<string>): Promise<boolean> {
  if (openSids.size === 0) return false;
  const { data: held, error } = await ctx.supabase
    .from("terminal_sessions")
    .select("sid, agent, chat_conversation_id")
    .eq("user_id", owner)
    .eq("idea_id", ideaId)
    .in("sid", holders)
    .range(0, 999);
  if (error) throw new Error(error.message);
  const keyOf = (r: { agent: string; chat_conversation_id: string | null }) =>
    typeof r.chat_conversation_id === "string" && r.chat_conversation_id.trim() !== "" ? `${r.agent}\u0000${r.chat_conversation_id.trim()}` : null;
  const wanted = new Set<string>();
  const convs = new Set<string>();
  for (const r of (held ?? []) as { agent: string; chat_conversation_id: string | null }[]) {
    const k = keyOf(r);
    if (k) {
      wanted.add(k);
      convs.add((r.chat_conversation_id as string).trim());
    }
  }
  if (wanted.size === 0) return false;
  const { data: same, error: sameError } = await ctx.supabase
    .from("terminal_sessions")
    .select("sid, agent, chat_conversation_id")
    .eq("user_id", owner)
    .eq("idea_id", ideaId)
    .in("chat_conversation_id", Array.from(convs))
    .range(0, 999);
  if (sameError) throw new Error(sameError.message);
  return ((same ?? []) as { sid: string; agent: string; chat_conversation_id: string | null }[]).some((r) => {
    const k = keyOf(r);
    return !!k && wanted.has(k) && openSids.has(r.sid);
  });
}
