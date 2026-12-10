import { test } from "node:test";
import assert from "node:assert/strict";
import {
  carryOnSentence, encodeCarryOnRequest, encodeCarryOnStatusFrame, parseCarryOnRequest, parseCarryOnStatusFrame, looksLikeCarryOnRequest,
} from "../shared/carry-on-frames.mjs";

const ID = "0f3a1b2c-1111-4222-8333-444455556666";
const ok = { kind: "carry-on", taskNumber: 1145, stepId: ID, mode: "auto", at: 1765000000 };

test("round trip", () => {
  const t = encodeCarryOnRequest(ok);
  assert.equal(t, `\x1b_vibecodes;carry-on;1145;${ID};auto;1765000000\x1b\\`);
  assert.deepEqual(parseCarryOnRequest(t), ok);
  assert.deepEqual(parseCarryOnRequest(encodeCarryOnRequest({ ...ok, kind: "redo", mode: "manual" })), { ...ok, kind: "redo", mode: "manual" });
  assert.deepEqual(parseCarryOnRequest(encodeCarryOnRequest({ ...ok, kind: "cancel", taskNumber: 0 })), { ...ok, kind: "cancel", taskNumber: 0 });
});

test("encoder refuses bad fields", () => {
  for (const bad of [
    { ...ok, kind: "type" }, { ...ok, mode: "x" }, { ...ok, taskNumber: 0 }, { ...ok, taskNumber: -1 }, { ...ok, taskNumber: 1.5 },
    { ...ok, taskNumber: 1_000_000_000 }, { ...ok, stepId: "nope" }, { ...ok, stepId: ID.toUpperCase() },
  ]) assert.equal(encodeCarryOnRequest(bad), null);
});

test("parser accepts only the exact whole frame", () => {
  const good = encodeCarryOnRequest(ok);
  for (const bad of [
    "a" + good, good + "a", good + "\r", good.slice(0, -1), good.slice(0, -2), good.replace("\x1b\\", "\x07"),
    good.replace("1145", "0"), good.replace("1145", "-1"), good.replace("1145", "1000000000"), good.replace("1145", "12a"),
    good.replace(ID, ID.slice(1)), good.replace("carry-on", "type"), good.replace("auto", "later"),
    good.replace("1145", "11\n45"), good.replace("1145", "1145;1"), "", null, undefined, 5, good + good,
    "hello", `\x1b_vibecodes;cancel;0;${ID};auto\x1b\\x`,
  ]) assert.equal(parseCarryOnRequest(bad), null, JSON.stringify(bad));
});

test("the sentences are exactly the two fixed lines, and only for a whole card number", () => {
  assert.equal(carryOnSentence("carry-on", 7), "I approved the waiting step on card #7 on the board. Carry on.");
  assert.equal(carryOnSentence("redo", 7), "I sent the waiting step on card #7 back on the board with a note. Read my note there and redo it.");
  for (const n of [0, -1, 1.2, NaN, 1e12]) assert.equal(carryOnSentence("carry-on", n), null);
  assert.equal(carryOnSentence("cancel", 7), null);
  assert.equal(carryOnSentence("anything", 7), null);
});

test("status frame", () => {
  const f = encodeCarryOnStatusFrame({ stepId: ID, at: 7, s: "held", why: "draft" });
  assert.ok(!f.includes("peer-message"));
  assert.deepEqual(parseCarryOnStatusFrame(f), { stepId: ID, at: 7, s: "held", why: "draft" });
  assert.deepEqual(parseCarryOnStatusFrame(encodeCarryOnStatusFrame({ stepId: ID, at: 7, s: "delivered" })), { stepId: ID, at: 7, s: "delivered", why: null });
  assert.equal(parseCarryOnStatusFrame(encodeCarryOnStatusFrame({ stepId: ID, at: 7, s: "nope" })), null);
  assert.equal(parseCarryOnStatusFrame(encodeCarryOnStatusFrame({ stepId: "x", s: "held" })), null);
  assert.equal(parseCarryOnStatusFrame(encodeCarryOnStatusFrame({ stepId: ID, at: 7, s: "held", why: "zzz" })), null);
  assert.equal(parseCarryOnStatusFrame('{"t":"msg-count"}'), null);
  assert.equal(parseCarryOnStatusFrame("x".repeat(300)), null);
});

test("looksLikeCarryOnRequest", () => {
  assert.equal(looksLikeCarryOnRequest("\x1b_vibecodes;junk"), true);
  assert.equal(looksLikeCarryOnRequest("hello"), false);
});
