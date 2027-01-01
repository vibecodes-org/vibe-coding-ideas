// Antigravity with Remote Control and a starting task (card 1187). Antigravity 1.6.7 silently drops
// the task of `-i <task>` when `--remote-control` is on the command line too, so a new session starts
// with the task alone and `/remote-control` is typed into it once the task has begun.
//
// "Begun" is the conversation finder naming this session's conversation, never a timer: measured on
// 1 Jan 2027, the task is already submitted and running by then, while typing at 3 seconds lost it in
// one of two tries. Typing only happens into an empty input box that holds the cursor, with no
// half-typed message and no key pressed in the last moment, and only once. If it is pasted and the box
// never shows it as expected, nothing else is typed until the box has been seen empty.
//
// Nothing here logs what is on the screen or what was typed: after the command, the screen holds the
// session's private Remote Control link.
import xterm from "@xterm/headless";
import { noPersonKeys, scanPersonKeys, withoutTerminalReplies } from "./peer-delivery.js";

const COMMAND = "/remote-control";
const PASTE = `\x1b[200~${COMMAND}\x1b[201~`;
// The line Antigravity draws once Remote Control is on.
const ON_LINE = /^\s*⎿\s+Remote control on for this session\.?\s*$/;
const FRAME = /^\s*─{3}/;
const POLL_MS = 25;

/**
 * Which of the "after the prompt" arguments stay on the command line. Only a new Antigravity session
 * with a starting task is different: Remote Control is typed afterwards. With no task, and when a
 * conversation is reopened (no prompt either way), the flag works and stays.
 * @param {{ agent: string, hasPrompt: boolean, tail: string[] }} launch
 * @returns {{ tail: string[], typeLater: boolean }}
 */
export function splitRemoteControl({ agent, hasPrompt, tail }) {
  const typeLater = agent === "antigravity" && hasPrompt && tail.includes("--remote-control");
  return { tail: typeLater ? tail.filter((a) => a !== "--remote-control") : tail, typeLater };
}

/**
 * Types `/remote-control` into one session, once. Feed it the program's output and the person's keys;
 * tell it when the conversation is found and when the session ends.
 * @param {{
 *   writePty: (data: string) => void,
 *   screenSize?: () => { cols: number, rows: number } | null,
 *   hold?: () => ((left?: { unsent: boolean }) => void) | null,  keeps other automatic typing out;
 *     null means "not now". `unsent`: the command may be sitting in the box.
 *   boxEmptied?: () => void,  after `unsent`: the box has since been empty for `emptyForMs`
 *   log?: (level: string, msg: string, extra?: object) => void,
 *   now?: () => number, tickMs?: number, keyQuietMs?: number, pasteWaitMs?: number,
 *   confirmMs?: number, waitingMs?: number, flushMs?: number, emptyForMs?: number,
 * }} deps
 */
export function createAgyRemoteControl({
  writePty,
  screenSize,
  hold = () => () => {},
  boxEmptied = () => {},
  log = () => {},
  now = () => Date.now(),
  tickMs = 500,
  keyQuietMs = 1500,
  pasteWaitMs = 2000,
  confirmMs = 20_000,
  waitingMs = 60_000,
  flushMs = 100,
  emptyForMs = 10_000,
}) {
  const size = screenSize?.();
  const vt = new xterm.Terminal({ cols: size?.cols ?? 80, rows: size?.rows ?? 30, scrollback: 0, allowProposedApi: true });
  let personKeys = noPersonKeys();
  let lastKeyAt = 0;
  let foundAt = null;
  let sent = false; // Enter has been pressed on the command
  let done = false; // the outcome is recorded; nothing more happens
  let typing = false;
  let steady = 0;
  let saidWaiting = false;
  /** The person's keys that arrived while the command was going in. */
  let heldKeys = null;
  let release = null;
  let tickTimer = null;
  let confirmTimer = null;
  let watchTimer = null;

  // Runs `fn` once all output received so far is on the screen.
  const settled = (fn) => vt.write("", fn);
  const row = (y) => vt.buffer.active.getLine(vt.buffer.active.baseY + y);
  const text = (y) => row(y)?.translateToString(true) ?? "";
  const framedBelow = () => FRAME.test(text(vt.buffer.active.cursorY + 1));

  /** The character at the start of the input box, when the cursor is in it; else null. */
  function boxMark() {
    const y = vt.buffer.active.cursorY;
    const mark = row(y)?.getCell(0)?.getChars();
    return (mark === ">" || mark === "!") && y > 0 && FRAME.test(text(y - 1)) ? mark : null;
  }

  /** No typed text: only the program's own grey-blue suggestion (or nothing) after the ">". */
  function boxEmpty() {
    const b = vt.buffer.active;
    if (boxMark() !== ">" || b.cursorX !== 2 || !framedBelow()) return false;
    const line = row(b.cursorY);
    for (let x = 1; x < vt.cols; x++) {
      const cell = line.getCell(x);
      if (cell?.getChars().trim() && cell.isFgDefault() && !cell.isDim()) return false;
    }
    return true;
  }

  const boxBlank = () => boxEmpty() && text(vt.buffer.active.cursorY).trimEnd() === ">";
  const commandShown = () =>
    boxMark() === ">" && vt.buffer.active.cursorX === COMMAND.length + 2 && framedBelow() &&
    text(vt.buffer.active.cursorY).trimEnd() === `> ${COMMAND}`;

  function stopTimers() {
    clearInterval(tickTimer);
    clearTimeout(confirmTimer);
  }

  function finish(level, msg, extra) {
    if (done) return;
    done = true;
    stopTimers();
    log(level, msg, extra);
  }
  const leaveOff = (reason) => finish("warn", "antigravity remote control left off", { reason });

  function blocker() {
    // A box with nothing at all in it proves any half-typed message has been erased.
    if (boxBlank()) personKeys = noPersonKeys();
    if (now() - lastKeyAt < keyQuietMs) return "keys-just-pressed";
    if (personKeys.text || personKeys.unknown) return "message-half-typed";
    return boxEmpty() ? null : "no-empty-input-box";
  }

  function tick() {
    if (done || typing || sent) return;
    settled(() => {
      if (done || typing || sent) return;
      const why = blocker();
      if (why) {
        steady = 0;
        if (!saidWaiting && now() - foundAt >= waitingMs) {
          saidWaiting = true;
          log("info", "antigravity remote control waiting to be typed", { reason: why });
        }
        return;
      }
      // Two looks in a row, so a box seen mid-redraw isn't taken for an empty one.
      if (++steady < 2) return;
      release = hold();
      if (release) type();
    });
  }

  function stopWatching() {
    clearInterval(watchTimer);
    watchTimer = null;
  }

  /**
   * The command may be sitting unsent in the box. Says when the box has been empty for a while, so a
   * paste drawn late isn't missed. The words are looked for too: a command is drawn in colour, so with
   * the cursor at its start the box alone reads as empty.
   */
  function watchForEmptyBox() {
    let since = null;
    watchTimer = setInterval(() => settled(() => {
      if (!watchTimer) return;
      if (!boxEmpty() || text(vt.buffer.active.cursorY).includes(COMMAND)) {
        since = null;
        return;
      }
      since ??= now();
      if (now() - Math.max(since, lastKeyAt) < emptyForMs) return;
      stopWatching();
      boxEmptied();
    }), tickMs);
    watchTimer.unref?.();
  }

  /** Lets the person's keys through again, in the order they were pressed. */
  function endTyping(left) {
    const keys = heldKeys ?? [];
    heldKeys = null;
    typing = false;
    for (const { bytes, write } of keys) write(bytes);
    release?.(left);
    release = null;
  }

  function type() {
    typing = true;
    heldKeys = [];
    writePty(PASTE);
    const deadline = now() + pasteWaitMs;
    const look = () => settled(() => {
      if (!typing) return;
      if (!done && commandShown()) {
        writePty("\r");
        sent = true;
        clearInterval(tickTimer);
        log("info", "antigravity remote control typed");
        confirmTimer = setTimeout(() => leaveOff("not-confirmed"), confirmMs);
        confirmTimer.unref?.();
        setTimeout(endTyping, flushMs).unref?.();
      } else if (!done && now() < deadline) {
        setTimeout(look, POLL_MS);
      } else {
        // Never a second try: Enter is only pressed on a box that shows exactly the command.
        leaveOff("not-submitted");
        endTyping({ unsent: true });
        watchForEmptyBox();
      }
    });
    look();
  }

  return {
    noteOutput(data) {
      if (done && !watchTimer) return;
      const at = screenSize?.();
      if (at && (at.cols !== vt.cols || at.rows !== vt.rows)) vt.resize(at.cols, at.rows);
      vt.write(data, () => {
        if (done) return;
        for (let y = 0; y < vt.rows; y++) {
          if (ON_LINE.test(text(y))) return finish("info", "antigravity remote control on");
        }
      });
    },

    /**
     * The person's keys on their way to the program.
     * @param {string} bytes @param {(bytes: string) => void} write
     */
    personInput(bytes, write) {
      const pressed = withoutTerminalReplies(bytes);
      if (pressed) lastKeyAt = now();
      if (!done && pressed) {
        settled(() => {
          // Keys answering a question or working a panel are not a message being typed.
          if (done || !boxMark()) return;
          personKeys = scanPersonKeys({ ...personKeys, lines: [] }, bytes, false, now());
          const ranIt = personKeys.lines.some(({ text: line }) => {
            const word = line.split(/\s/)[0];
            return word.length >= 4 && COMMAND.startsWith(word);
          });
          if (ranIt) finish("info", "antigravity remote control left to the person");
        });
      }
      if (heldKeys) heldKeys.push({ bytes, write });
      else write(bytes);
    },

    conversationFound() {
      if (done || foundAt !== null) return;
      foundAt = now();
      tickTimer = setInterval(tick, tickMs);
      tickTimer.unref?.();
    },

    leaveOff,

    /** The session is over. Safe to call more than once. */
    end() {
      leaveOff(sent ? "not-confirmed" : foundAt === null ? "conversation-not-found" : "session-ended");
      stopWatching();
      heldKeys = null;
      typing = false;
    },
  };
}
