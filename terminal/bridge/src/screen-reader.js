// Card 1139: when no hook has told the bridge whether an agent is idle (a
// reopened Codex tab sends none until someone types), the only evidence is the
// screen. Silence alone is NOT evidence: a choice screen (folder trust, "update
// available", a permission question) is silent too, and pasting a message plus
// Enter would answer it. So a tab counts as free only when its EMPTY input
// prompt is visibly the last thing on screen and no choice is showing.
//
// There is no terminal emulator in the bridge, so this reads the tail of the
// output stream with the escape codes stripped. It errs toward "not sure":
// anything it cannot read means the message is held.
//
// Agents: Claude (the `>` / `❯` input box, footer "? for shortcuts") and Codex
// (the `›` prompt, footer "N% context left" / "? for shortcuts"). Antigravity's
// idle prompt is not recognised, so it is never judged by its screen; it keeps
// relying on its Stop hook.

export const SCREEN_TAIL_MAX = 8000;

const ESC = String.fromCharCode(27);
// eslint-disable-next-line no-control-regex
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const CLEAR = /\x1b\[[23]J/;
// Cursor moves and line erases start a new line; colours and modes vanish.
// eslint-disable-next-line no-control-regex
const CSI_MOVE = /\x1b\[[0-9;?]*[ABCDEFGHfdKLM]/g;
// eslint-disable-next-line no-control-regex
const CSI_OTHER = /\x1b\[[0-9;?<>]*[ -/]*[@-~]/g;

/**
 * Add output to the rolling tail (a string). A full-screen clear starts it over.
 * @param {string} tail @param {string} data
 */
export function appendScreen(tail, data) {
  let t = tail;
  const parts = String(data).split(CLEAR);
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) t = "";
    t += parts[i];
  }
  return t.length > SCREEN_TAIL_MAX * 2 ? t.slice(-SCREEN_TAIL_MAX) : t;
}

/** The tail as plain lines, blank ones dropped. */
export function screenLines(tail) {
  return tail
    .replace(OSC, "")
    .replace(CSI_MOVE, "\n")
    .replace(CSI_OTHER, "")
    .replace(new RegExp(`${ESC}.`, "g"), "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim() !== "");
}

// A choice screen: numbered options, a selection arrow on a numbered row, or
// the words that go with answering a question, or a running turn's "esc to interrupt".
const CHOICE_PATTERNS = [
  /^\s*[│|]?\s*[›>❯▶]?\s*\d+[.)]\s+\S/, // "1. Yes, proceed", "› 1. Update now"
  /press enter to/i,
  /enter to (confirm|continue|select)/i,
  /esc to (cancel|exit|go back)/i,
  /\(y\/n\)|\[y\/n\]/i,
  /do you trust/i,
  /do you want to/i,
  /would you like to/i,
  /update available/i,
  /allow .* to/i,
  /esc to interrupt/i, // a turn is running (its working line stays on screen)
  /yes, (proceed|and don)/i,
];

// Codex's status line(s) between its prompt and footer (seen live, 10 Dec 2026).
const CODEX_STATUS_LINES_MAX = 2;

/**
 * What the screen shows.
 *   "prompt"  an empty input prompt is the last thing on screen, nothing is being asked
 *   "choice"  a question or menu is showing
 *   "other"   anything else, including "cannot tell"
 * @param {string} tail @param {string} agent
 * @returns {"prompt" | "choice" | "other"}
 */
export function readScreen(tail, agent) {
  if (agent !== "claude" && agent !== "codex") return "other";
  const lines = screenLines(tail);
  if (lines.length === 0) return "other";
  const recent = lines.slice(-14);
  if (recent.some((l) => CHOICE_PATTERNS.some((re) => re.test(l)))) return "choice";
  const last = lines.slice(-5);
  const footer = last.some((l) => /\? for shortcuts|\d+% context left|context left/i.test(l));
  if (!footer) return "other";
  const promptRe =
    agent === "codex"
      ? /^\s*›(\s.*)?$/ // Codex shows a dim suggestion after the arrow; typed text is tracked by the draft flag
      : /^\s*[│|]?\s*[>❯]\s*[│|]?\s*$/; // Claude's box must be empty
  // The prompt row must come before the footer, with nothing else between but frame lines.
  const footerIdx = last.findIndex((l) => /\? for shortcuts|context left/i.test(l));
  const before = last.slice(0, footerIdx < 0 ? last.length : footerIdx);
  const promptIdx = before.map((l) => promptRe.test(l)).lastIndexOf(true);
  if (promptIdx < 0) return "other";
  const between = before.slice(promptIdx + 1);
  const frame = /^[\s╭╮╰╯─│|+\-]*$/;
  // Current Codex draws its status line (model, folder, branch) between the
  // prompt and the footer: allow a couple of plain lines there, Codex only.
  // Claude's box has nothing between it and the footer, so it stays strict.
  const plain = between.filter((l) => !frame.test(l));
  return plain.length <= (agent === "codex" ? CODEX_STATUS_LINES_MAX : 0) ? "prompt" : "other";
}
