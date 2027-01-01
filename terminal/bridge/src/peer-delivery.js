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

// ── "the person spoke" bookkeeping (card 1158, round 4) ──────────────────────────
//
// The rule: the person spoke when the prompt that starts is the line they typed or pasted and
// sent. The bridge remembers each line the person sent (in memory only, never logged or sent
// anywhere, at most MAX_SENT_LINES lines of at most LINE_CAP characters) and matches the prompt
// that starts against them, however long it waited in the queue. Where the line can't be known
// (the cursor moved, history recall, Tab completion, history search, a line too long to keep) the
// old five-minute rule is used for that line alone: left open, see the notes.

/** How long an unknowable line (or any line, for a tool that does not say what the prompt was) stays valid. */
export const PERSON_SPOKE_MAX_MS = 5 * 60_000;
/** The most sent lines kept waiting for their prompt, and the longest one line kept. */
export const MAX_SENT_LINES = 20;
export const LINE_CAP = 20_000;
/** Two Escapes this close together are "Escape twice", which empties the box. */
const DOUBLE_ESC_MS = 1_500;

/**
 * @typedef {{ lines: Array<{ text: string, at: number }>, fuzzyAt: number, line: string, text: boolean, unknown: boolean, inPaste: boolean, escAt: number }} PersonKeys
 * lines: lines sent (Enter pressed), oldest first, waiting for the prompt that carries them.
 * fuzzyAt: when a line that can't be known was sent (0 for none).
 * line / text / unknown: the line being typed now, whether anything is in the box, and whether what is
 * in the box can no longer be known from the keys.
 */
export const noPersonKeys = () => ({ lines: [], fuzzyAt: 0, line: "", text: false, unknown: false, inPaste: false, escAt: 0 });

/**
 * What the person pressed in THIS session, kept apart from the app's own typing and from anything an
 * agent starts by itself. Terminal replies and stray keys count for nothing; keys pressed while a
 * question is on screen answer the question and count for nothing. A paste is words, and a line break
 * inside it is not Enter (also when the paste arrives in several pieces). Option+Enter, Ctrl+J and a
 * backslash before Enter make a new line. Backspace, Ctrl-W, Alt+Backspace, Ctrl-C, Ctrl-U and Escape
 * twice take words out of the line; Enter on a line that is known to be empty sends nothing. Anything
 * that moves the cursor, recalls history, completes with Tab or searches history makes the line unknown.
 * @param {PersonKeys} prev @param {string} bytes @param {boolean} asking @param {number} now
 * @returns {PersonKeys}
 */
export function scanPersonKeys(prev, bytes, asking, now) {
  if (asking) return prev;
  const keys = withoutTerminalReplies(bytes);
  if (keys.length === 0) return prev;
  const c = { ...prev, lines: prev.lines.slice() };
  const clear = () => { c.line = ""; c.text = false; c.unknown = false; };
  const add = (str) => {
    c.line += str;
    if (c.line.length > LINE_CAP) { c.line = c.line.slice(0, LINE_CAP); c.unknown = true; }
    c.text = true;
  };
  const markUnknown = (force) => {
    if (force || c.line !== "") { c.unknown = true; if (force) c.text = true; }
  };
  const keep = (text) => {
    c.lines.push({ text, at: now });
    while (c.lines.length > MAX_SENT_LINES) c.lines.shift();
  };
  const afterDelete = () => { if (!c.unknown) c.text = c.line !== ""; };
  const deleteWord = () => { c.line = c.line.replace(/\s*\S*\s*$/, ""); afterDelete(); };
  const enter = () => {
    const sent = c.line.trim();
    if (sent !== "") {
      keep(sent);
      if (c.unknown) c.fuzzyAt = now; // what was really sent may differ from what we saw
    } else if (c.unknown && c.text) c.fuzzyAt = now;
    clear();
  };
  const PASTE_END = "\x1b[201~";
  let i = 0;
  while (i < keys.length) {
    if (c.inPaste) {
      const end = keys.indexOf(PASTE_END, i);
      const body = keys.slice(i, end < 0 ? keys.length : end).replace(/\r\n?/g, "\n");
      // eslint-disable-next-line no-control-regex
      if (/[^\x00-\x1f\x7f]/.test(body)) add(body);
      if (end < 0) break;
      c.inPaste = false;
      i = end + PASTE_END.length;
      continue;
    }
    const ch = keys[i];
    if (ch !== "\x1b") c.escAt = 0;
    if (ch === "\x1b") {
      const rest = keys.slice(i + 1);
      if (rest === "") { // a lone Escape
        if (c.escAt && now - c.escAt <= DOUBLE_ESC_MS) { clear(); c.escAt = 0; } else c.escAt = now;
        i += 1;
        continue;
      }
      c.escAt = 0;
      if (rest.startsWith("[200~")) { c.inPaste = true; i += 6; continue; }
      if (rest[0] === "[") {
        // eslint-disable-next-line no-control-regex
        const m = /^\[([0-9;?<>]*)[ -/]*([@-~])/.exec(rest);
        if (!m) { i += 2; continue; }
        const [whole, params, fin] = m;
        if (fin === "u" && /^13;[25]$/.test(params) && c.text) c.line += "\n"; // Shift/Ctrl+Enter: a new line
        else if (fin === "A" || fin === "B") markUnknown(true); // history recall
        else if ("CDHF".includes(fin)) markUnknown(false);
        else if (fin === "~") markUnknown(/^[56]$/.test(params));
        i += 1 + whole.length;
        continue;
      }
      if (rest[0] === "O") { // arrows and Home/End as the terminal sends them in application mode
        if ("AB".includes(rest[1] ?? "")) markUnknown(true);
        else if ("CDHF".includes(rest[1] ?? "")) markUnknown(false);
        i += 3;
        continue;
      }
      if (rest[0] === "\x1b") { clear(); i += 2; continue; } // Escape twice
      if (rest[0] === "\r" || rest[0] === "\n") { if (c.text) c.line += "\n"; i += 2; continue; } // Option+Enter
      if (rest[0] === "\x7f" || rest[0] === "\b") { deleteWord(); i += 2; continue; } // Option+Backspace
      markUnknown(false); // any other Alt-key (word moves, deletes)
      i += 2;
      continue;
    }
    i += 1;
    if (ch === "\x03" || ch === "\x15") clear();
    else if (ch === "\r") {
      if (c.line.endsWith("\\")) c.line = c.line.slice(0, -1) + "\n"; // backslash + Enter: a new line
      else enter();
    } else if (ch === "\n") { if (c.text) c.line += "\n"; } // Ctrl+J: a new line
    else if (ch === "\x7f" || ch === "\b") { c.line = c.line.slice(0, -1); afterDelete(); }
    else if (ch === "\x17") deleteWord();
    else if (ch === "\t") {
      // Tab may complete the line, or queue it (Codex): keep it as a line that may be sent, and stop trusting the rest.
      if (c.line.trim() !== "") keep(c.line.trim());
      markUnknown(false);
    } else if (ch === "\x12") markUnknown(true); // history search
    else if ("\x01\x02\x04\x05\x06\x0b\x14\x19".includes(ch)) markUnknown(false); // cursor moves and edits
    else if (ch >= " " && ch !== "\x7f") add(ch);
  }
  return c;
}

// Prompts an agent starts by itself or that arrive from elsewhere. They never mean the person spoke.
// eslint-disable-next-line no-control-regex
const NOT_THE_PERSON = /^\s*(?:<task-notification|<system-reminder|<command-name>|\[Chat message from|\[Message from session|\[VibeCodes)/i;

const squash = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
const PLACEHOLDER = /\[(?:Pasted|Image)[^\]]*\]/gi;

/** Does the prompt that started say this typed line (spaces and line breaks aside)? */
function promptIsLine(prompt, line) {
  if (/^[/!]/.test(line)) {
    // A /command or !shell line may start no prompt at all. Only a prompt that begins with it is the person's.
    return prompt === line || (prompt.startsWith(line) && /\s/.test(prompt[line.length] ?? ""));
  }
  if (prompt === line) return true;
  // A long paste can be shown as a placeholder ([Pasted text #1 +20 lines]) in place of its words.
  if (PLACEHOLDER.test(prompt)) {
    PLACEHOLDER.lastIndex = 0;
    const re = new RegExp("^" + prompt.split(PLACEHOLDER).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "s");
    return re.test(line);
  }
  PLACEHOLDER.lastIndex = 0;
  return false;
}

/** The indexes of the remembered lines this prompt is made of: one line, or several that ran together. */
function matchLines(lines, promptText) {
  const prompt = squash(promptText);
  if (prompt === "") return null;
  const sq = lines.map((l) => squash(l.text));
  for (let i = 0; i < sq.length; i++) if (promptIsLine(prompt, sq[i])) return [i];
  for (let i = 0; i < sq.length; i++) {
    let acc = sq[i];
    for (let j = i + 1; j < sq.length && acc.length < prompt.length; j++) {
      acc += " " + sq[j];
      if (acc === prompt) return Array.from({ length: j - i + 1 }, (_, k) => i + k);
    }
  }
  return null;
}

/**
 * A prompt just began. Did the person send it? Decided by matching the prompt against the lines the
 * person sent, not by time: a match lifts however long it waited. A prompt that matches nothing, when
 * every sent line was known, is not the person. A line that could not be known counts for five
 * minutes. Antigravity does not say what the prompt was, so there any recent sent line speaks.
 * Returns the answer and the keys with the used line taken out. Unsure means no: the block stays.
 * @param {PersonKeys} keys @param {string | null | undefined} promptText @param {number} now
 * @returns {{ person: boolean, keys: PersonKeys }}
 */
export function consumePersonPrompt(keys, promptText, now) {
  const no = { person: false, keys };
  if (typeof promptText === "string") {
    if (NOT_THE_PERSON.test(promptText)) return no;
    const hit = matchLines(keys.lines, promptText);
    if (hit) return { person: true, keys: { ...keys, lines: keys.lines.filter((_, i) => !hit.includes(i)), fuzzyAt: 0 } };
    if (keys.fuzzyAt && now - keys.fuzzyAt <= PERSON_SPOKE_MAX_MS) return { person: true, keys: { ...keys, fuzzyAt: 0 } };
    return no;
  }
  const idx = keys.lines.findIndex((l) => now - l.at <= PERSON_SPOKE_MAX_MS);
  if (idx >= 0) return { person: true, keys: { ...keys, lines: keys.lines.filter((_, i) => i !== idx) } };
  if (keys.fuzzyAt && now - keys.fuzzyAt <= PERSON_SPOKE_MAX_MS) return { person: true, keys: { ...keys, fuzzyAt: 0 } };
  return no;
}

/** @param {PersonKeys} keys @param {string | null | undefined} promptText @param {number} now */
export function personStartedPrompt(keys, promptText, now) {
  return consumePersonPrompt(keys, promptText, now).person;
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

/**
 * Messages taken to be typed were not pasted after all: they go back to the front of the list, to go
 * in later, and the "typing" they took is given up.
 * @param {PeerState} state @param {PeerState["inbox"]} messages
 */
export function putBack(state, messages) {
  return { ...state, phase: state.phase === "typing" ? "idle" : state.phase, inbox: [...messages, ...state.inbox] };
}

/** The same for a carry-on request, which also stops counting as delivered. @param {PeerState} state @param {CarryOnItem} item */
export function putBackCarryOn(state, item) {
  return {
    ...putBack(state, []),
    carryOn: [item, ...state.carryOn],
    carryOnDone: state.carryOnDone.filter((d) => d.stepId !== item.stepId),
  };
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
 *   - an empty box seen on screen settles what the keys only hint at (words typed then deleted, a menu
 *     opened and closed). When the box can't be read (Antigravity, or a screen we don't know) the keys
 *     decide: half-typed words block, and any stray key waits for the next turn to end.
 * @param {PeerState} state
 * @param {{ boxEmpty: boolean, quietMs: number }} ctx  quietMs: since the last output or key, whichever is later
 * @returns {{ ok: true } | { ok: false, why: "busy"|"draft"|"asking"|"changed"|"not_ready" }}
 */
export function chatSafe(state, ctx) {
  if (state.phase === "asking") return { ok: false, why: "asking" };
  if (state.phase !== "idle") return { ok: false, why: "busy" };
  if (state.inbox.length > 0 || state.carryOn.length > 0) return { ok: false, why: "busy" };
  if (ctx.quietMs < CHAT_QUIET_MS) return { ok: false, why: state.chatDraft ? "draft" : "busy" };
  if (ctx.boxEmpty) return { ok: true };
  if (state.chatDraft) return { ok: false, why: "draft" };
  if (state.keyed) return { ok: false, why: "changed" };
  return { ok: true };
}
export const CHAT_QUIET_MS = 1_500;
