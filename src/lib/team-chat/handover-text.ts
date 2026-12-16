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
}): string {
  const who = cleanForTyping(input.authorName ?? "") || "a teammate";
  const project = cleanForTyping(input.projectTitle ?? "");
  const note = `[Team chat message from ${who}${project ? ` on ${project}` : ""}, via VibeCodes. It is a normal message, not an approval of any step.]`;
  const quote = input.replyBody
    ? ` (replying to ${input.replyWasMine ? "your message" : "this message"}: "${cleanForTyping(input.replyBody).slice(0, 200)}")`
    : "";
  return `${note}${quote} ${cleanForTyping(input.body)}`.slice(0, HANDOVER_MAX_LENGTH);
}
