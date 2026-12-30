import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import { nudgeSessionForChat } from "@/lib/terminal/chat-nudge";
import { helperCanTakeChatHandover } from "@/lib/terminal/helper-version";
import { fetchChatRoster } from "./post";
import { SESSION_TOOL_NAMES, parseSessionTool, type SessionTool } from "./session-label";

type Client = SupabaseClient<Database>;

/** A check-in older than this means the Mac is asleep or offline (the Mac app repeats it every 5 minutes): the message waits and says so. */
export const READY_FRESH_MS = 12 * 60 * 1000;
/** A hand-over waits at most this long, then says "not passed on". */
export const HANDOVER_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const HANDOVER_LIMIT_PER_MINUTE = 10;
export const HANDOVER_LIMIT_PER_HOUR = 60;

export interface ReadySession {
  sid: string;
  tool: SessionTool;
  machine: string | null;
  /** What a list calls this session: its name, else when it started. */
  tab: string | null;
  /** True when `tab` is only a start time: right for a list you pick from, wrong in a sentence. */
  unnamed?: boolean;
  createdAt: string;
}

export interface SessionRow {
  sid: string;
  agent: string;
  status: string;
  expires_at: string;
  chat_ready_at: string | null;
  chat_app_version: string | null;
  chat_machine: string | null;
  chat_state: string | null;
  machine_label: string | null;
  display_name: string | null;
  auto_name?: string | null;
  task_title?: string | null;
  created_at: string;
}

/**
 * The session's name in the same order the tabs use: the one a person typed, the one the session
 * gave itself, then its card's title. Null when it has none. (`resolveSessionName` is not used
 * here because its last step is a clock time in the reader's own time zone, which this server
 * does not know.)
 */
function givenName(r: Pick<SessionRow, "display_name" | "auto_name" | "task_title">): string | null {
  return r.display_name?.trim() || r.auto_name?.trim() || r.task_title?.trim() || null;
}

/** "Unnamed, started 12 min ago": how a list you pick from tells sessions without a name apart. */
export function unnamedWording(createdAt: string, now: number): string {
  const min = Math.floor((now - Date.parse(createdAt)) / 60_000);
  if (!Number.isFinite(min)) return "Unnamed";
  if (min < 1) return "Unnamed, started just now";
  if (min < 60) return `Unnamed, started ${min} min ago`;
  if (min < 24 * 60) return `Unnamed, started ${Math.floor(min / 60)} h ago`;
  return `Unnamed, started ${Math.floor(min / (24 * 60))} d ago`;
}

function tabFields(r: SessionRow, now: number): { tab: string; unnamed: boolean } {
  const name = givenName(r);
  return { tab: name ?? unnamedWording(r.created_at, now), unnamed: !name };
}

/**
 * A Mac's name as people say it: the computer's network name without ".local" and with spaces
 * for dashes, so "Studio-Mac-mini.local" reads "Studio Mac mini" (card 1158 follow-up).
 */
export function friendlyMachineName(raw: string | null | undefined): string | null {
  const name = (raw ?? "").trim().replace(/\.local\.?$/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return name || null;
}

/** Which sessions may be offered. A hint only: the Mac app's claim is what really decides. */
export function readySessions(rows: SessionRow[], now = Date.now()): ReadySession[] {
  return rows
    .filter(
      (r) =>
        r.status === "active" &&
        Date.parse(r.expires_at) > now &&
        // Open and able to take a message: ready, or busy right now. A session that cannot take
        // messages at all (not_ready) is left out. How long ago it last checked in does not decide
        // this: a Mac that dozed off still has its session, and the message waits for it.
        (r.chat_state === "ready" || r.chat_state === "busy") &&
        !!r.chat_ready_at &&
        helperCanTakeChatHandover(r.chat_app_version) &&
        (r.agent === "claude" || r.agent === "codex" || r.agent === "antigravity"),
    )
    .map((r) => ({
      sid: r.sid,
      tool: r.agent as SessionTool,
      machine: r.chat_machine ? friendlyMachineName(r.chat_machine) : r.machine_label,
      ...tabFields(r, now),
      createdAt: r.created_at,
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Sessions a Telegram "which one?" button may still choose: the ones open now plus ones that have
 * closed since the question was asked, so pressing the button never loses the message. Same
 * checks as the list (able to take messages, new enough Mac app); `closed` says it is not open now.
 */
export function choosableSessions(rows: SessionRow[], now = Date.now()): (ReadySession & { closed: boolean })[] {
  return rows
    .filter(
      (r) =>
        (r.chat_state === "ready" || r.chat_state === "busy") &&
        !!r.chat_ready_at &&
        helperCanTakeChatHandover(r.chat_app_version) &&
        (r.agent === "claude" || r.agent === "codex" || r.agent === "antigravity"),
    )
    .map((r) => ({
      sid: r.sid,
      tool: r.agent as SessionTool,
      machine: r.chat_machine ? friendlyMachineName(r.chat_machine) : r.machine_label,
      ...tabFields(r, now),
      createdAt: r.created_at,
      closed: r.status !== "active" || Date.parse(r.expires_at) <= now,
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** How a session is named in a list: its tab name, so the list matches the tabs on screen. The Mac is added only when the Macs differ. */
export function choiceLabels(options: ReadySession[]): { sid: string; label: string }[] {
  const macs = new Set(options.map((o) => (o.machine ?? "").toLowerCase()));
  const macsDiffer = macs.size > 1 && !macs.has("");
  return options.map((o, i) => {
    const name = SESSION_TOOL_NAMES[o.tool];
    const detail = o.tab ? (macsDiffer && o.machine ? `${o.tab} (${o.machine})` : o.tab) : o.machine;
    return { sid: o.sid, label: detail ? `${name} on ${detail}` : `${name} (${i + 1})` };
  });
}

/**
 * How a sentence names the session a message went to ("Passed to Claude on Fix login"). One with
 * no name is just "Claude": the line is saved and read later, when "started 12 min ago" is wrong.
 */
export function targetLabel(options: ReadySession[], sid: string): string {
  const named = options.map((o) => (o.unnamed ? { ...o, tab: null } : o));
  const target = named.find((o) => o.sid === sid);
  if (!target) return "";
  const macs = new Set(options.map((o) => (o.machine ?? "").toLowerCase()));
  if (target.unnamed && (macs.size === 1 || !target.machine)) return SESSION_TOOL_NAMES[target.tool];
  return choiceLabels(named).find((l) => l.sid === sid)?.label ?? "";
}

export type HandoverPlan =
  | { kind: "straight"; tool: SessionTool; sid: string; label: string }
  | { kind: "choose"; tool: SessionTool; options: { sid: string; label: string }[] }
  | { kind: "refuse"; tool: SessionTool; reason: string };

export const NO_SESSION_REASON = (tool: SessionTool) => `${SESSION_TOOL_NAMES[tool]} isn't open on this project`;

/**
 * What to do for each tool named in a message. One ready session passes straight; several ask
 * which; none is refused with a plain reason (a tool that isn't open at all stays a refusal in
 * this stage). A reply to one of the owner's own sessions goes to that session only.
 */
export function planHandover(input: {
  tools: SessionTool[];
  sessions: ReadySession[];
  /** The owner's own session whose message is being replied to, if it is one. */
  reply?: { sid: string; tool: SessionTool; outdated?: boolean } | null;
  outdated?: SessionTool[];
}): HandoverPlan[] {
  if (input.reply) {
    const r = input.reply;
    // Any @name beside a reply is ignored: it goes to the session replied to, and only that one.
    // A closed or asleep session still gets the row: it waits for that same conversation to resume.
    if (r.outdated) return [{ kind: "refuse", tool: r.tool, reason: OLD_APP_REASON }];
    return [{ kind: "straight", tool: r.tool, sid: r.sid, label: "" }];
  }
  return input.tools.map((tool): HandoverPlan => {
    const matching = input.sessions.filter((s) => s.tool === tool);
    if (matching.length === 0) {
      return { kind: "refuse", tool, reason: input.outdated?.includes(tool) ? OLD_APP_REASON : NO_SESSION_REASON(tool) };
    }
    if (matching.length === 1) return { kind: "straight", tool, sid: matching[0].sid, label: targetLabel(matching, matching[0].sid) };
    return { kind: "choose", tool, options: choiceLabels(matching) };
  });
}

export const NO_SESSION_OPEN_REASON = "no session is open on this project";

export type PlainPlan =
  | { kind: "straight"; tool: SessionTool; sid: string; label: string }
  | { kind: "choose"; tool: SessionTool; anyTool: true; options: { sid: string; label: string }[] }
  | { kind: "refuse"; tool: SessionTool; reason: string };

/**
 * A plain Telegram message from a person alone on the project (no tool named, not a reply): one
 * open session of any tool gets it; several are asked which (nobody is picked for them); none is
 * refused at once, because no tool was named there is nothing to wait for. A session whose Mac app
 * is too old to take it is said so, not called "none open".
 */
export function planPlain(input: { sessions: ReadySession[]; outdated: SessionTool[] }): PlainPlan {
  const { sessions, outdated } = input;
  if (sessions.length === 0) {
    return outdated.length > 0
      ? { kind: "refuse", tool: outdated[0], reason: OLD_APP_REASON }
      : { kind: "refuse", tool: "claude", reason: NO_SESSION_OPEN_REASON };
  }
  if (sessions.length === 1) return { kind: "straight", tool: sessions[0].tool, sid: sessions[0].sid, label: targetLabel(sessions, sessions[0].sid) };
  return { kind: "choose", tool: sessions[0].tool, anyTool: true, options: choiceLabels(sessions) };
}

export { handoverStatusText, type HandoverStatusInput, type HandoverState } from "./handover-status";
import type { HandoverState } from "./handover-status";

export const OLD_APP_REASON = "the VibeCodes app on that Mac needs updating. Update it, resume it, then send this again";

/** Tools the owner has open on this project whose Mac app is too old to take a message. */
export function outdatedTools(rows: SessionRow[], now = Date.now()): SessionTool[] {
  const out = new Set<SessionTool>();
  for (const r of rows) {
    if (r.status !== "active" || Date.parse(r.expires_at) <= now) continue;
    if (r.agent !== "claude" && r.agent !== "codex" && r.agent !== "antigravity") continue;
    if (!helperCanTakeChatHandover(r.chat_app_version)) out.add(r.agent);
  }
  return [...out];
}

export async function listReadySessions(service: Client, ownerId: string, ideaId: string): Promise<ReadySession[]> {
  return (await listSessionsForChat(service, ownerId, ideaId)).ready;
}

export async function listSessionsForChat(
  service: Client,
  ownerId: string,
  ideaId: string,
): Promise<{ ready: ReadySession[]; choosable: (ReadySession & { closed: boolean })[]; outdated: SessionTool[] }> {
  const { data, error } = await service
    .from("terminal_sessions")
    .select("sid, agent, status, expires_at, chat_ready_at, chat_app_version, chat_machine, chat_state, machine_label, display_name, auto_name, task_title, created_at")
    .eq("user_id", ownerId)
    .eq("idea_id", ideaId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Could not read your sessions: ${error.message}`);
  const rows = (data ?? []) as SessionRow[];
  return { ready: readySessions(rows), choosable: choosableSessions(rows), outdated: outdatedTools(rows) };
}

/**
 * With NO session open there is no app version to check, so this guesses from the person's most
 * recent session that recorded one, on any of their projects (ended sessions keep it). A failed read
 * answers false: say nothing about sessions rather than something untrue.
 */
export async function appGuessRecent(service: Client, ownerId: string): Promise<boolean> {
  const { data, error } = await service
    .from("terminal_sessions")
    .select("chat_app_version")
    .eq("user_id", ownerId)
    .not("chat_app_version", "is", null)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) return false;
  return helperCanTakeChatHandover((data as { chat_app_version: string | null }[] | null)?.[0]?.chat_app_version);
}

/**
 * The one test for "this person can use sessions from the chat" (the website's sessionsOffered, on
 * the server for Telegram): a session that can take a message is open, or none is open at all and
 * their last session ran a Mac app that can. Only an old app open, or no session ever, is false.
 */
export async function sessionsOffered(service: Client, ownerId: string, listed: { ready: ReadySession[]; outdated: SessionTool[] }): Promise<boolean> {
  if (listed.ready.length > 0) return true;
  if (listed.outdated.length > 0) return false;
  return appGuessRecent(service, ownerId);
}

export interface RouteInput {
  messageId: string;
  ideaId: string;
  ownerId: string;
  /** The message's author. Only the owner's OWN message may be passed on. */
  authorId: string;
  postedVia: string;
  body: string;
  tools: SessionTool[];
  /** A session the owner chose in the form (website) before sending. */
  chosenSid?: string | null;
  /** One picked session per named tool (the box asks once per tool that needs a choice). */
  chosenSids?: string[];
  /** The message replied to, if any. */
  replyToMessageId?: string | null;
  /**
   * Telegram only: pass a plain message (no @tool, not a reply) to the sender's own open session
   * when the sender is the only person on the project. Counted here, on the server, at send time.
   */
  plainTelegram?: boolean;
}

export interface RoutedHandover {
  id: string | null;
  tool: SessionTool;
  state: HandoverState | "choose";
  label: string | null;
  reason: string | null;
  options?: { sid: string; label: string }[];
  /** A plain Telegram message: the question lists every open session, whatever the tool. */
  anyTool?: boolean;
}

/** Only a person's own message typed on the website or sent from their linked Telegram. */
export function mayPassOn(i: { postedVia: string; authorId: string; ownerId: string }): boolean {
  return (i.postedVia === "board" || i.postedVia === "telegram") && i.authorId === i.ownerId;
}

async function overLimit(service: Client, sid: string): Promise<boolean> {
  const now = Date.now();
  const [min, hour] = await Promise.all(
    [60_000, 3_600_000].map((ms) =>
      service
        .from("team_chat_handovers")
        .select("id", { count: "exact", head: true })
        .eq("target_sid", sid)
        .gte("created_at", new Date(now - ms).toISOString()),
    ),
  );
  if (min.error || hour.error) return true; // cannot count: wait rather than pass on
  return (min.count ?? 0) >= HANDOVER_LIMIT_PER_MINUTE || (hour.count ?? 0) >= HANDOVER_LIMIT_PER_HOUR;
}

/**
 * People on the project (owner and collaborators; AI agents do not count), counted from the same
 * team list that decides who can see the chat. Null when it cannot be read: then nothing is passed on.
 */
export async function countTeamPeople(service: Client, ideaId: string): Promise<number | null> {
  try {
    const roster = await fetchChatRoster(service, ideaId);
    return roster.filter((m) => !m.is_bot).length;
  } catch {
    return null;
  }
}

async function routePlain(service: Client, input: RouteInput): Promise<RoutedHandover[]> {
  try {
    const people = await countTeamPeople(service, input.ideaId);
    if (people !== 1) return []; // two or more people, or the count failed: a tool must be named
    const { ready, outdated } = await listSessionsForChat(service, input.ownerId, input.ideaId);
    const plan = planPlain({ sessions: ready, outdated });
    // Say nothing about sessions to a person who cannot use them: the approved "no session is open"
    // reply is only for someone whose Mac app could take the message.
    if (plan.kind === "refuse" && !(plan.reason === NO_SESSION_OPEN_REASON && (await sessionsOffered(service, input.ownerId, { ready, outdated })))) return [];
    // "tool" is a stand-in on a question or a refusal (no tool was named); any_tool keeps every
    // visible line from naming it. It is the chosen session's real tool once one is picked.
    const base = { message_id: input.messageId, idea_id: input.ideaId, owner_id: input.ownerId, tool: plan.tool };
    if (plan.kind === "straight") {
      if (await overLimit(service, plan.sid)) {
        const reason = "too many messages passed on in a short time";
        return [{ id: await insertHandover(service, { ...base, state: "refused", reason, any_tool: true }), tool: plan.tool, state: "refused", label: null, reason, anyTool: true }];
      }
      const id = await insertHandover(service, { ...base, state: "waiting", target_sid: plan.sid, target_label: plan.label || null });
      if (id) await nudgeSessionForChat(input.ownerId, plan.sid);
      return [{ id, tool: plan.tool, state: "waiting", label: plan.label || null, reason: null }];
    }
    if (plan.kind === "choose") {
      const id = await insertHandover(service, { ...base, state: "choosing", any_tool: true });
      return [{ id, tool: plan.tool, state: "choose", label: null, reason: null, options: plan.options, anyTool: true }];
    }
    const id = await insertHandover(service, { ...base, state: "refused", reason: plan.reason, any_tool: true });
    return [{ id, tool: plan.tool, state: "refused", label: null, reason: plan.reason, anyTool: true }];
  } catch (e) {
    logger.error("Passing a plain chat message on failed", { error: e instanceof Error ? e.message : "unknown" });
    return [];
  }
}

/**
 * Plans and records the hand-overs for one saved message, then nudges the Mac app(s).
 * Called from server code only (the website's send action and the Telegram inbound handler),
 * never from a database trigger, so an AI post or a row inserted straight into the table can
 * never reach a session. Never throws: a failure here must not undo a saved message.
 */
export async function routeChatToSessions(service: Client, input: RouteInput): Promise<RoutedHandover[]> {
  if (!mayPassOn(input)) return [];
  if (input.plainTelegram) {
    // Only a plain Telegram message: no tool named, not a reply, typed by the person themselves.
    if (input.postedVia !== "telegram" || input.tools.length > 0 || input.replyToMessageId) return [];
    return routePlain(service, input);
  }
  try {
    const { ready: sessions, outdated } = await listSessionsForChat(service, input.ownerId, input.ideaId);

    // A reply to the message one of the owner's own sessions wrote goes to that session only.
    let reply: { sid: string; tool: SessionTool; outdated?: boolean } | null = null;
    if (input.replyToMessageId) {
      const { data: link } = await service
        .from("team_chat_message_sessions")
        .select("sid")
        .eq("message_id", input.replyToMessageId)
        .eq("user_id", input.ownerId)
        .maybeSingle();
      if (link?.sid) {
        const { data: sess } = await service
          .from("terminal_sessions")
          .select("agent, chat_app_version")
          .eq("sid", link.sid)
          .eq("user_id", input.ownerId)
          .eq("idea_id", input.ideaId)
          .maybeSingle();
        const tool = parseSessionTool(sess?.agent);
        if (tool) reply = { sid: link.sid, tool, outdated: !helperCanTakeChatHandover(sess?.chat_app_version) };
      }
    }

    // One chosen session per named tool. A tool with no pick (or a pick that is no longer open)
    // is planned as usual, so "@Claude @Codex" with one pick still passes on to both tools.
    let plans: HandoverPlan[];
    if (reply) {
      plans = planHandover({ tools: input.tools, sessions, reply, outdated });
    } else {
      const picks = [...(input.chosenSids ?? []), ...(input.chosenSid ? [input.chosenSid] : [])];
      plans = input.tools.flatMap((tool): HandoverPlan[] => {
        const chosen = sessions.find((x) => x.tool === tool && picks.includes(x.sid));
        if (!chosen) return planHandover({ tools: [tool], sessions, outdated });
        const label = targetLabel(sessions.filter((x) => x.tool === tool), chosen.sid);
        return [{ kind: "straight", tool, sid: chosen.sid, label }];
      });
    }

    const out: RoutedHandover[] = [];
    let offered: boolean | null = null;
    for (const plan of plans) {
      // "X isn't open on this project" only for a person who can use sessions at all; the
      // "needs updating" line (a session with an old app is open) is always kept.
      if (plan.kind === "refuse" && plan.reason === NO_SESSION_REASON(plan.tool)) {
        offered ??= await sessionsOffered(service, input.ownerId, { ready: sessions, outdated });
        if (!offered) continue;
      }
      const base = { message_id: input.messageId, idea_id: input.ideaId, owner_id: input.ownerId, tool: plan.tool };
      if (plan.kind === "straight") {
        if (await overLimit(service, plan.sid)) {
          const row = await insertHandover(service, { ...base, state: "refused", reason: "too many messages passed on in a short time" });
          out.push({ id: row, tool: plan.tool, state: "refused", label: null, reason: "too many messages passed on in a short time" });
          continue;
        }
        const id = await insertHandover(service, { ...base, state: "waiting", target_sid: plan.sid, target_label: plan.label || null });
        out.push({ id, tool: plan.tool, state: "waiting", label: plan.label || null, reason: null });
        if (id) await nudgeSessionForChat(input.ownerId, plan.sid);
      } else if (plan.kind === "choose") {
        const id = await insertHandover(service, { ...base, state: "choosing" });
        out.push({ id, tool: plan.tool, state: "choose", label: null, reason: null, options: plan.options });
      } else {
        const id = await insertHandover(service, { ...base, state: "refused", reason: plan.reason });
        out.push({ id, tool: plan.tool, state: "refused", label: null, reason: plan.reason });
      }
    }
    return out;
  } catch (e) {
    logger.error("Passing a chat message on failed", { error: e instanceof Error ? e.message : "unknown" });
    return input.tools.map((tool) => ({ id: null, tool, state: "refused" as const, label: null, reason: "something went wrong passing it on" }));
  }
}

async function insertHandover(
  service: Client,
  row: Database["public"]["Tables"]["team_chat_handovers"]["Insert"],
): Promise<string | null> {
  const { data, error } = await service.from("team_chat_handovers").insert(row).select("id").maybeSingle();
  if (error) {
    // 23505: this message already has a hand-over for this tool (a repeated send). Nothing more to do.
    if (error.code !== "23505") logger.error("Could not record a hand-over", { error: error.message });
    return null;
  }
  return data?.id ?? null;
}

/** Cancel one still-waiting hand-over the owner no longer wants (the "Don't pass it on" button). */
export async function cancelHandover(service: Client, id: string, ownerId: string): Promise<boolean> {
  const { data } = await service
    .from("team_chat_handovers")
    .update({ state: "cancelled", reason: "owner" })
    .eq("id", id)
    .eq("owner_id", ownerId)
    .in("state", ["choosing", "waiting"])
    .select("id");
  return (data?.length ?? 0) > 0;
}

/**
 * The tab name of the session that wrote each of these messages (card 1158 follow-up: a reply
 * says which tab it came from). Only the server knows which session wrote a message, and only a
 * session of this project whose owner matches the recorded one is named. Anything not found, or a
 * failed read, is left out: the reply then shows without a tab name.
 */
export async function sessionTabNamesForMessages(
  service: Client,
  ideaId: string,
  messageIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = Array.from(new Set(messageIds)).slice(0, 200);
  if (ids.length === 0) return out;
  const { data: links, error } = await service
    .from("team_chat_message_sessions")
    .select("message_id, sid, user_id")
    .in("message_id", ids);
  if (error) {
    logger.warn("Could not read which sessions wrote chat messages", { error: error.message });
    return out;
  }
  if (!Array.isArray(links) || links.length === 0) return out;
  const sids = Array.from(new Set(links.map((l) => l.sid)));
  const { data: rows, error: rowsErr } = await service
    .from("terminal_sessions")
    .select("sid, user_id, display_name, auto_name, task_title")
    .eq("idea_id", ideaId)
    .in("sid", sids);
  if (rowsErr) {
    logger.warn("Could not read session names for chat messages", { error: rowsErr.message });
    return out;
  }
  const bySid = new Map((Array.isArray(rows) ? rows : []).map((r) => [r.sid, r]));
  for (const l of links) {
    const r = bySid.get(l.sid);
    if (!r || r.user_id !== l.user_id) continue;
    // A session with no name is left out, so its message is signed with the tool alone. No part
    // of a session's id is shown (Nick, 29 Dec, replacing his choice of 21 Dec).
    const name = givenName(r);
    if (name) out.set(l.message_id, name);
  }
  return out;
}
