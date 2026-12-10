// Card 1145: approving (or sending back) a step on the website tells the
// waiting session to carry on by itself. This file is the shared, pure part:
//   - the request the page sends to the Mac app, inside the session's ordinary
//     (encrypted when the session has a key) keystroke stream, as ONE whole
//     frame in a private escape envelope the Mac app never writes to the
//     terminal;
//   - the two fixed sentences the Mac app types (it builds them itself from a
//     card number: the page can never send text);
//   - the status frame the Mac app sends back (held / delivered / ...).
// Mirrored for the page in src/lib/terminal/carry-on.ts (a drift test runs both).
//
// The status frame must NOT contain the substring "peer-message": the relay
// drops frames that do. A forged status can only hide or show a bar; it can
// never type anything.

export const CARRY_ON_REQUEST_KINDS = Object.freeze(["carry-on", "redo", "cancel"]);
export const CARRY_ON_MODES = Object.freeze(["auto", "manual"]);
export const CARRY_ON_STATUSES = Object.freeze(["held", "delivered", "unconfirmed", "cancelled", "refused"]);
export const CARRY_ON_WHY = Object.freeze(["busy", "draft", "asking", "unknown"]);

export const MAX_CARD_NUMBER = 999_999_999;
const MAX_STATUS_FRAME = 200;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
// APC: ESC _ ... ESC \  (a private "application program command"; terminals ignore it).
// `at` is the approval row's own change time in whole seconds. A step can go round
// again (sent back, redone, approved again), so a request is told apart by
// step AND this time: a repeat of the same one is ignored, a new round is not.
const REQUEST_RE = new RegExp(`^\\x1b_vibecodes;(carry-on|redo|cancel);([0-9]{1,9});(${UUID});(auto|manual);([0-9]{1,11})\\x1b\\\\$`);

function validNumber(n) {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_CARD_NUMBER;
}
function validAt(n) {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 99_999_999_999;
}

/**
 * @param {{ kind: string, taskNumber: number, stepId: string, mode: string, at: number }} req
 * @returns {string | null} null when any field is not allowed
 */
export function encodeCarryOnRequest(req) {
  const { kind, taskNumber, stepId, mode, at } = req ?? {};
  if (!CARRY_ON_REQUEST_KINDS.includes(kind) || !CARRY_ON_MODES.includes(mode)) return null;
  if (!validNumber(taskNumber) || (kind !== "cancel" && taskNumber < 1) || !validAt(at)) return null;
  if (typeof stepId !== "string" || !UUID_RE.test(stepId)) return null;
  return `\x1b_vibecodes;${kind};${taskNumber};${stepId};${mode};${at}\x1b\\`;
}

/**
 * The request from one WHOLE keystroke frame, or null. Anything but an exact
 * envelope (extra bytes before or after, a bad number, a bad id) is null.
 * @param {unknown} text
 * @returns {{ kind: "carry-on"|"redo"|"cancel", taskNumber: number, stepId: string, mode: "auto"|"manual", at: number } | null}
 */
export function parseCarryOnRequest(text) {
  if (typeof text !== "string" || text.length > 160) return null;
  const m = REQUEST_RE.exec(text);
  if (!m) return null;
  const taskNumber = Number(m[2]);
  if (!validNumber(taskNumber) || (m[1] !== "cancel" && taskNumber < 1)) return null;
  return { kind: /** @type {any} */ (m[1]), taskNumber, stepId: m[3], mode: /** @type {any} */ (m[4]), at: Number(m[5]) };
}

/** Does this text start like the envelope? Keeps a malformed one out of the terminal too. */
export function looksLikeCarryOnRequest(text) {
  return typeof text === "string" && text.startsWith("\x1b_vibecodes;");
}

/**
 * The only two sentences ever typed. Same wording as src/lib/terminal/approval-copy.ts
 * (a test pins them to each other). Null unless the kind is carry-on or redo and the number is whole and above zero.
 * @param {string} kind @param {number} taskNumber
 */
export function carryOnSentence(kind, taskNumber) {
  if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > MAX_CARD_NUMBER) return null;
  if (kind === "carry-on") return `I approved the waiting step on card #${taskNumber} on the board. Carry on.`;
  if (kind === "redo") return `I sent the waiting step on card #${taskNumber} back on the board with a note. Read my note there and redo it.`;
  return null;
}

/** @param {{ stepId: string, at: number, s: string, why?: string | null }} f @returns {string} */
export function encodeCarryOnStatusFrame({ stepId, at, s, why }) {
  return JSON.stringify({ t: "carry-on-status", step: stepId, at, s, ...(why ? { why } : {}) });
}

/** @param {unknown} text */
export function isCarryOnStatusFrame(text) {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_STATUS_FRAME) return false;
  try {
    const msg = JSON.parse(text);
    return !!msg && typeof msg === "object" && msg.t === "carry-on-status";
  } catch {
    return false;
  }
}

/**
 * @param {unknown} text
 * @returns {{ stepId: string, at: number, s: "held"|"delivered"|"unconfirmed"|"cancelled"|"refused", why: "busy"|"draft"|"asking"|"unknown"|null } | null}
 */
export function parseCarryOnStatusFrame(text) {
  if (!isCarryOnStatusFrame(text)) return null;
  try {
    const msg = JSON.parse(/** @type {string} */ (text));
    if (typeof msg.step !== "string" || !UUID_RE.test(msg.step)) return null;
    if (!validAt(msg.at)) return null;
    if (!CARRY_ON_STATUSES.includes(msg.s)) return null;
    const why = msg.why === undefined ? null : msg.why;
    if (why !== null && !CARRY_ON_WHY.includes(why)) return null;
    return { stepId: msg.step, at: msg.at, s: msg.s, why };
  } catch {
    return null;
  }
}
