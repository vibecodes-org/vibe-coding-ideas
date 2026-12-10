// Card 1145: approving a step carries the waiting session on by itself. The pure
// table (peer-delivery.js) and the bridge behaviour with a fake terminal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPeerBridge, CARRY_ON_QUIET_MS } from "./peer-bridge.js";
import {
  createPeerState, holdReason, onCarryOn, onCarryOnCancel, onHook, onInput, onMessage, takeCarryOn,
} from "./peer-delivery.js";

const T = 1_700_000_000_000;
const A = "0f3a1b2c-1111-4222-8333-444455556666";
const B = "1f3a1b2c-1111-4222-8333-444455556666";
const req = (stepId = A, over = {}) => ({ kind: "carry-on", taskNumber: 1145, stepId, mode: "auto", at: 100, ...over });
const idle = () => onHook(createPeerState(), { name: "Stop" }, T).state;
const phase = (name) => onHook(createPeerState(), { name }, T).state;

// ── pure table ──
test("idle, no draft: type now (and remembered as delivered)", () => {
  const r = onCarryOn(idle(), req());
  assert.equal(r.decision, "type-now");
  assert.equal(r.state.phase, "typing");
  assert.equal(r.state.carryOnDone[0].stepId, A);
});

test("every other state holds, with the right reason", () => {
  const cases = [
    [phase("UserPromptSubmit"), "busy"],
    [createPeerState(), "busy"], // unknown counts as busy
    [phase("PermissionRequest"), "asking"],
    [onInput(idle(), "hello"), "draft"],
    [onInput(phase("UserPromptSubmit"), "hello"), "draft"],
    [onInput(phase("PermissionRequest"), "hello"), "asking"],
  ];
  for (const [s, why] of cases) {
    const r = onCarryOn(s, req());
    assert.equal(r.decision, "hold");
    assert.equal(r.why, why);
    assert.equal(r.state.carryOn.length, 1);
    assert.equal(holdReason(s), why);
  }
  const typing = { ...idle(), phase: "typing" };
  assert.equal(onCarryOn(typing, req()).decision, "hold");
});

test("a waiting peer message goes first", () => {
  const s = { ...idle(), draft: true };
  const withMsg = onMessage(s, { id: "m", text: "hi" }, T).state; // held (draft)
  const cleared = { ...withMsg, draft: false };
  assert.equal(onCarryOn(cleared, req()).decision, "hold");
  assert.equal(takeCarryOn({ ...onCarryOn(cleared, req()).state }), null);
});

test("duplicates are ignored; at most one per step", () => {
  const s = onCarryOn(phase("UserPromptSubmit"), req()).state;
  const r = onCarryOn(s, req());
  assert.equal(r.decision, "duplicate");
  assert.equal(r.state.carryOn.length, 1);
});

test("no expiry: still held after 31 minutes", () => {
  const s = onCarryOn(phase("UserPromptSubmit"), req()).state;
  const later = onHook(s, { name: "Stop" }, T + 31 * 60_000).state;
  assert.equal(later.carryOn.length, 1);
  assert.equal(takeCarryOn(later).item.stepId, A);
});

test("takeCarryOn only when idle with no draft; first in, first out", () => {
  let s = onCarryOn(phase("UserPromptSubmit"), req(A)).state;
  s = onCarryOn(s, req(B, { kind: "redo" })).state;
  assert.equal(takeCarryOn(s), null);
  s = onHook(s, { name: "Stop" }, T).state;
  assert.equal(takeCarryOn(onInput(s, "x")), null);
  const r = takeCarryOn(s);
  assert.equal(r.item.stepId, A);
  assert.equal(r.state.carryOn.length, 1);
  assert.equal(r.state.phase, "typing");
});

test("a repeat of a delivered step is ignored when automatic; a manual one starts again", () => {
  const s = onCarryOn(idle(), req()).state;
  const back = { ...s, phase: "idle" };
  assert.equal(onCarryOn(back, req()).decision, "already");
  assert.equal(onCarryOn(back, req()).how, "delivered");
  assert.equal(onCarryOn(back, req(A, { mode: "manual" })).decision, "type-now");
});

test("cancel: removes a held one; auto after cancel is ignored; manual after cancel works; delivered cannot be cancelled", () => {
  let s = onCarryOn(phase("UserPromptSubmit"), req()).state;
  const c = onCarryOnCancel(s, A);
  assert.equal(c.result, "cancelled");
  assert.equal(c.state.carryOn.length, 0);
  const idleAfter = { ...c.state, phase: "idle" };
  assert.equal(onCarryOn(idleAfter, req()).decision, "already");
  assert.equal(onCarryOn(idleAfter, req()).how, "cancelled");
  assert.equal(onCarryOn(idleAfter, req(A, { mode: "manual" })).decision, "type-now");
  const delivered = onCarryOn(idle(), req()).state;
  assert.equal(onCarryOnCancel(delivered, A).result, "already-delivered");
  // a cancel for a step never seen is remembered, so a late automatic request is ignored
  assert.equal(onCarryOn(onCarryOnCancel(idle(), B).state, req(B)).decision, "already");
});

test("the done list is bounded", () => {
  let s = idle();
  for (let i = 0; i < 70; i++) s = onCarryOnCancel(s, `${String(i).padStart(8, "0")}-1111-4222-8333-444455556666`).state;
  assert.equal(s.carryOnDone.length, 50);
});

// ── bridge with a fake terminal ──
function make(agent = "claude", over = {}) {
  const writes = [];
  const status = [];
  let t = T;
  const bridge = createPeerBridge({
    agent,
    explicitCmd: false,
    envValue: "me.proof",
    replyCommand: "/x/vibecodes-msg",
    writePty: (d) => writes.push(d),
    sendCarryOnStatus: (f) => status.push(f),
    now: () => t,
    delay: (ms) => new Promise((r) => setTimeout(r, ms > 200 ? 30 : 1)),
    ...over,
  });
  return { bridge, writes, status, tick: (ms) => (t += ms) };
}
const hook = (b, name, extra = {}) => b.handleHook({ hook_event_name: name, ...extra });
const pause = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const SENTENCE = "I approved the waiting step on card #1145 on the board. Carry on.";

test("idle: the sentence is typed once, then delivered is reported", async () => {
  const { bridge, writes, status } = make();
  hook(bridge, "Stop");
  const p = bridge.requestCarryOn(req());
  await pause();
  assert.deepEqual(writes, [`\x1b[200~${SENTENCE}\x1b[201~`, "\r"]);
  hook(bridge, "UserPromptSubmit");
  await p;
  assert.deepEqual(status, [{ stepId: A, at: 100, s: "delivered" }]);
  // a repeat of the same step types nothing more
  hook(bridge, "Stop");
  await bridge.requestCarryOn(req());
  assert.equal(writes.length, 2);
  assert.equal(status.at(-1).s, "delivered");
});

test("redo types the redo sentence", async () => {
  const { bridge, writes } = make();
  hook(bridge, "Stop");
  const p = bridge.requestCarryOn(req(A, { kind: "redo" }));
  await pause();
  assert.match(writes[0], /I sent the waiting step on card #1145 back on the board with a note\. Read my note there and redo it\./);
  hook(bridge, "UserPromptSubmit");
  await p;
});

test("with unsent text: held (draft), nothing typed; after clearing it, typed on the next tick", async () => {
  const { bridge, writes, status, tick } = make();
  hook(bridge, "Stop");
  bridge.handleInput("half a sentence");
  await bridge.requestCarryOn(req());
  assert.deepEqual(status, [{ stepId: A, at: 100, s: "held", why: "draft" }]);
  assert.equal(writes.length, 0);
  bridge.handleInput("\x15"); // Ctrl-U clears it
  tick(CARRY_ON_QUIET_MS + 10);
  const t = bridge.tick();
  await pause();
  assert.equal(writes[0], `\x1b[200~${SENTENCE}\x1b[201~`);
  hook(bridge, "UserPromptSubmit");
  await t;
  assert.equal(status.at(-1).s, "delivered");
});

test("busy: held, then typed after the turn ends (Stop), once; reason changes are reported", async () => {
  const { bridge, writes, status, tick } = make();
  hook(bridge, "UserPromptSubmit");
  await bridge.requestCarryOn(req());
  assert.deepEqual(status, [{ stepId: A, at: 100, s: "held", why: "busy" }]);
  hook(bridge, "PermissionRequest");
  assert.deepEqual(status.at(-1), { stepId: A, at: 100, s: "held", why: "asking" });
  hook(bridge, "PostToolUse");
  assert.deepEqual(status.at(-1), { stepId: A, at: 100, s: "held", why: "busy" });
  assert.equal(writes.length, 0);
  tick(CARRY_ON_QUIET_MS + 10);
  const answer = hook(bridge, "Stop");
  assert.deepEqual(answer, {}); // never handed over through the Stop "block" answer
  await pause(60);
  assert.equal(writes[0], `\x1b[200~${SENTENCE}\x1b[201~`);
  hook(bridge, "UserPromptSubmit");
  await pause();
  assert.equal(status.at(-1).s, "delivered");
  assert.equal(writes.filter((w) => w.includes("Carry on")).length, 1);
});

test("a held peer message goes out first, through the Stop answer; the carry-on follows", async () => {
  const { bridge, writes } = make();
  hook(bridge, "UserPromptSubmit");
  bridge.deliver({ id: "m1", from: { sid: "s1aaaaaa-1111", agent: "claude", folder: "app" }, text: "hello there" });
  await bridge.requestCarryOn(req());
  const answer = hook(bridge, "Stop");
  assert.equal(answer.decision, "block");
  assert.ok(!answer.reason.includes("Carry on"));
  assert.equal(writes.length, 0);
});

test("cancel while held: nothing is typed; auto request afterwards is ignored", async () => {
  const { bridge, writes, status, tick } = make();
  hook(bridge, "UserPromptSubmit");
  await bridge.requestCarryOn(req());
  bridge.cancelCarryOn(A, 100);
  assert.deepEqual(status.at(-1), { stepId: A, at: 100, s: "cancelled" });
  tick(CARRY_ON_QUIET_MS + 10);
  hook(bridge, "Stop");
  await pause(60);
  assert.equal(writes.length, 0);
  await bridge.requestCarryOn(req());
  assert.deepEqual(status.at(-1), { stepId: A, at: 100, s: "cancelled" });
  assert.equal(writes.length, 0);
});

test("cancel after delivery reports delivered, nothing twice", async () => {
  const { bridge, status } = make();
  hook(bridge, "Stop");
  const p = bridge.requestCarryOn(req());
  await pause();
  hook(bridge, "UserPromptSubmit");
  await p;
  bridge.cancelCarryOn(A, 100);
  assert.deepEqual(status.at(-1), { stepId: A, at: 100, s: "delivered" });
});

test("re-announce on attach tells again what is still held", async () => {
  const { bridge, status } = make();
  hook(bridge, "UserPromptSubmit");
  await bridge.requestCarryOn(req());
  status.length = 0;
  bridge.reannounceCarryOn();
  assert.deepEqual(status, [{ stepId: A, at: 100, s: "held", why: "busy" }]);
});

test("a session that cannot receive (custom command) is refused", async () => {
  const { bridge, writes, status } = make("claude", { explicitCmd: true });
  await bridge.requestCarryOn(req());
  assert.deepEqual(status, [{ stepId: A, at: 100, s: "refused" }]);
  assert.equal(writes.length, 0);
});

test("Codex and Antigravity are covered the same way", async () => {
  for (const agent of ["codex", "antigravity"]) {
    const { bridge, writes } = make(agent);
    if (agent === "codex") hook(bridge, "Stop");
    else bridge.handleHook({ hookEventName: "Stop", fullyIdle: true });
    const p = bridge.requestCarryOn(req());
    await pause();
    assert.equal(writes[0], `\x1b[200~${SENTENCE}\x1b[201~`, agent);
    if (agent === "codex") hook(bridge, "UserPromptSubmit");
    else bridge.handleHook({ hookEventName: "PreInvocation", invocationNum: 0 });
    await p;
  }
});
