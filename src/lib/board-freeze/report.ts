// What a board freeze report may contain (card 677c6ddf). Shared by the
// browser recorder and the route that logs it.
//
// The allowlist is the privacy rule: only fixed words, numbers, yes/no values
// and names that come from our own code get through. Anything else is dropped,
// so card, comment or terminal text can't reach the log even by mistake.

export const FREEZE_KINDS = ["dead_click", "focus_taken", "locked_up", "locked_up_until_reload"] as const;
export type FreezeKind = (typeof FREEZE_KINDS)[number];

/** Where something is on the page. Never which card. */
export const PLACES = ["terminal", "dialog", "menu", "chat", "header", "board", "page", "other"] as const;
export type Place = (typeof PLACES)[number];
const FOCUS_WORDS = [...PLACES, ...PLACES.map((p) => `${p}:typing` as const), "none"] as const;
export type FocusWord = (typeof FOCUS_WORDS)[number];

export interface FreezeReport {
  id: string;
  kind: FreezeKind;
  /** Board address without the card: /ideas/<id>/board */
  path: string;
  /** Browser clock, ms. */
  at: number;

  // What was clicked
  clickedTag?: string;
  clickedRole?: string;
  clickedSlot?: string;
  clickedPlace?: Place;
  /** Clicks made while waiting to see if the first one did anything. */
  clicksWhileWaiting?: number;
  waitedMs?: number;
  /** Something on the page cancelled the click before it got to the board. */
  clickSwallowed?: boolean;
  /** The page was set to ignore clicks (a leftover overlay). */
  pageIgnoringClicks?: boolean;
  /** The click changed the address or sent a request, but nothing on screen changed. */
  addressChanged?: boolean;
  requestSent?: boolean;
  /** They hard-refreshed before the wait was over. */
  reloadedWhileWaiting?: boolean;
  /** Can React still update the screen: for a click, and for background work. */
  screenUpdates?: boolean;
  backgroundUpdates?: boolean;

  // Keyboard focus
  focusBefore?: FocusWord;
  focusAfter?: FocusWord;
  focusTrail?: FocusWord[];
  /** Lock-ups: what has the cursor once the page recovers, or had it up to 2 seconds before it stopped for good. */
  focusNow?: FocusWord;

  // Lock-ups
  busyMs?: number;
  longestMs?: number;
  script?: string;
  scriptFunction?: string;
  trigger?: string;
  /** locked_up_until_reload: last sign of life to the reload. */
  silentMs?: number;
  msSinceClick?: number;

  // What the page was waiting for
  pagesWaiting?: number;
  oldestPageMs?: number;
  pagesHalfReceived?: number;
  savesWaiting?: number;
  oldestSaveMs?: number;
  savesHalfReceived?: number;
  otherWaiting?: number;
  /** The address changed after the oldest page request went out (see docs/notes/677c6ddf.md). */
  addressChangedWhileWaiting?: boolean;

  // Surroundings
  terminalPresent?: boolean;
  terminalOpen?: boolean;
  cardOpen?: boolean;
  dialogsOpen?: number;
  menusOpen?: number;
  dragging?: boolean;
  online?: boolean;
  /** Since the laptop seems to have woken up. */
  secondsSinceWake?: number;
  /** It may not have slept: the browser may have suspended this hidden tab, or the page may have locked up. */
  wakeUncertain?: boolean;
  /** How long the page was hidden, the last time it was. */
  hiddenSeconds?: number;
  /** The longest time nothing on the page ran since then. About 2 is normal, and up to about 60 while hidden. */
  longestGapSeconds?: number;
  secondsSinceOnline?: number;
  secondsSinceVisible?: number;
  pageAgeSeconds?: number;
}

export const MAX_REPORT_BYTES = 8_000;

type Check = (v: unknown) => unknown;
const num: Check = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e14 ? Math.round(v) : undefined);
const bool: Check = (v) => (typeof v === "boolean" ? v : undefined);
const word = (list: readonly string[]): Check => (v) => (typeof v === "string" && list.includes(v) ? v : undefined);
const shape = (re: RegExp): Check => (v) => (typeof v === "string" && re.test(v) ? v : undefined);

// Names written by developers: tag names, roles, data-slot values. No spaces,
// so a sentence can't pass.
const codeName = shape(/^[a-z][a-z0-9-]{0,39}$/);

const CHECKS: Record<keyof FreezeReport, Check> = {
  id: shape(/^[a-z0-9]{6,20}$/),
  kind: word(FREEZE_KINDS),
  path: shape(/^\/ideas\/[0-9a-f-]{36}\/board$/),
  at: num,
  clickedTag: codeName,
  clickedRole: codeName,
  clickedSlot: codeName,
  clickedPlace: word(PLACES),
  clicksWhileWaiting: num,
  waitedMs: num,
  clickSwallowed: bool,
  pageIgnoringClicks: bool,
  addressChanged: bool,
  requestSent: bool,
  reloadedWhileWaiting: bool,
  screenUpdates: bool,
  backgroundUpdates: bool,
  focusBefore: word(FOCUS_WORDS),
  focusAfter: word(FOCUS_WORDS),
  focusTrail: (v) => {
    if (!Array.isArray(v)) return undefined;
    const ok = v.filter((f) => (FOCUS_WORDS as readonly unknown[]).includes(f)).slice(0, 6);
    return ok.length ? ok : undefined;
  },
  focusNow: word(FOCUS_WORDS),
  busyMs: num,
  longestMs: num,
  script: shape(/^(?:\/_next\/[\w./%@~-]{1,150}|extension|other)$/),
  scriptFunction: shape(/^[\w$.]{1,60}$/),
  trigger: codeName,
  silentMs: num,
  msSinceClick: num,
  pagesWaiting: num,
  oldestPageMs: num,
  pagesHalfReceived: num,
  savesWaiting: num,
  oldestSaveMs: num,
  savesHalfReceived: num,
  otherWaiting: num,
  addressChangedWhileWaiting: bool,
  terminalPresent: bool,
  terminalOpen: bool,
  cardOpen: bool,
  dialogsOpen: num,
  menusOpen: num,
  dragging: bool,
  online: bool,
  secondsSinceWake: num,
  wakeUncertain: bool,
  hiddenSeconds: num,
  longestGapSeconds: num,
  secondsSinceOnline: num,
  secondsSinceVisible: num,
  pageAgeSeconds: num,
};

/** Keep only allowed fields with allowed values. Null when it isn't a report at all. */
export function cleanFreezeReport(raw: unknown): FreezeReport | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(CHECKS) as (keyof FreezeReport)[]) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = CHECKS[key](input[key]);
    if (value !== undefined) out[key] = value;
  }
  if (!out.kind || !out.path || !out.id || out.at === undefined) return null;
  return out as unknown as FreezeReport;
}
