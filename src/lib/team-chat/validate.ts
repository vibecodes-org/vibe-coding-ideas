import { z } from "zod";

export const TEAM_CHAT_MAX_LENGTH = 4000;

/** A message body: trimmed, 1 to 4,000 characters. */
export const teamChatBodySchema = z
  .string()
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1, "Write a message first")
      .max(TEAM_CHAT_MAX_LENGTH, `Messages can be at most ${TEAM_CHAT_MAX_LENGTH} characters`)
  );

/**
 * A message body when pictures may be the whole message: empty words are fine when at least one
 * picture comes with them. Returns the trimmed body, or an error message to show.
 */
export function checkBodyWithPictures(body: string, pictureCount: number): { ok: true; body: string } | { ok: false; error: string } {
  if (pictureCount > 0 && body.trim() === "") return { ok: true, body: "" };
  const parsed = teamChatBodySchema.safeParse(body);
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, error: parsed.error.issues[0]?.message ?? "Write a message first" };
}

export interface ChatRosterMember {
  id: string;
  full_name: string | null;
  is_bot: boolean;
  notification_preferences?: { team_chat_mentions?: boolean } | null;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Finds "@Full Name" mentions of team members (people and agents) in a body.
 * Longest names win ("@Ann Lee" beats "@Ann"), matching is case-insensitive,
 * and the name must end at a word boundary. Names that are not on the team
 * match nothing.
 */
export function extractMentions(body: string, roster: ChatRosterMember[]): string[] {
  const named = roster
    .filter((m) => m.full_name && m.full_name.trim())
    .sort((a, b) => b.full_name!.trim().length - a.full_name!.trim().length);
  const lower = body.toLowerCase();
  const found = new Set<string>();
  for (let at = lower.indexOf("@"); at !== -1; at = lower.indexOf("@", at + 1)) {
    if (at > 0 && WORD_CHAR.test(body[at - 1])) continue; // part of an email address
    for (const m of named) {
      const name = m.full_name!.trim().toLowerCase();
      const end = at + 1 + name.length;
      if (!lower.startsWith(name, at + 1)) continue;
      if (end < lower.length && WORD_CHAR.test(body[end])) continue;
      found.add(m.id);
      break;
    }
  }
  return [...found];
}

const TOOL_MENTION_NAMES = { claude: "claude", codex: "codex", antigravity: "antigravity" } as const;
export type ToolMention = keyof typeof TOOL_MENTION_NAMES;

/**
 * Finds "@Claude", "@Codex" and "@Antigravity" in a body: a request to pass the message on to
 * one of the author's own AI sessions. A name held by a person or agent on the team is theirs
 * (an agent called "Codex" is mentioned, not a session), so nothing comes back for it.
 */
export function extractToolMentions(body: string, roster: ChatRosterMember[]): ToolMention[] {
  const taken = new Set(roster.map((m) => (m.full_name ?? "").trim().toLowerCase()).filter(Boolean));
  const lower = body.toLowerCase();
  const found = new Set<ToolMention>();
  for (let at = lower.indexOf("@"); at !== -1; at = lower.indexOf("@", at + 1)) {
    if (at > 0 && WORD_CHAR.test(body[at - 1])) continue;
    for (const name of Object.keys(TOOL_MENTION_NAMES) as ToolMention[]) {
      const end = at + 1 + name.length;
      if (!lower.startsWith(name, at + 1)) continue;
      if (end < lower.length && WORD_CHAR.test(body[end])) continue;
      // A teammate whose full name starts with the tool name ("@Claude Smith") is a person.
      const heldByTeammate = [...taken].some((n) => n === name || (n.startsWith(`${name} `) && lower.startsWith(n, at + 1)));
      if (!heldByTeammate) found.add(name);
      break;
    }
  }
  return [...found];
}

export type ChatSegment =
  | { type: "text"; text: string }
  | { type: "card"; number: number; text: string }
  | { type: "link"; href: string; text: string };

const TOKEN = /(https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"])|(#(\d{1,9}))/g;

/**
 * Splits plain text into text, web links and #123 card references. A card
 * reference only becomes a link when that number is a card on this board.
 */
export function linkifyChat(body: string, cardNumbers: ReadonlySet<number>): ChatSegment[] {
  const out: ChatSegment[] = [];
  let last = 0;
  for (const m of body.matchAll(TOKEN)) {
    const idx = m.index ?? 0;
    if (m[2] && idx > 0 && WORD_CHAR.test(body[idx - 1])) continue;
    if (m[2] && !cardNumbers.has(Number(m[3]))) continue;
    if (idx > last) out.push({ type: "text", text: body.slice(last, idx) });
    if (m[1]) out.push({ type: "link", href: m[1], text: m[1] });
    else out.push({ type: "card", number: Number(m[3]), text: m[2] });
    last = idx + m[0].length;
  }
  if (last < body.length) out.push({ type: "text", text: body.slice(last) });
  return out;
}

/** Split a search snippet using the <<match>> markers the search function emits. */
export function splitSnippet(snippet: string): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let last = 0;
  for (const m of snippet.matchAll(/<<([\s\S]*?)>>/g)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push({ text: snippet.slice(last, idx), hit: false });
    parts.push({ text: m[1], hit: true });
    last = idx + m[0].length;
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), hit: false });
  return parts;
}

/**
 * The @ list in team chat: names containing what was typed, never yourself, with the
 * project's people first and its agents after (the approved mock). Keeps each group's
 * original order.
 */
export function mentionCandidates<T extends { id: string; full_name: string | null; is_bot: boolean }>(
  roster: T[],
  query: string,
  currentUserId: string
): T[] {
  const q = query.toLowerCase();
  const hits = roster.filter((m) => m.id !== currentUserId && m.full_name?.toLowerCase().includes(q));
  return [...hits.filter((m) => !m.is_bot), ...hits.filter((m) => m.is_bot)];
}
