// Card 1145: the carry-on envelope never reaches the terminal, whatever the session is doing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { routeKeystrokes } from "./keystroke-router.js";
import { encodeCarryOnRequest } from "../../shared/carry-on-frames.mjs";

const ID = "0f3a1b2c-1111-4222-8333-444455556666";
function rig(withBridge = true) {
  const o = { term: [], input: [], req: [], cancel: [], status: [] };
  const peerBridge = withBridge
    ? { handleInput: (s) => o.input.push(s), requestCarryOn: async (r) => { o.req.push(r); }, cancelCarryOn: (id) => o.cancel.push(id) }
    : null;
  const run = (typed) => routeKeystrokes({ typed, peerBridge, writeTerm: (s) => o.term.push(s), sendStatus: (f) => o.status.push(f) });
  return { o, run };
}

test("a request goes to the peer bridge and never to the terminal or the input classifier", () => {
  const { o, run } = rig();
  assert.equal(run(encodeCarryOnRequest({ kind: "carry-on", taskNumber: 5, stepId: ID, mode: "auto", at: 100 })), "request");
  assert.equal(run(encodeCarryOnRequest({ kind: "cancel", taskNumber: 0, stepId: ID, mode: "auto", at: 100 })), "request");
  assert.equal(o.req.length, 1);
  assert.deepEqual(o.cancel, [ID]);
  assert.deepEqual(o.term, []);
  assert.deepEqual(o.input, []);
});

test("a malformed or mixed envelope is dropped, never typed", () => {
  const { o, run } = rig();
  const good = encodeCarryOnRequest({ kind: "carry-on", taskNumber: 5, stepId: ID, mode: "auto", at: 100 });
  for (const bad of [good + "ls\r", good.slice(0, -2), "\x1b_vibecodes;carry-on;0;x;auto\x1b\\"]) assert.equal(run(bad), "dropped");
  assert.deepEqual(o.term, []);
  assert.equal(o.req.length, 0);
});

test("an envelope inside other keystrokes is typed as ordinary input, not run", () => {
  const { o, run } = rig();
  const good = encodeCarryOnRequest({ kind: "carry-on", taskNumber: 5, stepId: ID, mode: "auto", at: 100 });
  assert.equal(run("a" + good), "typed");
  assert.equal(o.req.length, 0);
});

test("ordinary keystrokes are typed and counted as input", () => {
  const { o, run } = rig();
  assert.equal(run("ls\r"), "typed");
  assert.deepEqual(o.term, ["ls\r"]);
  assert.deepEqual(o.input, ["ls\r"]);
});

test("everything that is not a whole carry-on frame reaches the terminal unchanged and in order, with or without a peer bridge", () => {
  const good = encodeCarryOnRequest({ kind: "carry-on", taskNumber: 5, stepId: ID, mode: "auto", at: 100 });
  const chunks = ["", "l", "s", "\r", "\x1b[A", "\x1b", "\x1b_vibecodes", "café \u{1F600}", "a" + good, "\x03", "x".repeat(5000)];
  for (const withBridge of [true, false]) {
    const { o, run } = rig(withBridge);
    for (const c of chunks) assert.equal(run(c), "typed");
    assert.deepEqual(o.term, chunks);
    assert.equal(o.req.length, 0);
    assert.deepEqual(o.status, []);
  }
});

test("a session with no peer bridge refuses", () => {
  const { o, run } = rig(false);
  run(encodeCarryOnRequest({ kind: "carry-on", taskNumber: 5, stepId: ID, mode: "auto", at: 100 }));
  assert.deepEqual(o.status, [{ stepId: ID, at: 100, s: "refused" }]);
  assert.deepEqual(o.term, []);
});
