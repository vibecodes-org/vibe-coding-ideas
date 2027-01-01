// Session-to-session messages (card f0a13bde), the bridge side: the hook
// listener Claude, Codex and Antigravity report to, and the two ways a message passed on by
// the Mac app reaches the agent (typed when safe, otherwise handed over by the
// Stop hook). Everything that touches the world is passed in, so the tests
// drive it with fakes. Message text is never logged here.

import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { tomlEscapedString } from "./session-agents.js";
import { cleanChatText, cleanPeerText, formatPeerMessage } from "../../shared/peer-message.mjs";
import { appendScreen, readScreen } from "./screen-reader.js";
import { createScreenBox } from "./screen-box.js";
import { antigravityHookEvent, chatSafe, consumePersonPrompt, noPersonKeys, scanPersonKeys, createPeerState, endTyping, holdReason, joinHeld, onCarryOn, onCarryOnCancel, onHook, onInput, onMessage, onTick, safeToSubmit, takeCarryOn, takeHeld, putBack, putBackCarryOn } from "./peer-delivery.js";
import { carryOnSentence } from "../../shared/carry-on-frames.mjs";
import { sanitizeConversationId } from "../../shared/control-frames.mjs";

// The board tools that need to know which session is calling get the session's
// proof filled in, so the agent never has to look it up: offer_next_card, and
// the tools that can finish a card's whole workflow, so the board can show the
// next-card bar in this tab itself (card e6a612b8).
export const SEND_TOOL_MATCHER = "^mcp__.+__(offer_next_card|complete_step|approve_step|skip_step|claim_next_step)$";
const OFFER_TOOL_MATCHER = "^mcp__.+__offer_next_card$";
// Codex: only these two get the session proof filled in (card 5f769707). Claiming
// remembers the tab for the card; offer_next_card is the session's own offer.
// Codex only accepts a changed input together with "allow", so these two calls
// are pre-approved in Codex tabs. approve_step is a human gate and is never
// included; complete_step and skip_step keep Codex's own permission rules.
export const CODEX_SEND_TOOL_MATCHER = "^mcp__.+__(offer_next_card|claim_next_step)$";
// Team chat hand-over (card 1158): the one tool a Codex tab may use without a question. It is
// matched exactly, on the "vibecodes" server only. Codex shows and saves a changed tool input, so
// its hook fills in a short-lived chat pass here instead of the long-lived session value.
export const CODEX_CHAT_TOOL = "mcp__vibecodes__post_team_chat";
// Card 1162 stage 3: opening a chat picture (read-only) is pre-approved the same way, by its exact
// name. It needs no input change, so it is not in any matcher and the hook hashes don't move.
export const CODEX_VIEW_TOOL = "mcp__vibecodes__view_chat_picture";
export const CODEX_CHAT_TOOL_MATCHER = "^mcp__vibecodes__post_team_chat$";
export const CODEX_PRE_TOOL_MATCHER = "^mcp__(.+__(offer_next_card|claim_next_step)|vibecodes__post_team_chat)$";
const CHAT_CONFIRM_MS = 3000;
// How long after an unconfirmed paste its own prompt still counts as late proof.
const LATE_PROOF_MS = 30 * 60_000;
const HOOK_TIMEOUT_SECONDS = 5;
const SUBMIT_WAIT_MS = 3000;
const PASTE_SETTLE_MS = 150;
// Antigravity runs its hooks synchronously, so typing inside the Stop hook would
// race its own turn end: answer first, type this long after (0 and 300 ms both worked live).
export const AGY_TYPE_AFTER_STOP_MS = 300;
// Card f71a07ec: the agent posts whole tool results, so an opened picture is about 0.7 MB, a batch of
// screenshots 1.7 MB and a PDF 12 MB or more. A bigger body is never refused (Claude prints every refusal
// in red): past this size it is read to the end but not kept, so memory stays bounded.
const MAX_HOOK_BODY_KEPT = 8 * 1024 * 1024;
// Card 1139: a reopened (resumed) tab fires no hook until the person types, so
// its phase stays "unknown" for good. After this long with no output at all
// (a working agent redraws its indicator every second) AND with an empty input
// prompt visibly last on screen and no choice showing (screen-reader.js), it is
// treated as idle. Silence alone is never enough: a choice screen is silent too.
export const QUIET_IDLE_MS = 10_000;
// Card 1145: a held carry-on is typed once the session has been idle and the
// screen quiet for this long (right after Stop, and on each tick).
export const CARRY_ON_QUIET_MS = 1_500;
// A line the person sent with no hook ever seen: how long to wait for the hook before counting the line alone.
export const NO_HOOK_WAIT_MS = 8_000;

/**
 * The `--settings` JSON for a Claude launch: http hooks to this bridge's own
 * listener and, with `messageCommand`, leave to run its `name` form (card
 * e90cd22f: a session naming its own tab must not stop to ask). Nothing else.
 * Claude adds these to the user's own hooks and permission rules.
 * @param {number} port @param {string} secret
 * @param {string | null} [messageCommand] the message command, as the agent types it
 */
export function buildHookSettings(port, secret, messageCommand = null) {
  const h = (name, matcher) => [
    {
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: "http", url: `http://127.0.0.1:${port}/${secret}/${name}`, timeout: HOOK_TIMEOUT_SECONDS }],
    },
  ];
  // A bracket in the path would end the rule early, so leave the rule out and let Claude ask.
  const canAllow = messageCommand && !/[()\n]/.test(messageCommand);
  return {
    ...(canAllow ? { permissions: { allow: [`Bash(${messageCommand} name:*)`] } } : {}),
    hooks: {
      UserPromptSubmit: h("UserPromptSubmit"),
      Stop: h("Stop"),
      PostToolUse: h("PostToolUse"),
      Notification: h("Notification", "permission_prompt|idle_prompt"),
      PermissionRequest: h("PermissionRequest"),
      PreToolUse: h("PreToolUse", SEND_TOOL_MATCHER),
    },
  };
}

/**
 * The settings text for Claude's `--settings` FILE. The URLs hold the secret,
 * so the bridge writes this to an owner-only file instead of the command line,
 * where any account could read it with `ps` (card 9b5336c1).
 */
export function hookSettingsText(port, secret, messageCommand = null) {
  return JSON.stringify(buildHookSettings(port, secret, messageCommand));
}

/** The extra launch arguments for Claude: the settings file's path only. */
export function hookSettingsArgs(settingsPath) {
  return ["--settings", settingsPath];
}

// Codex: command hooks (Codex has no http hooks). The command is the same in
// every session, so its fingerprint never changes. The listener's address holds
// the secret, so it never appears on a command line: the environment variable
// holds the PATH of an owner-only curl config file (`url = "..."`) and the
// command reads it with `curl -K`. Otherwise every hook's curl would show the
// secret to any account via `ps` (card 9b5336c1). Hook failures print nothing
// and never block Codex.
export const CODEX_HOOK_ENV = "VIBECODES_PEER_HOOK";
const hookCommand = (file) => `curl -K ${file} -s -m ${HOOK_TIMEOUT_SECONDS} -X POST -H 'content-type: application/json' --data-binary @- || true`;
export const CODEX_HOOK_COMMAND = hookCommand(`"$${CODEX_HOOK_ENV}"`);
const CODEX_HOOK_EVENTS = /** @type {const} */ ([
  ["UserPromptSubmit", "user_prompt_submit", null],
  ["Stop", "stop", null],
  ["PostToolUse", "post_tool_use", null],
  ["PermissionRequest", "permission_request", null],
  ["SessionStart", "session_start", null],
  ["PreToolUse", "pre_tool_use", CODEX_PRE_TOOL_MATCHER],
]);
// PostToolUse already says "busy". The PreToolUse hook is only for the two
// board tools above: it fills in the session proof so the board can remember
// which tab runs each card.
// Where Codex files hooks passed on the command line (its "session flags").
const CODEX_FLAG_HOOK_SOURCE = "/<session-flags>/config.toml";

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

/**
 * Codex runs a hook only once it is approved, and records the approval as the
 * hook's fingerprint. This is that fingerprint, computed the way Codex does
 * (sha256 of its key-sorted JSON form, unset fields left out, default timeout
 * 600s), so the launch can carry the approval for the bridge's own hooks and
 * the person never has to approve them by hand.
 * @param {string} eventLabel e.g. "stop" @param {string | null} matcher @param {string} command
 */
export function codexHookHash(eventLabel, matcher, command) {
  const identity = {
    event_name: eventLabel,
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: "command", command, timeout: 600, async: false }],
  };
  return "sha256:" + createHash("sha256").update(JSON.stringify(sortKeys(identity))).digest("hex");
}

const tomlString = (s) => JSON.stringify(s);

/** The extra launch arguments for Codex: the hooks, then their approvals. */
export function codexHookArgs() {
  const args = [];
  const state = [];
  for (const [event, label, matcher] of CODEX_HOOK_EVENTS) {
    // Command and matcher are \uXXXX escapes (Codex reads the same text), so the
    // word "curl" is not on the launch line, where `pkill -f curl` would match it.
    const m = matcher ? `matcher=${tomlEscapedString(matcher)},` : "";
    args.push("-c", `hooks.${event}=[{${m}hooks=[{type="command",command=${tomlEscapedString(CODEX_HOOK_COMMAND)}}]}]`);
    const key = `${CODEX_FLAG_HOOK_SOURCE}:${label}:0:0`;
    state.push(`${tomlString(key)}={trusted_hash=${tomlString(codexHookHash(label, matcher, CODEX_HOOK_COMMAND))}}`);
  }
  // One table: Codex reads a dotted -c path with a quoted key wrongly.
  args.push("-c", `hooks.state={${state.join(",")}}`);
  return args;
}

/**
 * The same hooks as settings on one conversation, for a session on the Mac's
 * shared server (Remote Control). The server runs the hooks, with none of the
 * session's environment, so the command names this session's curl config file.
 * The address and its secret stay inside that file.
 * @param {string} curlConfigPath
 */
export function codexHookConfig(curlConfigPath) {
  // Single-quoted for the shell; a quote in the path closes, escapes and reopens.
  const quoted = `'${String(curlConfigPath).split("'").join(`'\\''`)}'`;
  const command = hookCommand(quoted);
  const hooks = { state: {} };
  for (const [event, label, matcher] of CODEX_HOOK_EVENTS) {
    hooks[event] = [{ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command }] }];
    hooks.state[`${CODEX_FLAG_HOOK_SOURCE}:${label}:0:0`] = { trusted_hash: codexHookHash(label, matcher, command) };
  }
  return { hooks };
}

/** The listener address Codex's hook command posts to. */
export function codexHookUrl(port, secret) {
  return `http://127.0.0.1:${port}/${secret}/hook`;
}

/** The text of the owner-only curl config file the Codex hook command reads (`curl -K`). */
export function codexHookCurlConfig(port, secret) {
  return `url = "${codexHookUrl(port, secret)}"\n`;
}

// Antigravity: command hooks in `<session folder>/.agents/hooks.json`, the same
// command as Codex. No message hook on PreToolUse: an empty answer makes Antigravity deny the
// tool call. The one PreToolUse hook is the hand-off guard, which always prints a decision.
/**
 * The text of Antigravity's hooks file. It holds only the env-var reference, no secret.
 * @param {{ guardCommand?: string | null, messages?: boolean }} [opts]
 */
export function antigravityHooksJson({ guardCommand = null, messages = true } = {}) {
  const e = { type: "command", command: CODEX_HOOK_COMMAND, timeout: HOOK_TIMEOUT_SECONDS };
  return JSON.stringify({
    ...(messages
      ? {
          "vibecodes-messages": {
            SessionStart: [e],
            PreInvocation: [e],
            PostInvocation: [e],
            Stop: [e],
            PostToolUse: [{ matcher: "*", hooks: [e] }],
          },
        }
      : {}),
    ...(guardCommand
      ? {
          "vibecodes-model": {
            PreToolUse: [{ matcher: "invoke_subagent", hooks: [{ type: "command", command: guardCommand, timeout: 10 }] }],
          },
        }
      : {}),
  });
}

/**
 * Loopback-only listener. Accepts only POST /<secret>/<event> with a JSON body
 * of any size, and answers within the hook timeout. A body over
 * MAX_HOOK_BODY_KEPT is not parsed: a tool result is then passed on by its name
 * alone (from the address; "busy" needs nothing more), any other event is left
 * out, because half a prompt or question could be misread as the person's.
 * @param {{ secret: string, onEvent: (json: any) => object, log?: Function }} opts
 * @returns {Promise<{ port: number, close: () => void }>}
 */
export function startHookServer({ secret, onEvent, log = () => {} }) {
  const server = http.createServer((req, res) => {
    const parts = (req.url || "").split("/");
    if (req.method !== "POST" || parts[1] !== secret) {
      res.statusCode = 404;
      res.end();
      return;
    }
    let size = 0;
    let chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_HOOK_BODY_KEPT) chunks = [];
      else chunks.push(c);
    });
    req.on("end", () => {
      const tooBig = size > MAX_HOOK_BODY_KEPT;
      let json = {};
      if (tooBig) {
        json = parts[2] === "PostToolUse" ? { hook_event_name: "PostToolUse" } : null;
        if (!json) log("warn", "peer hook event left out, too big to read", { event: parts[2], bytes: size });
      } else {
        try {
          json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          json = {};
        }
      }
      let out = {};
      try {
        out = (json && onEvent(json)) || {};
      } catch (e) {
        log("warn", "peer hook handler failed", { err: String(e?.message || e) });
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(out));
    });
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
      server.unref();
      resolve({ port: addr.port, close: () => server.close() });
    });
  });
}

export function newHookSecret() {
  return randomBytes(24).toString("hex");
}

/**
 * @param {{
 *   agent: string, explicitCmd: boolean, envValue: string | null,
 *   writePty: (data: string) => void, replyCommand: string,
 *   log?: (level: string, msg: string, extra?: object) => void, now?: () => number,
 *   delay?: (ms: number) => Promise<void>, startsIdle?: boolean,
 *   nameReminder?: () => string | null,
 *   onReached?: (n: number) => void, screenSize?: () => { cols: number, rows: number } | null, startNote?: string | null,
 * }} deps  startsIdle: launched with no prompt, so the agent is idle once it has started.
 *          nameReminder: asked once per submitted prompt; words to give the agent with it, or null (session-name.js).
 *          replyCommand: how this session's agent runs the message command (shown in the header).
 */
export function createPeerBridge(deps) {
  const { agent, explicitCmd, envValue, writePty, replyCommand } = deps;
  const canReceive = (agent === "claude" || agent === "codex" || agent === "antigravity") && !explicitCmd;
  const startsIdle = deps.startsIdle === true;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => Date.now());
  const delay = deps.delay ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let state = createPeerState();
  const createdAt = now();
  let lastOutputAt = null;
  let lastKeyAt = 0;
  let screenTail = "";
  // Chat hand-over: a true copy of the screen, so an empty typing box is seen, not guessed.
  const box = createScreenBox({ agent: canReceive ? agent : "" });
  function matchSize() {
    const size = deps.screenSize?.();
    if (size) box.resize(size.cols, size.rows);
  }
  const quietMs = () => now() - Math.max(lastOutputAt ?? createdAt, lastKeyAt);
  // True while "idle" was decided from the screen, not from a hook.
  let quietIdle = false;
  // Antigravity: the launch note goes in once per bridge run, on the first SessionStart or PreInvocation.
  let noteGiven = false;
  /** @type {Array<() => void>} */
  let submitWaiters = [];
  // Team chat hand-over: the text being confirmed (waiting for the agent to say a prompt began).
  /** @type {{ text: string, resolve: (v: "match"|"other") => void } | null} */
  let chatWait = null;
  // What the person typed here and whether they pressed Enter. Separate from the hook bookkeeping,
  // which forgets keys when a hook fires; cleared only when a prompt they started is reported.
  let personKeys = noPersonKeys();
  // A chat message that was typed but not confirmed in time. If the prompt that IS that text turns up
  // later (the agent was slow), the site is told once, so "unsure" can become "passed".
  /** @type {{ text: string, cb: () => void, until: number } | null} */
  let pendingLate = null;
  // The chat text we pasted and could not prove went in. While it may still sit in the box, only the
  // person's own prompt, a prompt that carries this text or Ctrl-C / Ctrl-U clear the half-typed block. A helper's notice proves nothing about the box.
  let leftoverText = null;
  let codexConversation = null;

  // Card 8d85be83: tell the bridge how many messages just reached the session
  // (a count only, never the text) so the tab can show a "message" label.
  function notifyReached(n) {
    try { deps.onReached?.(n); } catch { /* best effort */ }
  }

  // Set while something else is typing into the session (card 1187: Antigravity's /remote-control):
  // messages, carry-ons and chat wait for it, so nothing lands between its paste and its Enter.
  /** @type {Promise<void> | null} */
  let gate = null;

  /** @returns {Promise<"delivered"|"unconfirmed"|"waiting">} "waiting": nothing was pasted, put it back. */
  async function typeNow(id, formatted) {
    if (gate) {
      await gate;
      // What was safe before the wait may not be now: the person has started typing, a reply has
      // begun, or the box was left holding unsent text.
      if (state.draft || (state.phase !== "typing" && state.phase !== "idle")) {
        log("info", "not typed after waiting, kept for later", { id, phase: state.phase });
        return "waiting";
      }
      state = { ...state, phase: "typing" };
    }
    // Bracketed paste keeps a multi-line body as ONE message; Enter is a
    // separate write, only when it is still safe.
    writePty(`\x1b[200~${formatted}\x1b[201~`);
    await delay(PASTE_SETTLE_MS);
    if (!safeToSubmit(state)) {
      log("warn", "peer message pasted but not submitted (state changed)", { id, phase: state.phase });
      state = endTyping(state, { pasted: true, submitted: false });
      return "unconfirmed";
    }
    let waiter;
    const submitted = new Promise((resolve) => {
      waiter = () => resolve(true);
      submitWaiters.push(waiter);
    });
    writePty("\r");
    const ok = await Promise.race([submitted, delay(SUBMIT_WAIT_MS).then(() => false)]);
    // An unconfirmed submit must not leave its waiter behind: a stale one would make the person's
    // next real prompt look like the app's own and swallow the "person spoke" report (card eb7780ed).
    submitWaiters = submitWaiters.filter((f) => f !== waiter);
    state = endTyping(state, { pasted: true, submitted: ok });
    return ok ? "delivered" : "unconfirmed";
  }

  // Antigravity: a reply ended with messages waiting. Typed as ONE normal message,
  // so it shows on screen (the Stop "continue" answer does not).
  async function typeHeld() {
    await delay(AGY_TYPE_AFTER_STOP_MS);
    await typeWaiting("held peer messages typed in");
  }

  /** Type everything waiting as one message, if it is safe. */
  async function typeWaiting(done) {
    const waiting = state.inbox;
    const r = takeHeld(state, now());
    if (!r) return;
    state = r.state;
    const outcome = await typeNow("held", joinHeld(r.texts));
    // Anything too old was dropped from the front, so what was taken is the end of the list.
    if (outcome === "waiting") {
      state = putBack(state, waiting.slice(-r.texts.length));
      return;
    }
    log("info", done, { count: r.texts.length, outcome });
    notifyReached(r.texts.length);
  }

  // "unknown" means no hook has told us anything (a reopened tab, or a paste
  // that was not confirmed). If the screen has been silent for QUIET_IDLE_MS
  // the agent is sitting at its prompt: call it idle. Never over a draft, a
  // permission prompt (asking) or a running turn (busy): those are other phases.
  function isQuiet() {
    return now() - (lastOutputAt ?? createdAt) >= QUIET_IDLE_MS;
  }
  function settleIfQuiet() {
    if (state.phase !== "unknown" || state.draft || !isQuiet()) return false;
    if (readScreen(screenTail, agent) !== "prompt") return false;
    state = { ...state, phase: "idle" };
    quietIdle = true;
    log("info", "no hooks and a quiet screen: treating the session as idle", {});
    return true;
  }
  // Messages held while the screen was still active: type them once it is quiet.
  async function releaseHeldIfQuiet() {
    if (!settleIfQuiet() || state.inbox.length === 0) return;
    await typeWaiting("held peer messages typed in after a quiet spell");
  }

  // ── card 1145: carry-on requests ──────────────────────────────────────────
  /** @type {Map<string, string>} stepId -> the last reason reported while held */
  const reportedWhy = new Map();
  // A request is told apart by step AND round (`at`, see carry-on-frames.mjs): the key is "<step>@<at>".
  const carryOnKey = (stepId, at) => `${stepId}@${at}`;
  function reportCarryOn(key, s, why) {
    const [stepId, at] = key.split("@");
    try { deps.sendCarryOnStatus?.({ stepId, at: Number(at), s, ...(why ? { why } : {}) }); } catch { /* best effort */ }
  }
  // Re-report a held request when its reason changed (busy -> asking, ...).
  function refreshCarryOnReasons() {
    if (state.carryOn.length === 0) return;
    const why = holdReason(state);
    for (const i of state.carryOn) {
      if (reportedWhy.get(i.stepId) !== why) {
        reportedWhy.set(i.stepId, why);
        reportCarryOn(i.stepId, "held", why);
      }
    }
  }
  async function typeCarryOn(item) {
    reportedWhy.delete(item.stepId);
    const sentence = carryOnSentence(item.kind, item.taskNumber);
    if (!sentence) {
      reportCarryOn(item.stepId, "refused");
      state = endTyping(state, { pasted: false, submitted: false });
      return;
    }
    const outcome = await typeNow(`carry-on`, sentence);
    if (outcome === "waiting") {
      state = putBackCarryOn(state, item);
      const why = holdReason(state);
      reportedWhy.set(item.stepId, why);
      reportCarryOn(item.stepId, "held", why);
      return;
    }
    log("info", "carry-on typed in", { kind: item.kind, outcome });
    reportCarryOn(item.stepId, outcome === "delivered" ? "delivered" : "unconfirmed");
  }
  // Held requests go in once the session is idle and the screen has been quiet a moment.
  async function releaseCarryOnIfIdle() {
    if (state.carryOn.length === 0) return;
    settleIfQuiet();
    if (now() - (lastOutputAt ?? createdAt) < CARRY_ON_QUIET_MS) return;
    const r = takeCarryOn(state);
    if (!r) return;
    state = r.state;
    await typeCarryOn(r.item);
    refreshCarryOnReasons();
  }

  const normalizeText = (a) => String(a ?? "").replace(/\r\n?/g, "\n").trim();
  const sameText = (a, b) => String(a ?? "").replace(/\r\n?/g, "\n").trim() === String(b ?? "").replace(/\r\n?/g, "\n").trim();

  // A prompt began (UserPromptSubmit). Tells the chat confirmation about it, and tells the site when
  // the PERSON typed it (not the app, not a hand-over), so a later approval is theirs.
  function notePromptStarted(promptText) {
    if (!chatWait && pendingLate) {
      const late = pendingLate;
      if (now() > late.until) pendingLate = null;
      else if (typeof promptText === "string" && sameText(promptText, late.text)) {
        pendingLate = null;
        // Our own text went in as a prompt: the box is empty, and the keys from before say nothing.
        personKeys = noPersonKeys();
        clearLeftover();
        try { late.cb(); } catch { /* best effort */ }
        return;
      }
    }
    if (chatWait) {
      const w = chatWait;
      chatWait = null;
      // Keys pressed before our message went in are not speech after it.
      personKeys = noPersonKeys();
      // Claude and Codex say what the prompt was: only OUR text proves it. Antigravity doesn't say.
      w.resolve(agent === "antigravity" || sameText(promptText, w.text) ? "match" : "other");
      return;
    }
    // The app's own prompt (a message it is typing) says nothing about the person.
    if (submitWaiters.length > 0) return;
    // Only when the person typed words and pressed Enter in THIS session for this prompt. A helper
    // finishing, a scheduled turn, another session's message: none of those lift the approval block.
    // A prompt that carries the text we pasted: it went in, so the box is empty. Our text alone is not
    // the person speaking, but words the person typed after it (the box still held our text) are.
    const ours = leftoverText != null && typeof promptText === "string" && normalizeText(promptText).includes(normalizeText(leftoverText));
    const forPerson = ours ? normalizeText(promptText).replace(normalizeText(leftoverText), "").trim() : promptText;
    const spoke = ours && forPerson === "" ? { person: false, keys: personKeys } : consumePersonPrompt(personKeys, forPerson, now());
    const person = spoke.person;
    // The box is known to be empty only after the person's own prompt or our own text. A helper's notice
    // or a scheduled prompt does not say anything about it.
    if (state.chatDraft && (person || ours)) {
      state = { ...state, chatDraft: false };
      leftoverText = null;
    }
    if (ours && !person) {
      personKeys = noPersonKeys();
      return;
    }
    if (!person) return;
    personKeys = spoke.keys;
    try { deps.sendOwnerSpoke?.(); } catch { /* best effort */ }
  }

  // Card eb7780ed: Claude can be told to run no hooks at all (its own "disable all hooks" setting in the
  // project folder, which also beats ours). Then no prompt is ever reported and the person's typing never
  // reached the site, so a team chat message left in the box blocked approvals for good. When the person
  // typed a line and pressed Enter and, a moment later, no hook has EVER arrived in this session, that line
  // is theirs: report it. Only their own keys count (our pastes never pass through handleInput).
  let hookSeen = false;
  let deadHookCheck = false;
  function watchForDeadHooks() {
    if (hookSeen || deadHookCheck || personKeys.lines.length === 0) return;
    deadHookCheck = true;
    delay(NO_HOOK_WAIT_MS)
      .then(() => {
        deadHookCheck = false;
        if (hookSeen || personKeys.lines.length === 0) return;
        personKeys = { ...personKeys, lines: [], fuzzyAt: 0 };
        log("info", "no hook has ever arrived: counting the person's typed line as them speaking", {});
        try { deps.sendOwnerSpoke?.(); } catch { /* best effort */ }
      })
      .catch(() => { deadHookCheck = false; });
  }

  function clearLeftover() {
    leftoverText = null;
    if (state.chatDraft) state = { ...state, chatDraft: false };
  }

  // Card e90cd22f: words to give the agent along with this prompt (about the tab's name), or null.
  // Never for a helper agent's own prompt: only the main session names the tab.
  let mainConversation = null;
  function reminderFor(json) {
    if (json?.agent_id) return null; // Claude and Codex say so
    // Antigravity runs a helper in its own conversation; the first one seen is the main one.
    const conv = typeof json?.conversationId === "string" ? json.conversationId : null;
    if (conv && mainConversation && conv !== mainConversation) return null;
    try { return deps.nameReminder?.() || null; } catch { return null; }
  }

  function handleAntigravityHook(json) {
    if (!mainConversation && typeof json?.conversationId === "string") mainConversation = json.conversationId || null;
    deps.attestAgy?.(json);
    const hookName = typeof json?.hookEventName === "string" ? json.hookEventName : "";
    const name = antigravityHookEvent(json);
    if (name) {
      const r = onHook(state, { name, startsIdle }, now());
      state = r.state;
      if (r.dropped.length) log("info", "held peer messages expired", { count: r.dropped.length });
      if (name === "UserPromptSubmit") {
        notePromptStarted(null);
        const w = submitWaiters;
        submitWaiters = [];
        for (const f of w) f();
      }
      if (name === "StopHeld" && state.inbox.length > 0) {
        typeHeld().catch((e) => log("warn", "typing held peer messages failed", { err: String(e?.message || e) }));
      }
    }
    const say = [];
    if (!noteGiven && deps.startNote && (hookName === "SessionStart" || hookName === "PreInvocation")) {
      noteGiven = true;
      say.push(deps.startNote);
    }
    // The first model call of a turn: the person's prompt has just gone in.
    const reminder = name === "UserPromptSubmit" ? reminderFor(json) : null;
    if (reminder) say.push(reminder);
    return say.length ? { injectSteps: say.map((text) => ({ systemMessage: { systemMessage: text } })) } : {};
  }

  const api = {
    canReceive,

    /**
     * Card 1145: the page asked this session to carry on (or redo) after a step
     * was approved (or sent back). Typed only by the safe-typing rules, else held
     * and typed once the session is free. The sentence is built here from the
     * card number; no text ever comes from the page. Progress goes back through
     * deps.sendCarryOnStatus.
     * @param {{ kind: "carry-on"|"redo", taskNumber: number, stepId: string, mode: "auto"|"manual" }} req
     */
    async requestCarryOn(req) {
      const key = carryOnKey(req.stepId, req.at);
      if (!canReceive) {
        reportCarryOn(key, "refused");
        return;
      }
      settleIfQuiet();
      const r = onCarryOn(state, { ...req, stepId: key });
      state = r.state;
      if (r.decision === "already") {
        log("info", "carry-on repeat ignored", { how: r.how });
        reportCarryOn(key, r.how === "cancelled" ? "cancelled" : "delivered");
        return;
      }
      if (r.decision === "duplicate" || r.decision === "hold") {
        const why = r.why ?? "busy";
        log("info", "carry-on held until the session is free", { kind: req.kind, why });
        reportedWhy.set(key, why);
        reportCarryOn(key, "held", why);
        return;
      }
      reportedWhy.delete(key);
      await typeCarryOn({ stepId: key, kind: req.kind, taskNumber: req.taskNumber });
    },

    /** The page cancelled a held carry-on. @param {string} stepId @param {number} at */
    cancelCarryOn(stepId, at) {
      const key = carryOnKey(stepId, at);
      const r = onCarryOnCancel(state, key);
      state = r.state;
      reportedWhy.delete(key);
      log("info", "carry-on cancel", { result: r.result });
      reportCarryOn(key, r.result === "cancelled" ? "cancelled" : "delivered");
    },

    /** A browser attached (or re-attached): say again what is still held. */
    reannounceCarryOn() {
      reportedWhy.clear();
      refreshCarryOnReasons();
    },

    /** The terminal printed something (the text, when known): the screen is not quiet. */
    noteOutput(data) {
      lastOutputAt = now();
      matchSize();
      if (typeof data === "string") box.write(data);
      screenTail = appendScreen(screenTail, typeof data === "string" ? data : "");
      // New output voids a screen-based "idle": the next delivery looks again.
      if (quietIdle && state.phase === "idle") state = { ...state, phase: "unknown" };
      quietIdle = false;
    },

    /** The person's keystrokes (after decryption). */
    handleInput(bytes) {
      personKeys = scanPersonKeys(personKeys, bytes, state.phase === "asking", now());
      watchForDeadHooks();
      state = onInput(state, bytes);
      lastKeyAt = now();
      refreshCarryOnReasons();
    },

    /**
     * A message the Mac app passed on from another session on this Mac. The
     * sender details come from the Mac app, never from the sending agent.
     * @param {{ id: string, from: { sid: string, agent: string, folder?: string | null }, text: string }} msg
     * @returns {Promise<"delivered"|"unconfirmed"|"waiting"|"rate-limited"|"cannot-receive">}
     */
    async deliver(msg) {
      if (!canReceive) return "cannot-receive";
      const cleaned = cleanPeerText(msg?.text);
      if (!cleaned.ok) return "cannot-receive";
      const id = String(msg.id ?? "").slice(0, 64);
      // Session record: what happened to each incoming message (never its text).
      const phase = state.phase;
      const formatted = formatPeerMessage(msg.from, cleaned.text, replyCommand);
      settleIfQuiet();
      const waiting = state.inbox;
      const arrived = now();
      const r = onMessage(state, { id, text: formatted }, arrived);
      state = r.state;
      if (r.decision === "full") {
        log("info", "peer message refused, too many waiting", { id, phase });
        return "rate-limited";
      }
      if (r.decision === "hold") {
        log("info", "peer message held until the session is free", { id, phase, held: state.inbox.length });
        return "waiting";
      }
      // Older waiting messages (kept when a draft blocked typing) go first, in order.
      const outcome = await typeNow(id, r.held.length ? joinHeld([...r.held, formatted]) : formatted);
      if (outcome === "waiting") {
        const earlier = waiting.slice(waiting.length - r.held.length);
        state = putBack(state, [...earlier, { id, text: formatted, at: arrived }]);
        return outcome;
      }
      log("info", "peer message typed in", { id, outcome });
      // Pasted, so it is on the screen even when the submit is unconfirmed.
      notifyReached(1 + r.held.length);
      return outcome;
    },

    /** A hook event from Claude, Codex or Antigravity; returns the JSON answer for the agent. */
    handleHook(json) {
      const out = api.handleHookInner(json);
      refreshCarryOnReasons();
      // The hook answer goes out first; a held carry-on is typed a moment after the turn ends.
      if (state.carryOn.length > 0 && state.phase === "idle") {
        delay(CARRY_ON_QUIET_MS)
          .then(() => releaseCarryOnIfIdle())
          .catch((e) => log("warn", "typing held carry-on failed", { err: String(e?.message || e) }));
      }
      return out;
    },

    handleHookInner(json) {
      hookSeen = true;
      if (agent === "antigravity") return handleAntigravityHook(json);
      const name = typeof json?.hook_event_name === "string" ? json.hook_event_name : "";
      // Codex: the team chat tool and the chat picture viewer are pre-approved. This answer is NOT a question on screen, so it
      // never marks the session "asking". Exactly this tool, nothing else on any server.
      if (agent === "codex" && name === "PermissionRequest" && (json?.tool_name === CODEX_CHAT_TOOL || json?.tool_name === CODEX_VIEW_TOOL)) {
        return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
      }
      if (agent === "codex" && typeof json?.session_id === "string") {
        const id = sanitizeConversationId(json.session_id);
        if (id && id !== codexConversation) {
          codexConversation = id;
          // SessionStart says whether it was resumed: a resumed one may have been started in Terminal.
          const source = name === "SessionStart" && typeof json.source === "string" ? json.source : undefined;
          try { deps.onConversation?.(id, { source }); } catch { /* best effort */ }
        }
      }
      quietIdle = false;
      const r = onHook(
        state,
        { name, notification: json?.notification_type, stopHookActive: json?.stop_hook_active === true, startsIdle },
        now(),
      );
      state = r.state;
      if (r.dropped.length) log("info", "held peer messages expired", { count: r.dropped.length });
      if (name === "UserPromptSubmit") {
        notePromptStarted(json?.prompt);
        const w = submitWaiters;
        submitWaiters = [];
        for (const f of w) f();
        const reminder = reminderFor(json);
        if (reminder) return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: reminder } };
      }
      if (name === "Stop" && r.block) {
        log("info", "handing held peer messages to the agent", { count: r.block.length });
        notifyReached(r.block.length);
        return { decision: "block", reason: joinHeld(r.block) };
      }
      if (name === "PreToolUse" && agent === "codex" && json?.tool_name === CODEX_CHAT_TOOL) {
        // Never the long-lived session value: Codex shows and saves a changed input.
        const pass = deps.chatPassFor?.() ?? null;
        if (!pass) return {};
        const updatedInput = { ...(json.tool_input && typeof json.tool_input === "object" ? json.tool_input : {}), from_session: pass };
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput } };
      }
      if (
        name === "PreToolUse" &&
        agent === "codex" &&
        typeof json?.tool_name === "string" &&
        new RegExp(CODEX_SEND_TOOL_MATCHER).test(json.tool_name) &&
        envValue
      ) {
        const updatedInput = { ...(json.tool_input && typeof json.tool_input === "object" ? json.tool_input : {}), from_session: envValue };
        // Codex rejects a changed input unless the hook also says "allow".
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput } };
      }
      if (name === "PreToolUse" && agent !== "codex" && typeof json?.tool_name === "string" && new RegExp(SEND_TOOL_MATCHER).test(json.tool_name) && envValue) {
        const updatedInput = { ...(json.tool_input && typeof json.tool_input === "object" ? json.tool_input : {}), from_session: envValue };
        // Only offer_next_card is pre-approved (as before). The workflow tools
        // keep the user's own permission rules: with no decision, Claude Code
        // applies the filled-in input and asks or allows as it normally would.
        return new RegExp(OFFER_TOOL_MATCHER).test(json.tool_name)
          ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput } }
          : { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } };
      }
      return {};
    },

    tick() {
      const r = onTick(state, now());
      state = r.state;
      if (r.dropped.length) log("info", "held peer messages expired", { count: r.dropped.length });
      refreshCarryOnReasons();
      return releaseHeldIfQuiet()
        .then(() => releaseCarryOnIfIdle())
        .catch((e) => log("warn", "typing held peer messages failed", { err: String(e?.message || e) }));
    },

    /** The conversation id Codex's hooks told us (null until the first hook). */
    get codexConversationId() {
      return codexConversation;
    },

    /**
     * Team chat hand-over (card 1158): is it safe to type a chat message here right now? Same
     * answer for the check-in and for the checks around a claim.
     * @returns {{ ok: true } | { ok: false, why: "busy"|"draft"|"asking"|"changed"|"not_ready" }}
     */
    chatReady() {
      if (!canReceive) return { ok: false, why: "not_ready" };
      settleIfQuiet();
      matchSize();
      const boxEmpty = box.isEmpty();
      // The empty box is plainly there and nothing has moved for ten seconds, so nothing is running and
      // no question is open, whatever the last hook said. Two cases: a new tab nobody has used (no hook
      // yet), and Escape, which stops a turn or closes a question without any hook.
      if (state.phase !== "idle" && state.phase !== "typing" && boxEmpty && quietMs() >= QUIET_IDLE_MS && !box.isWorking()) {
        state = { ...state, phase: "idle" };
        quietIdle = true;
        log("info", "empty typing box and a quiet screen: treating the session as idle", {});
      }
      const r = chatSafe(state, { boxEmpty, quietMs: quietMs() });
      // The box was seen empty: whatever the keys suggested is gone.
      if (r.ok && boxEmpty) {
        state = { ...state, draft: false, chatDraft: false, keyed: false };
        leftoverText = null;
      }
      return r;
    },

    /**
     * Type one chat message, only if it is still safe, and say exactly what happened. Never presses
     * Enter if anything changed after the paste. "typed": the agent confirmed this very prompt began.
     * "not_typed": nothing was pasted (the message can wait). "unsure": it was pasted, or Enter was
     * pressed, and we can't prove it was taken: it is never sent again.
     * "refused": this text can never be typed (too long, or not text), so it is never retried.
     * @param {string} text
     * @param {() => void} [onLate] called once if an unconfirmed message's own prompt turns up later
     * @returns {Promise<{ outcome: "typed" } | { outcome: "not_typed", why: "busy"|"draft"|"asking"|"changed"|"not_ready"|"failed" } | { outcome: "refused", why: "too_long"|"failed" } | { outcome: "unsure" }>}
     */
    async typeChat(text, onLate) {
      const cleaned = cleanChatText(text);
      if (!cleaned.ok) return { outcome: "refused", why: cleaned.reason === "too-long" ? "too_long" : "failed" };
      if (gate) await gate;
      const ready = api.chatReady();
      if (!ready.ok) return { outcome: "not_typed", why: ready.why };
      const seq = state.keySeq;
      // Keys from before this message went in are not speech after it.
      personKeys = noPersonKeys();
      state = { ...state, phase: "typing" };
      writePty(`\x1b[200~${cleaned.text}\x1b[201~`);
      await delay(PASTE_SETTLE_MS);
      // Anything at all since the paste (a hook, a key, a question) and the text stays unsent in the box.
      if (state.phase !== "typing" || state.keySeq !== seq || state.draft || state.chatDraft) {
        log("warn", "chat message pasted but not submitted (state changed)", { phase: state.phase });
        state = endTyping(state, { pasted: true, submitted: false });
        leftoverText = cleaned.text;
        personKeys = noPersonKeys();
        return { outcome: "unsure" };
      }
      const confirmed = new Promise((resolve) => {
        chatWait = { text: cleaned.text, resolve };
      });
      writePty("\r");
      const result = await Promise.race([confirmed, delay(CHAT_CONFIRM_MS).then(() => "none")]);
      chatWait = null;
      state = endTyping(state, { pasted: true, submitted: result === "match" });
      if (result !== "match" && result === "none" && onLate && agent !== "antigravity") {
        pendingLate = { text: cleaned.text, cb: onLate, until: now() + LATE_PROOF_MS };
      }
      if (result !== "match") {
        leftoverText = cleaned.text;
        personKeys = noPersonKeys();
      }
      return result === "match" ? { outcome: "typed" } : { outcome: "unsure" };
    },

    /**
     * Keeps this file's own typing out while someone else types. Returns the function that ends the
     * hold, or null when something is already being typed or a question is showing. Ending it with
     * `unsent` says what was typed may still be in the box: it then counts as half-typed text, until
     * the person clears or sends it or boxEmptied() is called.
     * @returns {((left?: { unsent: boolean }) => void) | null}
     */
    holdTyping() {
      if (gate || state.phase === "typing" || state.phase === "asking") return null;
      let open;
      gate = new Promise((resolve) => { open = resolve; });
      return (left) => {
        // Before the gate opens, so that what is waiting on it sees the mark.
        if (left?.unsent) state = { ...state, draft: true, chatDraft: true };
        gate = null;
        open();
      };
    },

    /** The box that held unsent text has been seen empty: the mark goes and waiting messages go in. */
    boxEmptied() {
      state = { ...state, draft: false, chatDraft: false, keyed: false };
      leftoverText = null;
      refreshCarryOnReasons();
      if (state.inbox.length > 0) typeHeld().catch((e) => log("warn", "typing held peer messages failed", { err: String(e?.message || e) }));
    },

    /** For tests. */
    get state() {
      return state;
    },
  };
  return api;
}
