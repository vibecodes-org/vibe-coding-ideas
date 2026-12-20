import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import { fetchChatRoster } from "@/lib/team-chat/post";
import { listSessionsForChat, choiceLabels } from "@/lib/team-chat/handover";
import { orderMentions } from "@/lib/team-chat/mention-order";
import { SESSION_TOOL_NAMES } from "@/lib/team-chat/session-label";
import { cutText, escapeHtml } from "./telegram/format";

type Client = SupabaseClient<Database>;

export const PICK_PAGE_SIZE = 8;

/** One button in the /team list: a person, an AI agent or one of the person's own open sessions. */
export interface PickEntry {
  /** "u<first 8 of the user id>" or "s<first 8 of the session id>": what the button carries. */
  key: string;
  ideaId: string;
  ideaTitle: string;
  kind: "person" | "agent" | "session";
  /** What goes in front of the words: "@Full Name", or "@Claude" for a session. */
  mention: string;
  /** The button text without the project. */
  label: string;
  /** The picked session (a session entry only). */
  sid?: string;
  /** The tab name of a session, for the question line. */
  tab?: string;
}

/** An agent shows its job after its name; nothing is added when the job is empty or the same as the name. */
export function agentLabel(name: string, role: string | null | undefined): string {
  const r = (role ?? "").trim();
  return r && r.toLowerCase() !== name.trim().toLowerCase() ? `${name} · ${r}` : name;
}

/** The sessions' bot-style name: "Claude on Tab" becomes "Claude · Tab". */
export const sessionButtonLabel = (label: string) => label.replace(/^(\S+) on /, "$1 · ");

/**
 * Everyone the person can write to on one project, in the website's order: people, then their
 * open sessions, then AI agents. The person is never listed. A failed read of the sessions only
 * drops them (logged); a failed read of the team throws.
 */
export async function buildEntries(db: Client, userId: string, project: { id: string; title: string }): Promise<{ entries: PickEntry[]; outdated: number }> {
  const roster = await fetchChatRoster(db, project.id);
  const others = roster
    .filter((m) => m.id !== userId && m.full_name?.trim())
    .sort((a, b) => a.full_name!.localeCompare(b.full_name!) || a.id.localeCompare(b.id));

  const botIds = others.filter((m) => m.is_bot).map((m) => m.id);
  const roles = new Map<string, string | null>();
  if (botIds.length) {
    const { data, error } = await db.from("bot_profiles").select("id, role").in("id", botIds);
    if (error) logger.warn("team picker: could not read agent roles", { error: error.message });
    for (const b of data ?? []) roles.set(b.id, b.role);
  }

  let sessions: { sid: string; tool: keyof typeof SESSION_TOOL_NAMES; label: string; tab: string }[] = [];
  let outdated = 0;
  try {
    const listed = await listSessionsForChat(db, userId, project.id);
    const labels = choiceLabels(listed.ready);
    sessions = listed.ready.map((s) => ({ sid: s.sid, tool: s.tool, label: labels.find((l) => l.sid === s.sid)?.label ?? SESSION_TOOL_NAMES[s.tool], tab: s.tab ?? s.machine ?? "" }));
    outdated = listed.outdated.length;
  } catch (e) {
    logger.warn("team picker: could not read sessions", { error: e instanceof Error ? e.message : "unknown" });
  }

  const base = { ideaId: project.id, ideaTitle: project.title };
  const entries = orderMentions(others, sessions).map((o): PickEntry => {
    if (o.kind === "session") {
      const s = o.session;
      return { ...base, key: `s${s.sid.slice(0, 8)}`, kind: "session", mention: `@${SESSION_TOOL_NAMES[s.tool]}`, label: sessionButtonLabel(s.label), sid: s.sid, tab: s.tab };
    }
    const u = o.user;
    const name = u.full_name!.trim();
    return { ...base, key: `u${u.id.slice(0, 8)}`, kind: u.is_bot ? "agent" : "person", mention: `@${name}`, label: u.is_bot ? agentLabel(name, roles.get(u.id)) : name };
  });
  return { entries, outdated };
}

/** Names containing the words, ignoring capitals, like the website's filter. Matches the button text, so a session matches on "claude" or its tab. */
export function filterEntries(entries: PickEntry[], query: string): PickEntry[] {
  const q = query.trim().toLowerCase();
  return q ? entries.filter((e) => e.label.toLowerCase().includes(q) || e.mention.toLowerCase().includes(q)) : entries;
}

/** The button text. Across several projects a person or agent ends with its project (a session's name already has it). */
export const entryButtonText = (e: PickEntry, showProject: boolean) =>
  cutText(showProject && e.kind !== "session" ? `${e.label} · ${e.ideaTitle}` : e.label, 60);

/**
 * A page of name buttons: 8 at a time with Back and More, and "Don't send it" on every page.
 * Callback data is at most 57 bytes (Telegram allows 64): `k:<row id>:<key>[.<project 8>]`.
 */
export function pickKeyboard(rowId: string, entries: PickEntry[], page: number, showProject: boolean) {
  const pages = Math.max(1, Math.ceil(entries.length / PICK_PAGE_SIZE));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const rows = entries.slice(at * PICK_PAGE_SIZE, (at + 1) * PICK_PAGE_SIZE).map((e) => [
    { text: entryButtonText(e, showProject), callback_data: `k:${rowId}:${e.key}${showProject ? `.${e.ideaId.slice(0, 8)}` : ""}` },
  ]);
  const nav: { text: string; callback_data: string }[] = [];
  if (at > 0) nav.push({ text: "Back", callback_data: `t:${rowId}:${at - 1}` });
  if (at < pages - 1) nav.push({ text: "More", callback_data: `t:${rowId}:${at + 1}` });
  if (nav.length) rows.push(nav);
  rows.push([{ text: "Don't send it", callback_data: `x:${rowId}` }]);
  return rows;
}

export const OUTDATED_NOTE = "Sessions that need the Mac app updated aren't listed.";

/** The line above the name list (HTML). */
export function listText(opts: { projectTitle?: string; query?: string; count: number; outdated: number }): string {
  const head = opts.query
    ? `${opts.count} names match "${escapeHtml(opts.query)}". Who is this for?`
    : `Who is this for on <b>${escapeHtml(opts.projectTitle ?? "")}</b>? People first, then your open coding sessions, then AI agents.`;
  return opts.outdated > 0 ? `${head}\n\n${OUTDATED_NOTE}` : head;
}

/** The bot's question after a pick (HTML). */
export function questionText(e: PickEntry): string {
  const name = escapeHtml(e.mention);
  return e.kind === "session"
    ? `Write your message for <b>${name}</b> (${escapeHtml(e.tab ?? "")}). It goes to <b>${escapeHtml(e.ideaTitle)}</b>'s chat and to that session.`
    : `Write your message for <b>${name}</b>. It goes to <b>${escapeHtml(e.ideaTitle)}</b>'s chat.`;
}

/** The reply bar's greyed hint, 1 to 64 characters: "Message for Atlas". */
export function placeholderFor(e: PickEntry): string {
  const first = e.mention.replace(/^@/, "").split(/\s+/)[0] || "them";
  return cutText(`Message for ${first}`, 64);
}
