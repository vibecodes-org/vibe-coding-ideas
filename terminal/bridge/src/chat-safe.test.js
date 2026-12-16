// Team chat hand-over (card 1158): when it is safe to type a chat message. Separate from, and
// stricter than, the rule for session-to-session messages (which these tests also pin as unchanged).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatSafe, createPeerState, isRealKey, onHook, onInput, onMessage } from "./peer-delivery.js";

const T = 1000;
const QUIET = 2000;
const idle = () => onHook(createPeerState(), { name: "Stop" }, T).state;
const ok = (state, over = {}) => chatSafe(state, { agent: "claude", screen: "prompt", quietMs: QUIET, ...over });

for (const agent of ["claude", "codex", "antigravity"]) {
  test(`${agent}: ready only when idle, no draft, no question, nothing waiting, quiet`, () => {
    const c = { agent, screen: agent === "antigravity" ? "unknown" : "prompt", quietMs: QUIET };
    assert.deepEqual(chatSafe(idle(), c), { ok: true });
    assert.equal(chatSafe(createPeerState(), c).ok, false, "nothing heard yet");
    const busy = onHook(idle(), { name: "UserPromptSubmit" }, T).state;
    assert.deepEqual(chatSafe(busy, c), { ok: false, why: "busy" });
    assert.deepEqual(chatSafe(onHook(busy, { name: "PermissionRequest" }, T).state, c), { ok: false, why: "asking" });
    assert.deepEqual(chatSafe(onInput(idle(), "hel"), c), { ok: false, why: "draft" });
    assert.deepEqual(chatSafe(idle(), { ...c, quietMs: 1400 }), { ok: false, why: "busy" });
    // a peer message or a carry-on request already waiting goes first
    const held = onMessage(busy, { id: "a", text: "x" }, T).state;
    assert.equal(chatSafe({ ...held, phase: "idle" }, c).ok, false);
    assert.equal(chatSafe({ ...idle(), phase: "typing" }, c).ok, false);
  });
}

test("unsafe case 1: Escape twice (opens Claude's rewind menu) and Up-arrow. The old rule still says type now", () => {
  for (const keys of ["\x1b\x1b", "\x1b[A", "\x1b"]) {
    const s = onInput(idle(), keys);
    // the rule for session-to-session messages is unchanged and still types
    assert.equal(onMessage(s, { id: "a", text: "x" }, T).decision, "type-now", `old rule, ${JSON.stringify(keys)}`);
    // the chat rule does not
    assert.equal(ok(s, { screen: "unknown" }).ok, false, "claude needs an empty prompt on screen");
    assert.equal(ok(s, { screen: "choice" }).ok, false);
    assert.equal(ok(s, { agent: "codex" }).ok, false, "codex waits for its next turn to end");
    assert.equal(ok(s, { agent: "antigravity", screen: "unknown" }).ok, false);
    // claude may rely on an empty box on screen
    assert.equal(ok(s, { screen: "prompt" }).ok, true);
  }
});

test("a turn ending clears 'a key was pressed since', so the next turn end is safe again", () => {
  const s = onInput(idle(), "\x1b\x1b");
  assert.equal(ok(s, { agent: "codex" }).ok, false);
  const next = onHook(onHook(s, { name: "UserPromptSubmit" }, T).state, { name: "Stop" }, T).state;
  assert.equal(ok(next, { agent: "codex" }).ok, true);
  assert.equal(ok(onHook(s, { name: "StopHeld" }, T).state, { agent: "antigravity", screen: "unknown" }).ok, true);
});

test("unsafe case 2: a question answered with '1' leaves the old half-typed flag on; chat is not stuck", () => {
  let s = onHook(onHook(idle(), { name: "UserPromptSubmit" }, T).state, { name: "PermissionRequest" }, T).state;
  s = onInput(s, "1");
  assert.equal(s.draft, true, "the old flag is stuck on (unchanged)");
  assert.equal(s.keyed, false, "a key typed while a question is open is not a stray key");
  s = onHook(onHook(s, { name: "PostToolUse" }, T).state, { name: "Stop" }, T).state;
  assert.equal(onMessage(s, { id: "a", text: "x" }, T).decision, "hold", "old rule: held until the next prompt");
  assert.equal(ok(s, { agent: "codex" }).ok, true);
});

test("text typed while a turn is running stays a real half-typed message through the turn end", () => {
  let s = onHook(idle(), { name: "UserPromptSubmit" }, T).state;
  s = onInput(s, "half a thought");
  s = onHook(s, { name: "Stop" }, T).state;
  assert.deepEqual(ok(s), { ok: false, why: "draft" });
  assert.equal(ok(onInput(s, "\x15")).ok, true, "Ctrl-U clears the box");
});

test("the terminal talking back is not a key: colour, cursor and mode replies, focus and mouse reports", () => {
  for (const reply of ["\x1b]10;rgb:ffff/ffff/ffff\x07", "\x1b]11;rgb:0000/0000/0000\x1b\\", "\x1bP>|xterm\x1b\\", "\x1b[I", "\x1b[O", "\x1b[<0;10;5M", "\x1b[12;40R", "\x1b[?62;4c", "\x1b[?2026;2$y"]) {
    assert.equal(isRealKey(reply), false, JSON.stringify(reply));
    const s = onInput(idle(), reply);
    assert.equal(s.keyed, false);
    assert.equal(s.chatDraft, false, "and never half-typed text");
    assert.equal(ok(s, { agent: "codex" }).ok, true);
  }
  for (const key of ["\x1b", "\x1b[A", "a", "\r", "\x7f", "\x1b[200~x\x1b[201~"]) assert.equal(isRealKey(key), true, JSON.stringify(key));
});
