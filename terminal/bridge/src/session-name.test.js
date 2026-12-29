import { test } from "node:test";
import assert from "node:assert/strict";
import { createSessionNamer, MAX_NAME_REMINDERS } from "./session-name.js";

const ok = (json) => ({ ok: true, status: 200, json });
const flush = () => new Promise((r) => setImmediate(r));

function make({ answers = [], launchedWithPrompt = false } = {}) {
  const calls = [];
  const logs = [];
  let named = 0;
  const namer = createSessionNamer({
    command: "/x/vibecodes-msg",
    launchedWithPrompt,
    log: (...a) => logs.push(a),
    onNamed: () => { named += 1; },
    post: async (body) => {
      calls.push(body);
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (a instanceof Error) throw a;
      return a;
    },
  });
  return { namer, calls, logs, named: () => named };
}

// Card e90cd22f: a session names its own tab.
test("saving a name posts it, tells the page, and stops the reminders", async () => {
  const m = make({ answers: [ok({ named: false, typed: false }), ok({ named: true, typed: false })] });
  await m.namer.check();
  assert.deepEqual(m.calls, [{}], "the launch check carries no name");
  assert.match(m.namer.onPrompt(), /has no name yet/);
  assert.deepEqual(await m.namer.save("Empty cart fix"), { status: "ok", body: "Named." });
  assert.deepEqual(m.calls[1], { name: "Empty cart fix" });
  assert.equal(m.named(), 1);
  assert.equal(m.namer.onPrompt(), null);
});

test("a name the person typed stays, and the session is told so", async () => {
  const m = make({ answers: [ok({ named: true, typed: true })] });
  assert.deepEqual(await m.namer.save("Empty cart fix"), { status: "ok", body: "Saved, but the tab keeps the name the person typed." });
  assert.equal(m.named(), 1);
});

test("a name that couldn't be saved says why in one plain sentence, and the page isn't told", async () => {
  const cases = [
    [{ ok: false, status: 409, json: { error: "session-not-active" } }, /this session has ended/],
    [{ ok: false, status: 401, json: { error: "Unauthorized" } }, /isn't signed in/],
    [{ ok: false, status: 400, json: { error: "empty-name" } }, /Give the tab a name/],
    [{ ok: false, status: 404, json: null }, /answered with an error \(404\)/],
    [{ ok: false, status: 500, json: { error: "relation x" } }, /answered with an error \(500\)/],
    [{ ok: false, status: 0, json: null }, /couldn't be reached/],
    [new Error("SECRET"), /couldn't be reached/],
  ];
  for (const [answer, words] of cases) {
    const m = make({ answers: [answer] });
    const r = await m.namer.save("Empty cart fix");
    assert.equal(r.status, "error");
    assert.match(r.body, words);
    assert.doesNotMatch(r.body, /\n|SECRET|relation/);
    assert.equal(m.named(), 0);
  }
});

test("a failed save doesn't stop the reminders", async () => {
  const m = make({ answers: [ok({ named: false }), { ok: false, status: 500, json: null }] });
  await m.namer.check();
  await m.namer.save("Empty cart fix");
  assert.match(m.namer.onPrompt(), /has no name yet/);
});

test("the launch message gets no reminder; the next prompt does", async () => {
  const m = make({ answers: [ok({ named: false })], launchedWithPrompt: true });
  await m.namer.check();
  assert.equal(m.namer.onPrompt(), null);
  assert.match(m.namer.onPrompt(), /has no name yet/);
});

test("a session that already has a name (a card's title, say) is never reminded", async () => {
  const m = make({ answers: [ok({ named: true })] });
  await m.namer.check();
  assert.equal(m.namer.onPrompt(), null);
  await flush();
  assert.equal(m.calls.length, 1, "and the site isn't asked again");
});

test("reminders stop after ten", async () => {
  const m = make({ answers: [ok({ named: false })] });
  await m.namer.check();
  assert.equal(MAX_NAME_REMINDERS, 10);
  const given = Array.from({ length: 14 }, () => m.namer.onPrompt()).filter(Boolean);
  assert.equal(given.length, 10);
});

test("if the launch check failed there is no reminder, and the next prompt asks again", async () => {
  const m = make({ answers: [{ ok: false, status: 0, json: null }, ok({ named: false })] });
  await m.namer.check();
  assert.equal(m.namer.onPrompt(), null, "never a guess: the session may already have a name");
  await flush();
  assert.equal(m.calls.length, 2);
  assert.match(m.namer.onPrompt(), /has no name yet/);
});

test("a prompt that arrives before the check has answered isn't held up, and asks only once", async () => {
  let release;
  let asked = 0;
  const namer = createSessionNamer({
    command: "/x/vibecodes-msg",
    post: () => { asked += 1; return new Promise((r) => { release = r; }); },
  });
  const first = namer.check();
  assert.equal(namer.onPrompt(), null);
  assert.equal(asked, 1);
  release(ok({ named: false }));
  await first;
  assert.match(namer.onPrompt(), /has no name yet/);
});

test("a slow launch check can't undo a name saved meanwhile", async () => {
  let release;
  const namer = createSessionNamer({
    command: "/x/vibecodes-msg",
    post: (body) => (body.name ? Promise.resolve(ok({ named: true })) : new Promise((r) => { release = r; })),
  });
  const first = namer.check();
  await namer.save("Empty cart fix");
  release(ok({ named: false }));
  await first;
  assert.equal(namer.onPrompt(), null);
});

test("the reminder gives the command to run and keeps private details out", async () => {
  const m = make({ answers: [ok({ named: false })] });
  await m.namer.check();
  const text = m.namer.onPrompt();
  assert.ok(text.startsWith("[VibeCodes] "));
  assert.match(text, /run: `\/x\/vibecodes-msg name "<2 or 3 plain words, 20 characters at most/);
  assert.match(text, /never put passwords, keys or personal details in the name/);
  assert.match(text, /a greeting, a status question/);
  assert.match(text, /moves on to different work, run it again/);
});

test("the name is never written to the log", async () => {
  const m = make({ answers: [ok({ named: true })] });
  await m.namer.save("Secret project");
  const f = make({ answers: [{ ok: false, status: 500, json: null }] });
  await f.namer.save("Secret project");
  assert.doesNotMatch(JSON.stringify([...m.logs, ...f.logs]), /Secret project/);
});
