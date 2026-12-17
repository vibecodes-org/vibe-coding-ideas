// Team chat hand-over (card 1158): the Mac app's check-in, claim, type and report loop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createChatHandover } from "./chat-handover.js";

function make({ ready = { ok: true }, pending = true, handover = { id: "h1", claimId: "c1", text: "hello there" }, typed = { outcome: "typed" }, resumed = false, conv = "conv-1", claimOk = true } = {}) {
  const calls = [];
  const typedTexts = [];
  const c = createChatHandover({
    post: async (body) => {
      calls.push(body);
      if (body.action === "check") return { ok: true, status: 200, json: { ok: true, ready: body.state === "ready", pending } };
      if (body.action === "claim") return { ok: claimOk, status: claimOk ? 200 : 500, json: { ok: true, handover } };
      return { ok: true, status: 200, json: { ok: true } };
    },
    peer: { chatReady: () => ready, typeChat: async (t) => (typedTexts.push(t), typed) },
    appVersion: "0.4.16",
    machine: () => "Nicks-Mac",
    conversationId: () => conv,
    resumed,
  });
  return { c, calls, typedTexts };
}
const actions = (calls) => calls.map((x) => x.action + (x.result ? ":" + x.result : ""));

test("ready and something waiting: check in, claim, type, report passed", async () => {
  const { c, calls, typedTexts } = make();
  await c.poke();
  assert.deepEqual(actions(calls), ["check", "claim", "report:passed"]);
  assert.deepEqual(calls[0], { action: "check", appVersion: "0.4.16", machine: "Nicks-Mac", conversationId: "conv-1", state: "ready" });
  assert.deepEqual(typedTexts, ["hello there"]);
  assert.deepEqual(calls[2], { action: "report", handoverId: "h1", claimId: "c1", result: "passed" });
});

test("not ready: says so and never claims", async () => {
  const { c, calls } = make({ ready: { ok: false, why: "busy" } });
  await c.poke();
  assert.deepEqual(actions(calls), ["check"]);
  // Busy is open and able, just not this second: it is said differently from "cannot take messages",
  // so the site still offers the session and the message waits for it.
  assert.equal(calls[0].state, "busy");
});

test("busy, a draft or a question on screen check in as busy; only 'cannot take messages' is not_ready", async () => {
  for (const [why, state] of [["busy", "busy"], ["draft", "busy"], ["asking", "busy"], ["changed", "busy"], ["not_ready", "not_ready"]]) {
    const { c, calls } = make({ ready: { ok: false, why } });
    await c.poke();
    assert.equal(calls[0].state, state, why);
  }
});

test("a message that can never be typed is reported refused with the reason, once, never retried", async () => {
  const { c, calls } = make({ typed: { outcome: "refused", why: "too_long" } });
  await c.poke();
  assert.deepEqual(actions(calls), ["check", "claim", "report:refused"]);
  assert.equal(calls[2].reason, "too_long");
});

test("late proof: the message's own prompt turning up after the wait reports passed once, with the same ids", async () => {
  let late;
  const calls = [];
  const c = createChatHandover({
    post: async (b) => (calls.push(b), b.action === "claim" ? { ok: true, status: 200, json: { handover: { id: "h1", claimId: "c1", text: "t" } } } : { ok: true, status: 200, json: { ready: true, pending: true } }),
    peer: { chatReady: () => ({ ok: true }), typeChat: async (_t, cb) => ((late = cb), { outcome: "unsure" }) },
    appVersion: "0.4.16", machine: () => null, conversationId: () => null, resumed: false,
  });
  await c.poke();
  assert.deepEqual(actions(calls), ["check", "claim", "report:unsure"]);
  late();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls.at(-1), { action: "report", handoverId: "h1", claimId: "c1", result: "passed" });
});

test("nothing waiting: only the check-in", async () => {
  const { c, calls } = make({ pending: false });
  await c.poke();
  assert.deepEqual(actions(calls), ["check"]);
});

test("checked again right before claiming: a session that stopped being ready is not claimed", async () => {
  let n = 0;
  const calls = [];
  const c = createChatHandover({
    post: async (b) => (calls.push(b.action), { ok: true, status: 200, json: { ready: true, pending: true, handover: null } }),
    peer: { chatReady: () => (++n === 1 ? { ok: true } : { ok: false, why: "asking" }), typeChat: async () => ({ outcome: "typed" }) },
    appVersion: "0.4.16", machine: () => null, conversationId: () => null, resumed: false,
  });
  await c.poke();
  assert.deepEqual(calls, ["check"]);
});

test("not typed goes back to waiting with the reason; pasted but unconfirmed is unsure", async () => {
  const a = make({ typed: { outcome: "not_typed", why: "asking" } });
  await a.c.poke();
  assert.deepEqual(a.calls.at(-1), { action: "report", handoverId: "h1", claimId: "c1", result: "not_typed", reason: "asking" });
  const b = make({ typed: { outcome: "unsure" } });
  await b.c.poke();
  assert.equal(b.calls.at(-1).result, "unsure");
  assert.ok(!("reason" in b.calls.at(-1)));
});

test("typing blows up: unsure, never resent", async () => {
  const calls = [];
  const c = createChatHandover({
    post: async (b) => (calls.push(b), { ok: true, status: 200, json: { ready: true, pending: true, handover: { id: "h", claimId: "c", text: "t" } } }),
    peer: { chatReady: () => ({ ok: true }), typeChat: async () => { throw new Error("pty gone"); } },
    appVersion: "0.4.16", machine: () => null, conversationId: () => null, resumed: false,
  });
  await c.poke();
  assert.equal(calls.at(-1).result, "unsure");
});

test("a resumed session with no known conversation waits; with one it may take messages", async () => {
  const a = make({ resumed: true, conv: null });
  await a.c.poke();
  assert.equal(a.calls[0].state, "not_ready");
  assert.deepEqual(actions(a.calls), ["check"]);
  const b = make({ resumed: true, conv: "abc" });
  await b.c.poke();
  assert.equal(b.calls[0].state, "ready");
});

test("a failed claim types nothing", async () => {
  const { c, typedTexts } = make({ claimOk: false });
  await c.poke();
  assert.deepEqual(typedTexts, []);
});

test("pokes during a run are folded into one more run, never two at once", async () => {
  let active = 0;
  let maxActive = 0;
  let checks = 0;
  const c = createChatHandover({
    post: async (b) => {
      if (b.action === "check") { checks++; active++; maxActive = Math.max(maxActive, active); await new Promise((r) => setTimeout(r, 5)); active--; }
      return { ok: true, status: 200, json: { ready: true, pending: false } };
    },
    peer: { chatReady: () => ({ ok: true }), typeChat: async () => ({ outcome: "typed" }) },
    appVersion: "0.4.16", machine: () => null, conversationId: () => null, resumed: false,
  });
  await Promise.all([c.poke(), c.poke(), c.poke()]);
  assert.equal(maxActive, 1);
  assert.equal(checks, 2);
});

test("the message text and the token never reach the log", async () => {
  const lines = [];
  const c = createChatHandover({
    post: async (b) => (b.action === "claim" ? { ok: true, status: 200, json: { handover: { id: "h", claimId: "c", text: "SECRET WORDS" } } } : { ok: false, status: 500, json: null }),
    peer: { chatReady: () => ({ ok: true }), typeChat: async () => { throw new Error("boom SECRET WORDS"); } },
    appVersion: "0.4.16", machine: () => null, conversationId: () => null, resumed: false,
    log: (l, m, x) => lines.push(JSON.stringify([l, m, x])),
  });
  await c.poke();
  await c.ownerSpoke();
  assert.ok(lines.length > 0);
  assert.ok(!lines.join("").includes("SECRET"), "an error message can carry the text, so only its kind is logged");
});

test("a message that arrived while the session was busy is picked up by the tick as soon as it is free, with no asking in between", async () => {
  const ready = { ok: false, why: "busy" };
  const { c, calls, typedTexts } = make({ ready });
  await c.poke();
  for (let i = 0; i < 5; i++) await c.tick();
  assert.deepEqual(actions(calls), ["check"], "nothing is asked while busy");
  ready.ok = true;
  await c.tick();
  assert.deepEqual(actions(calls), ["check", "check", "claim", "report:passed"]);
  assert.equal(typedTexts.length, 1);
  await c.tick();
  assert.equal(calls.length, 4, "passed on: the tick goes quiet");
});

test("nothing waiting: the tick never calls the site; not typed: it tries again", async () => {
  const none = make({ pending: false });
  await none.c.poke();
  await none.c.tick();
  assert.deepEqual(actions(none.calls), ["check"]);
  const back = make({ typed: { outcome: "not_typed", why: "busy" } });
  await back.c.poke();
  await back.c.tick();
  assert.equal(back.calls.filter((x) => x.action === "claim").length, 2);
});
