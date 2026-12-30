// The one rule for what a terminal session is called. Every surface that shows
// a session's name (the dock tab, the chooser's live and recent rows, My
// Sessions, the hidden-sessions note, the pop-out window title, aria
// announcements, team chat and Telegram) goes through it, so the same session
// reads the same everywhere. `deriveTabLabel` (terminal-tabs.ts) delegates here.
//
// Order:
//   1. the name a person typed (`terminal_sessions.display_name`)
//   2. the name the session gave itself (`terminal_sessions.auto_name`)
//   3. the title of the card it was launched from
//   4. when it started: "Session · 14:32", or "Session · 28 Dec, 09:15" on
//      another day
//
// The automatic name sits above the card title so that asking a card session
// to rename itself works. A name never contains part of the session's id.

export interface ResolveSessionNameInput {
  /** The person's own name for this session. Wins over everything when not blank. */
  displayName?: string | null;
  /** The name the session gave itself. */
  autoName?: string | null;
  /** Captured at launch from the task card the session started on, if any. */
  taskTitle?: string | null;
  /** When the session started: a millisecond time, or the database's text time. */
  startedAt?: number | string | null;
  /**
   * False only for a session whose own board was never recorded (see
   * terminal-tabs.ts's `resolveTabBoardIdentity`): an unnamed one then reads
   * "Board not recorded · 14:32". Defaults to true.
   */
  boardKnown?: boolean;
  /** The current time, for tests. */
  now?: number;
}

/**
 * When a session started, in the viewer's own clock and 12/24-hour style:
 * the time alone if that was today, else the day too. Null when unknown.
 */
export function sessionStartWording(startedAt: number | string | null | undefined, now: number = Date.now()): string | null {
  if (startedAt === null || startedAt === undefined) return null;
  const started = new Date(startedAt);
  if (Number.isNaN(started.getTime())) return null;
  const time = started.toLocaleTimeString(undefined, { timeStyle: "short" });
  if (started.toDateString() === new Date(now).toDateString()) return time;
  return `${started.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
}

export function resolveSessionName(input: ResolveSessionNameInput): string {
  const name = input.displayName?.trim() || input.autoName?.trim() || input.taskTitle?.trim();
  if (name) return name;
  const what = input.boardKnown === false ? "Board not recorded" : "Session";
  const started = sessionStartWording(input.startedAt, input.now);
  return started ? `${what} · ${started}` : what;
}
