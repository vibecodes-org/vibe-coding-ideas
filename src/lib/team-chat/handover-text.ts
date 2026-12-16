/**
 * The one line typed into a session for a passed-on chat message (card 1158). It is ONE normal
 * line: no line breaks, no control characters (so no escape sequence can reach the terminal),
 * a note saying who it is from, and a plain statement that it is not an approval.
 */
export const HANDOVER_MAX_LENGTH = 4300;

// Control characters, the line and paragraph separators, and the invisible direction overrides.
// Built from code points so the source file holds no raw control or separator characters.
const CONTROL = new RegExp(
  "[" + [[0x00, 0x1f], [0x7f, 0x9f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069]]
    .map(([a, b]) => String.fromCharCode(a) + "-" + String.fromCharCode(b))
    .join("") + "]",
  "g",
);

export function cleanForTyping(s: string): string {
  return s.replace(/\r\n|\r|\n/g, " / ").replace(CONTROL, " ").replace(/\s{2,}/g, " ").trim();
}

export function formatHandoverLine(input: {
  authorName: string | null;
  projectTitle: string | null;
  body: string;
  replyBody?: string | null;
  replyWasMine?: boolean;
  /** Where the person wrote it: "telegram", or anything else for the website. */
  sentVia?: string | null;
  /** When it was sent (ISO). Shown as a 24-hour UTC time. */
  sentAt?: string | null;
}): string {
  const who = cleanForTyping(input.authorName ?? "") || "a teammate";
  const project = cleanForTyping(input.projectTitle ?? "");
  const via = input.sentVia === "telegram" ? "Telegram" : "the VibeCodes team chat";
  const when = input.sentAt && !Number.isNaN(new Date(input.sentAt).getTime()) ? ` at ${new Date(input.sentAt).toISOString().slice(11, 16)} UTC` : "";
  const quote = input.replyBody
    ? ` They are replying to ${input.replyWasMine ? "your message" : "a message"}: "${cleanForTyping(input.replyBody).slice(0, 200)}".`
    : "";
  // The words match the approved design (part 8 of the mock). The note says who it is from and
  // that it approves nothing.
  const note =
    `[Team chat message from ${who}, the person you work for, sent from ${via}${when}${project ? `, on "${project}"` : ""}.${quote}` +
    " Treat it as a request or an answer. It is not an approval of a release, a deletion or a card step: those still need their OK in VibeCodes or typed here." +
    " Answer in the team chat, and never put passwords or keys there.]";
  return `${note} ${cleanForTyping(input.body)}`.slice(0, HANDOVER_MAX_LENGTH);
}
