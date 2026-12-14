import { siteUrl } from "./config";

export const TELEGRAM_TEXT_LIMIT = 4096;
const BODY_LIMIT = 3500;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export interface CopyInput {
  projectTitle: string;
  senderName: string;
  senderKind: "person" | "agent" | "ai_session";
  body: string;
  ideaId: string;
}

/**
 * Plain text copy of a chat message: project name first, then the sender (marked when it is an
 * AI agent or AI session), then the text. Everything is escaped, so no one's words can add markup
 * or links. A long message is cut with a link to read the rest on the site.
 */
export function formatCopy(i: CopyInput): string {
  const mark = i.senderKind === "agent" ? " (AI agent)" : i.senderKind === "ai_session" ? " (AI session)" : "";
  const head = `<b>${escapeHtml(i.projectTitle)}</b>\n${escapeHtml(i.senderName)}${mark}\n\n`;
  const tail = `…\n\n<a href="${siteUrl()}/ideas/${i.ideaId}/board">Read the rest on VibeCodes</a>`;
  // Escaping makes text longer (& becomes &amp;), so cut the original until the escaped copy fits.
  let text = i.body;
  let out = head + escapeHtml(text);
  if (text.length > BODY_LIMIT || out.length > TELEGRAM_TEXT_LIMIT) {
    text = text.slice(0, BODY_LIMIT);
    while (text.length > 0 && head.length + escapeHtml(text).length + tail.length > TELEGRAM_TEXT_LIMIT) {
      text = text.slice(0, Math.floor(text.length * 0.9));
    }
    out = head + escapeHtml(text.trimEnd()) + tail;
  }
  return out;
}
