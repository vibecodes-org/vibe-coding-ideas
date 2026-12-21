import { siteUrl } from "./config";
import { sessionLabel, type SessionTool } from "@/lib/team-chat/session-label";

export const TELEGRAM_TEXT_LIMIT = 4096;
const BODY_LIMIT = 3500;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Cuts to at most max characters without leaving half an emoji (or a dangling joiner) at the end. */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = s.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1); // first half of a pair
  while (out.endsWith("\u200d")) out = out.slice(0, -1); // a joiner with nothing after it
  return out;
}

export interface CopyInput {
  projectTitle: string;
  senderName: string;
  senderKind: "person" | "agent" | "ai_session";
  /** Which AI tool an AI session post came from, when it was proven; names the sender like the chat does. */
  sessionTool?: SessionTool | null;
  /** The tab name of the session that wrote it, when known (card 1158 follow-up). */
  sessionName?: string | null;
  body: string;
  ideaId: string;
}

/**
 * Copy of a chat message: project name first (bold), then the sender (bold, marked when it is an
 * AI agent or AI session), then the text. Everything is escaped, so no one's words can add markup
 * or links. A long message is cut with a link to read the rest on the site.
 */
export function formatCopy(i: CopyInput): string {
  const named = i.senderKind === "ai_session" && !!i.sessionTool;
  const tab = named ? i.sessionName?.trim() : "";
  const label = named ? sessionLabel({ tool: i.sessionTool ?? null, ownerName: i.senderName }) : i.senderName;
  const sender = tab ? `${label} · ${tab}` : label;
  const mark = named ? " (AI)" : i.senderKind === "agent" ? " (AI agent)" : i.senderKind === "ai_session" ? " (AI session)" : "";
  const head = `<b>${escapeHtml(i.projectTitle)}</b>\n<b>${escapeHtml(sender)}</b>${mark}\n\n`;
  const tail = `…\n\n<a href="${siteUrl()}/ideas/${i.ideaId}/board">Read the rest on VibeCodes</a>`;
  // Escaping makes text longer (& becomes &amp;), so cut the original until the escaped copy fits.
  let text = i.body;
  let out = head + escapeHtml(text);
  if (text.length > BODY_LIMIT || out.length > TELEGRAM_TEXT_LIMIT) {
    text = cutText(text, BODY_LIMIT);
    while (text.length > 0 && head.length + escapeHtml(text).length + tail.length > TELEGRAM_TEXT_LIMIT) {
      text = cutText(text, Math.floor(text.length * 0.9));
    }
    out = head + escapeHtml(text.trimEnd()) + tail;
  }
  return out;
}
