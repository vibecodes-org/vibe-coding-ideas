// Session-to-session messages (card f0a13bde): when a message may be typed
// into a Claude, Codex or Antigravity session, and when it must wait. Pure, so the whole table can
// be tested without a terminal.
//
// The hazard this exists for: Claude asks "run this command? yes/no" in the
// middle of a turn, and a typed Enter or digit would answer it. So the rules
// are, in order:
//   - A message is typed (pasted, then Enter) only when Claude is known to be
//     idle AND the person has no unsent text in that session.
//   - Anything else is held. At the end of Claude's turn the Stop hook hands
//     the held messages over directly (a "block" answer with the text as the
//     reason), so nothing is typed at all. A permission prompt only appears
//     mid-turn, so a held message never meets one.
//   - A held message is dropped after 30 minutes; at most 20 are held.
//
// Phases:
//   unknown  nothing heard from Claude yet (it may be idle at a fresh prompt,
//            but we can't tell). Treated as busy by this table; the bridge
//            (peer-bridge.js) makes it "idle" after a quiet spell with no
//            output, because a reopened Codex tab sends no hook until typed in (card 1139).
//   busy     a turn is running (UserPromptSubmit, a tool call, a tool result).
//   asking   a permission prompt is open. Never typed into.
//   idle     the turn ended (Stop). The "waiting for you" notice (idle_prompt)
//            only turns unknown into idle; it never overrides busy or asking,
//            because it can arrive late, while a prompt or turn is live.
//            Codex has no such notice. Its SessionStart does the same job,
//            but only for a launch with no prompt (otherwise a turn follows).
//            Antigravity has no Stop answer that shows on screen, so its held
//            messages are NOT handed over by the hook: at the end of its reply
//            ("StopHeld") the bridge types them in as one normal message.
//   typing   a message is being pasted and submitted right now. Every other
//            message waits until that one is finished.

import { PEER_HOLD_MAX_COUNT, PEER_HOLD_MAX_MS } from "../../shared/peer-message.mjs";

// Card 1145: "carry on" requests (approving or sending back a step on the
// website) ride the same safe-typing rules, but are a separate list: they have
// no 30-minute expiry (a held one that vanished silently would leave the
// session stuck with no bar), peer messages go first, and they are never put
// into the Stop hook's "block" answer: they are typed as one normal line once
// the session is idle (card 1145, decision D4).

/** @typedef {{ stepId: string, kind: "carry-on"|"redo", taskNumber: number }} CarryOnItem */
/** @typedef {{ phase: "unknown"|"busy"|"asking"|"idle"|"typing", draft: boolean, keyed: boolean, keySeq: number, chatDraft: boolean, inbox: Array<{ id: string, text: string, at: number }>, carryOn: CarryOnItem[], carryOnDone: Array<{ stepId: string, how: "delivered"|"cancelled" }> }} PeerState */

const CARRY_ON_DONE_MAX = 50;

/** @returns {PeerState} */
export function createPeerState() {
  return { phase: "unknown", draft: false, keyed: false, keySeq: 0, chatDraft: false, inbox: [], carryOn: [], carryOnDone: [] };
}

/**
 * Would these keystroke bytes leave unsent text in Claude's input box?
 * Escape sequences (arrows, focus, mouse reports) don't count; a lone Ctrl-C
 * or Ctrl-U clears the box.
 * @param {string} bytes
 * @returns {"draft" | "clear" | "none"}
 */
export function classifyInput(bytes) {
  if (typeof bytes !== "string" || bytes.length === 0) return "none";
  const stripped = bytes
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?<>]*[ -/]*[@-~]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/\x1bO./g, "");
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x1f\x7f]/.test(stripped)) return "draft";
  if (stripped.includes("\x03") || stripped.includes("\x15")) return "clear";
  return "none";
}

function prune(state, now) {
  const dropped = [];
  const kept = [];
  for (const m of state.inbox) {
    if (now - m.at > PEER_HOLD_MAX_MS) dropped.push(m.id);
    else kept.push(m);
  }
  return { state: dropped.length ? { ...state, inbox: kept } : state, dropped };
}

/**
 * Keystrokes from the person's browser.
 * @param {PeerState} state @param {string} bytes
 */
export function onInput(state, bytes) {
  const kind = classifyInput(bytes);
  let s = state;
  if (kind === "draft" && !s.draft) s = { ...s, draft: true };
  else if (kind === "clear" && s.draft) s = { ...s, draft: false };
  // Chat hand-over (card 1158): its own, stricter bookkeeping. The older flags above are untouched.
  const keys = withoutTerminalReplies(bytes);
  if (keys.length > 0) {
    const chatKind = classifyInput(keys);
    s = { ...s, keySeq: s.keySeq + 1, keyed: s.phase === "asking" ? s.keyed : true };
    // Keys typed while a question is open answer the question: they are not a half-typed message.
    if (chatKind === "draft" && s.phase !== "asking" && !s.chatDraft) s = { ...s, chatDraft: true };
    if (chatKind === "clear" && s.chatDraft) s = { ...s, chatDraft: false };
  }
  return s;
}

// ── "the person spoke" bookkeeping (card 1158, rework) ───────────────────────────

/** How long typed words plus Enter stay valid while waiting for the prompt to start (a prompt queued while busy). */
export const PERSON_SPOKE_MAX_MS = 5 * 60_000;

/** @typedef {{ text: boolean, enter: boolean, at: number, line: string, cmd: string | null }} PersonKeys */
export const noPersonKeys = () => ({ text: false, enter: false, at: 0, line: "", cmd: null });

/**
 * What the person pressed in THIS session: did they type (or paste) words, and then press Enter?
 * Kept apart from the app's own typing and from anything an agent starts by itself. Terminal replies
 * and stray keys (arrows, a lone Escape, Alt-keys) count for nothing; Ctrl-C / Ctrl-U empty the box;
 * keys pressed while a question is on screen answer the question and count for nothing. A paste counts
 * as words, and an Enter inside the paste is part of the paste, not a press of Enter. Option+Enter
 * (Escape then Enter), Ctrl+J and a backslash before Enter make a new line: they send nothing. A line
 * that starts with / or ! may start no prompt at all (/model, !ls), so it counts only when the prompt
 * that begins starts with the same line (`cmd`).
 * @param {PersonKeys} prev @param {string} bytes @param {boolean} asking @param {number} now
 * @returns {PersonKeys}
 */
export function scanPersonKeys(prev, bytes, asking, now) {
  if (asking) return prev;
  let keys = withoutTerminalReplies(bytes);
  if (keys.length === 0) return prev;
  let cur = prev;
  // Bracketed pastes first: their content is words, their line breaks are not Enter.
  keys = keys.replace(/\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)/g, (_m, body) => {
    // eslint-disable-next-line no-control-regex
    if (/[^\x00-\x1f\x7f]/.test(body)) cur = { ...cur, text: true, enter: false, at: now, line: (cur.line + body).slice(-2000) };
    return "";
  });
  keys = keys
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?<>]*[ -/]*[@-~]/g, "") // arrows, function keys
    // eslint-disable-next-line no-control-regex
    .replace(/\x1bO./g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[\s\S]/g, ""); // Alt-keys (Option+Enter included) and a lone Escape
  for (const ch of keys) {
    if (ch === "\x03" || ch === "\x15") cur = noPersonKeys();
    else if (ch === "\r") {
      if (cur.line.endsWith("\\")) cur = { ...cur, line: cur.line.slice(0, -1) + "\n", at: now }; // backslash + Enter: a new line
      else if (cur.text) {
        const line = cur.line.trim();
        cur = { text: true, enter: true, at: now, line: "", cmd: line === "" ? cur.cmd : /^[/!]/.test(line) ? line : null };
      }
    } else if (ch === "\n") {
      if (cur.text) cur = { ...cur, enter: false, line: cur.line + "\n", at: now }; // Ctrl+J: a new line
    } else if (ch === "\x7f") {
      cur = { ...cur, line: cur.line.slice(0, -1) };
    } else if (ch >= " ") {
      cur = { ...cur, text: true, enter: false, at: now, line: (cur.line + ch).slice(-2000) };
    }
  }
  return cur;
}

// Prompts an agent starts by itself or that arrive from elsewhere. They never mean the person spoke.
// eslint-disable-next-line no-control-regex
const NOT_THE_PERSON = /^\s*(?:<task-notification|<system-reminder|<command-name>|\[Chat message from|\[Message from session|\[VibeCodes)/i;

/**
 * A prompt just began. Did the person start it (typed words, then Enter, in this session, recently)?
 * Unsure means no: the approval block stays on. Antigravity does not say what the prompt was, so only
 * its keys can speak.
 * @param {PersonKeys} keys @param {string | null | undefined} promptText @param {number} now
 */
export function personStartedPrompt(keys, promptText, now) {
  if (!keys.text || !keys.enter) return false;
  if (now - keys.at > PERSON_SPOKE_MAX_MS) return false;
  if (typeof promptText === "string" && NOT_THE_PERSON.test(promptText)) return false;
  // A /command or !shell line may start no prompt at all. Only a prompt that begins with it is the person's.
  if (keys.cmd && !(typeof promptText === "string" && promptText.trimStart().startsWith(keys.cmd))) return false;
  return true;
}

/**
 * Is this a key the person pressed, as opposed to the terminal talking back (colour and cursor
 * replies, focus and mouse reports)? Any real key, an arrow or a lone Escape included, counts.
 * @param {string} bytes
 */
export function isRealKey(bytes) {
  return withoutTerminalReplies(bytes).length > 0;
}

/** The bytes with the terminal's own replies (colour, cursor, focus, mouse) taken out. */
export function withoutTerminalReplies(bytes) {
  if (typeof bytes !== "string" || bytes.length === 0) return "";
  return bytes
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC replies
    .replace(/\x1b[P^_X][\s\S]*?\x1b\\/g, "") // DCS and friends
    .replace(/\x1b\[[IO]/g, "") // focus in/out
    .replace(/\x1b\[<[0-9;]*[Mm]/g, "") // mouse reports
    .replace(/\x1b\[\??[0-9;]*[Rc]/g, "") // cursor position and device attribute replies
    .replace(/\x1b\[\?[0-9;]*\$y/g, ""); // mode reports
}

/**
 * A hook event from Claude.
 * @param {PeerState} state
 * @param {{ name: string, notification?: string, stopHookActive?: boolean, startsIdle?: boolean }} ev
 * @param {number} now
 * @returns {{ state: PeerState, block: string[] | null, dropped: string[] }} `block`: the held message texts to hand over, or null
 */
export function onHook(state, ev, now) {
  const r = onHookCore(state, ev, now);
  // A turn starting clears "a key was pressed since". It does NOT clear the half-typed-text block
  // (chatDraft): a helper's notice or a scheduled prompt starts turns without emptying the box. The
  // bridge clears chatDraft only when the box is known to be empty (see peer-bridge notePromptStarted).
  if (ev.name === "UserPromptSubmit") return { ...r, state: { ...r.state, keyed: false } };
  if (ev.name === "Stop" || ev.name === "StopHeld") return { ...r, state: { ...r.state, keyed: false } };
  return r;
}

function onHookCore(state, ev, now) {
  let { state: s, dropped } = prune(state, now);
  switch (ev.name) {
    case "UserPromptSubmit":
      return { state: { ...s, phase: "busy", draft: false }, block: null, dropped };
    case "PreToolUse":
    case "PostToolUse":
      // Card 1139: after the main turn ended (Stop), a helper the agent spawned
      // (a Codex subagent) keeps calling tools, and its hooks carry the SAME
      // session id as the main thread, so they cannot be told apart. A real
      // new turn always begins with UserPromptSubmit, so tool hooks while idle
      // are ignored: otherwise the tab reads "busy" until the next prompt.
      if (s.phase === "idle") return { state: s, block: null, dropped };
      // A tool call after a permission prompt means the prompt was answered.
      return { state: { ...s, phase: "busy" }, block: null, dropped };
    case "PermissionRequest":
      return { state: { ...s, phase: "asking" }, block: null, dropped };
    case "Notification":
      if (ev.notification === "permission_prompt") return { state: { ...s, phase: "asking" }, block: null, dropped };
      if (ev.notification === "idle_prompt") {
        return { state: s.phase === "unknown" ? { ...s, phase: "idle" } : s, block: null, dropped };
      }
      return { state: s, block: null, dropped };
    case "SessionStart":
      return { state: ev.startsIdle && s.phase === "unknown" ? { ...s, phase: "idle" } : s, block: null, dropped };
    case "StopHeld":
      // Antigravity's reply ended. Idle, and the held messages stay held: the
      // bridge types them in itself just after answering the hook (takeHeld).
      return { state: { ...s, phase: "idle" }, block: null, dropped };
    case "Stop": {
      if (s.inbox.length > 0) {
        // Hand everything over and let Claude carry on; it is busy again.
        return { state: { ...s, phase: "busy", inbox: [] }, block: s.inbox.map((m) => m.text), dropped };
      }
      return { state: { ...s, phase: "idle" }, block: null, dropped };
    }
    default:
      return { state: s, block: null, dropped };
  }
}

/**
 * A verified message has arrived.
 * @param {PeerState} state @param {{ id: string, text: string }} msg @param {number} now
 * @returns {{ state: PeerState, decision: "type-now" | "hold" | "full", dropped: string[], held: string[] }} `held`: older waiting texts to type first (only with "type-now")
 */
export function onMessage(state, msg, now) {
  const { state: s, dropped } = prune(state, now);
  if (s.phase === "idle" && !s.draft) {
    // Older waiting messages (kept when a draft blocked the last typing) go in first, so order is kept.
    return { state: { ...s, phase: "typing", inbox: [] }, decision: "type-now", dropped, held: s.inbox.map((m) => m.text) };
  }
  if (s.inbox.length >= PEER_HOLD_MAX_COUNT) return { state: s, decision: "full", dropped, held: [] };
  return { state: { ...s, inbox: [...s.inbox, { id: msg.id, text: msg.text, at: now }] }, decision: "hold", dropped, held: [] };
}

/**
 * Antigravity: the reply ended and the bridge is about to type the waiting
 * messages. Only when it is idle, the person has no unsent text, and something
 * is waiting; the phase becomes "typing" and the inbox is emptied.
 * @param {PeerState} state @param {number} now
 * @returns {{ state: PeerState, texts: string[] } | null}
 */
export function takeHeld(state, now) {
  const { state: s } = prune(state, now);
  if (s.phase !== "idle" || s.draft || s.inbox.length === 0) return null;
  return { state: { ...s, phase: "typing", inbox: [] }, texts: s.inbox.map((m) => m.text) };
}

/**
 * Antigravity's hook JSON (camelCase, `hookEventName`) as the event name
 * `onHook` understands, or "" for no change. Antigravity has no permission or
 * "waiting for you" event; while a question is open it sends no Stop, so the
 * phase stays busy and nothing is typed.
 *   PreInvocation 0     a turn started (a prompt was submitted): "UserPromptSubmit"
 *   other invocations,
 *   tool calls          busy, and the person's unsent text is kept
 *   Stop                the reply ended: "StopHeld" (busy again if not fully idle)
 *   SessionStart        "" on purpose: it fires when the FIRST prompt is sent, so
 *                       it never means "ready" (the bridge uses it for the launch note)
 * @param {any} json
 * @returns {string}
 */
export function antigravityHookEvent(json) {
  const name = typeof json?.hookEventName === "string" ? json.hookEventName : "";
  switch (name) {
    case "PreInvocation":
      return json?.invocationNum === 0 ? "UserPromptSubmit" : "PostToolUse";
    case "PostToolUse":
    case "PostInvocation":
      return "PostToolUse";
    case "Stop":
      return json?.fullyIdle === false ? "PostToolUse" : "StopHeld";
    default:
      return "";
  }
}

/** Timer tick: drop what has waited too long. */
export function onTick(state, now) {
  return prune(state, now);
}

/**
 * Right after pasting: is it still safe to press Enter? Only while this
 * message still owns the "typing" phase: any hook event since (a turn
 * starting, a tool call, a prompt opening, a turn ending) moves the phase on,
 * and the person's own typing sets the draft flag.
 * @param {PeerState} state
 */
export function safeToSubmit(state) {
  return state.phase === "typing" && !state.draft;
}

/**
 * Typing is over. If Enter was pressed and Claude took the message, a hook
 * event has already moved the phase on and nothing changes. Otherwise the
 * phase is still "typing": go back to unknown (held until Claude's next Stop),
 * and if the text was pasted but not submitted it is sitting in the input box,
 * so count it as a draft and type nothing on top of it.
 * @param {PeerState} state @param {{ pasted: boolean, submitted: boolean }} r
 */
export function endTyping(state, r) {
  const leftover = r.pasted && !r.submitted;
  // Text we pasted and could not confirm is on screen: the chat rule must see it as half-typed words
  // too (chatDraft), or the next chat message would be pasted on top of it. Only a real prompt start
  // (UserPromptSubmit), a real clear (Ctrl-C / Ctrl-U) or the session ending takes it away.
  const marked = leftover ? { chatDraft: true } : {};
  if (state.phase !== "typing") return leftover ? { ...state, draft: true, ...marked } : state;
  return { ...state, phase: "unknown", draft: state.draft || leftover, ...marked };
}

/** The reason text a Stop hook hands to Claude for the held messages. */
export function joinHeld(texts) {
  return texts.join("\n\n");
}

// ── carry-on requests (card 1145) ───────────────────────────────────────────

/**
 * Why a request cannot be typed right now, in the words the bar uses.
 * A question on screen wins, then the person's own unsent text, then busy
 * (an unknown phase counts as busy, as everywhere else in this file).
 * @param {PeerState} state @returns {"asking"|"draft"|"busy"}
 */
export function holdReason(state) {
  if (state.phase === "asking") return "asking";
  if (state.draft) return "draft";
  return "busy";
}

function canTypeCarryOn(state) {
  return state.phase === "idle" && !state.draft && state.inbox.length === 0;
}

function remember(done, stepId, how) {
  return [...done.filter((d) => d.stepId !== stepId), { stepId, how }].slice(-CARRY_ON_DONE_MAX);
}

/**
 * A carry-on or redo request from the page.
 * @param {PeerState} state
 * @param {{ kind: "carry-on"|"redo", taskNumber: number, stepId: string, mode: "auto"|"manual" }} req
 * @returns {{ state: PeerState, decision: "type-now" | "hold" | "duplicate" | "already", why?: "asking"|"draft"|"busy", how?: "delivered"|"cancelled" }}
 *   `already`: this step was already delivered or cancelled and the request is automatic, so nothing happens
 *   (`how` says which, so the page can be told again). A manual request (the Carry on button after a Cancel) starts afresh.
 */
export function onCarryOn(state, req) {
  let s = state;
  const seen = s.carryOnDone.find((d) => d.stepId === req.stepId);
  if (seen) {
    if (req.mode === "auto") return { state: s, decision: "already", how: seen.how };
    s = { ...s, carryOnDone: s.carryOnDone.filter((d) => d.stepId !== req.stepId) };
  }
  if (s.carryOn.some((i) => i.stepId === req.stepId)) return { state: s, decision: "duplicate", why: holdReason(s) };
  const item = { stepId: req.stepId, kind: req.kind, taskNumber: req.taskNumber };
  if (canTypeCarryOn(s) && s.carryOn.length === 0) {
    return { state: { ...s, phase: "typing", carryOnDone: remember(s.carryOnDone, req.stepId, "delivered") }, decision: "type-now" };
  }
  return { state: { ...s, carryOn: [...s.carryOn, item] }, decision: "hold", why: holdReason(s) };
}

/**
 * Cancel a held request. A step that is not waiting is remembered as cancelled
 * (so an automatic request that arrives late is ignored), unless it was
 * already delivered.
 * @param {PeerState} state @param {string} stepId
 * @returns {{ state: PeerState, result: "cancelled" | "already-delivered" }}
 */
export function onCarryOnCancel(state, stepId) {
  if (state.carryOnDone.some((d) => d.stepId === stepId && d.how === "delivered")) return { state, result: "already-delivered" };
  return {
    state: { ...state, carryOn: state.carryOn.filter((i) => i.stepId !== stepId), carryOnDone: remember(state.carryOnDone, stepId, "cancelled") },
    result: "cancelled",
  };
}

/**
 * The session is free: take the first waiting request, if any. Peer messages
 * go first (their order is kept), so nothing is taken while one is waiting.
 * @param {PeerState} state @returns {{ state: PeerState, item: CarryOnItem } | null}
 */
export function takeCarryOn(state) {
  if (state.carryOn.length === 0 || !canTypeCarryOn(state)) return null;
  const [item, ...rest] = state.carryOn;
  return { state: { ...state, phase: "typing", carryOn: rest, carryOnDone: remember(state.carryOnDone, item.stepId, "delivered") }, item };
}

// ── chat hand-over (card 1158, stage 2b) ─────────────────────────────────────

/**
 * Is it safe to type a team chat message into this session right now? Stricter than the rule for
 * session-to-session messages, and separate from it. Every one of these must hold:
 *   - the last turn ended (idle), no question is open, nobody is typing here
 *   - the person has no half-typed message (keys typed while a question was open don't count)
 *   - nothing else is waiting to be typed (messages, carry-on requests)
 *   - the screen has been quiet for 1.5 s
 *   - if ANY key was pressed since the last turn ended (Escape twice opens Claude's rewind menu,
 *     Up-arrow recalls an old message) Claude must also show an empty prompt on screen; Codex and
 *     Antigravity can't be read that way, so they wait for their next turn to end.
 * @param {PeerState} state
 * @param {{ agent: string, screen: "prompt"|"choice"|"unknown"|string, quietMs: number }} ctx
 * @returns {{ ok: true } | { ok: false, why: "busy"|"draft"|"asking"|"changed"|"not_ready" }}
 */
export function chatSafe(state, ctx) {
  if (state.phase === "asking") return { ok: false, why: "asking" };
  if (state.phase !== "idle") return { ok: false, why: "busy" };
  if (state.chatDraft) return { ok: false, why: "draft" };
  if (state.inbox.length > 0 || state.carryOn.length > 0) return { ok: false, why: "busy" };
  if (ctx.quietMs < CHAT_QUIET_MS) return { ok: false, why: "busy" };
  if (state.keyed && !(ctx.agent === "claude" && ctx.screen === "prompt")) return { ok: false, why: "changed" };
  return { ok: true };
}
export const CHAT_QUIET_MS = 1_500;
