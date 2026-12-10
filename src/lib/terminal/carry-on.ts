// Card 1145: the page's half of "approving a step carries the waiting session on
// by itself". Mirror of terminal/shared/carry-on-frames.mjs (a drift test runs
// both over the same table). The page sends ONE whole keystroke frame in a
// private escape envelope; the Mac app never writes it to the terminal and builds
// the sentence itself from the card number, so the page can never send text.

export type CarryOnKind = "carry-on" | "redo" | "cancel";
export type CarryOnMode = "auto" | "manual";
export type CarryOnStatus = "held" | "delivered" | "unconfirmed" | "cancelled" | "refused";
export type CarryOnWhy = "busy" | "draft" | "asking" | "unknown";

export interface CarryOnRequest {
  kind: CarryOnKind;
  taskNumber: number;
  stepId: string;
  mode: CarryOnMode;
  /** The approval row's change time in whole seconds: tells one round of a step from the next. */
  at: number;
}

export interface CarryOnStatusMessage {
  stepId: string;
  at: number;
  s: CarryOnStatus;
  why: CarryOnWhy | null;
}

const KINDS: readonly string[] = ["carry-on", "redo", "cancel"];
const MODES: readonly string[] = ["auto", "manual"];
const STATUSES: readonly string[] = ["held", "delivered", "unconfirmed", "cancelled", "refused"];
const WHYS: readonly string[] = ["busy", "draft", "asking", "unknown"];
const MAX_CARD_NUMBER = 999_999_999;
const MAX_AT = 99_999_999_999;
const MAX_STATUS_FRAME = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function wholeNumber(n: unknown, max: number): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;
}

/** The request frame, or null when any field is not allowed. */
export function encodeCarryOnRequest(req: CarryOnRequest): string | null {
  const { kind, taskNumber, stepId, mode, at } = req ?? ({} as Partial<CarryOnRequest>);
  if (!KINDS.includes(kind) || !MODES.includes(mode)) return null;
  if (!wholeNumber(taskNumber, MAX_CARD_NUMBER) || (kind !== "cancel" && taskNumber < 1)) return null;
  if (!wholeNumber(at, MAX_AT)) return null;
  if (typeof stepId !== "string" || !UUID_RE.test(stepId)) return null;
  return `\x1b_vibecodes;${kind};${taskNumber};${stepId};${mode};${at}\x1b\\`;
}

/** The step's change time as the whole seconds the frame carries (0 when unreadable). */
export function carryOnRound(updatedAt: string | null | undefined): number {
  const ms = updatedAt ? Date.parse(updatedAt) : NaN;
  return Number.isFinite(ms) && ms > 0 ? Math.min(Math.floor(ms / 1000), MAX_AT) : 0;
}

export function isCarryOnStatusFrame(text: string): boolean {
  return text.length <= MAX_STATUS_FRAME && text.startsWith('{"t":"carry-on-status"');
}

/** A status frame from the Mac app, or null for anything that is not exactly one. */
export function parseCarryOnStatusFrame(text: string): CarryOnStatusMessage | null {
  if (typeof text !== "string" || !isCarryOnStatusFrame(text)) return null;
  try {
    const msg = JSON.parse(text) as Record<string, unknown>;
    if (typeof msg.step !== "string" || !UUID_RE.test(msg.step)) return null;
    if (!wholeNumber(msg.at, MAX_AT)) return null;
    if (typeof msg.s !== "string" || !STATUSES.includes(msg.s)) return null;
    const why = msg.why === undefined ? null : msg.why;
    if (why !== null && (typeof why !== "string" || !WHYS.includes(why))) return null;
    return { stepId: msg.step, at: msg.at, s: msg.s as CarryOnStatus, why: why as CarryOnWhy | null };
  } catch {
    return null;
  }
}
