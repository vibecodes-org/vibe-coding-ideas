// Card 1187: Antigravity 1.6.7 drops its starting task when Remote Control is on the command line, so
// the task goes alone and `/remote-control` is typed afterwards. The screens below are what that
// version really draws (1 Jan 2027): a ">" row framed by lines, the grey-blue suggestion in palette
// colour 6, a typed slash command in colour 12 with its menu under the box, and questions and panels
// that leave the cursor somewhere else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgyRemoteControl, splitRemoteControl } from "./agy-remote-control.js";
import { createPeerBridge } from "./peer-bridge.js";

const LINE = "─".repeat(40);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The input box: `row` is what follows "> ", `x` the cursor column from 0. */
const box = (row = "", x = 2, mark = ">") =>
  `\x1b[2J\x1b[5;1H${LINE}\x1b[6;1H${mark} ${row}\x1b[7;1H${LINE}\x1b[8;1H? for shortcuts\x1b[6;${x + 1}H`;
const HINT = box("\x1b[36mAuto mode: edits & safe commands a...\x1b[39m");
const COMMAND_TYPED = box("\x1b[94m/remote-control\x1b[39m", 17) + "\x1b[8;1H> /remote-control  Turn on remote con...\x1b[6;18H";
const ON = "\x1b[3;1H  ⎿  Remote control on for this session.\x1b[6;3H";

/**
 * A stand-in for the program: a paste shows up in the box and Enter turns Remote Control on, unless
 * told otherwise.
 */
function make({ paste = COMMAND_TYPED, enter = HINT + ON, hold, screen = HINT, emptyForMs = 60 } = {}) {
  const writes = [];
  const logs = [];
  /** What each end of a hold said about the box, and how often the box was later seen empty. */
  const releases = [];
  let emptied = 0;
  const t = createAgyRemoteControl({
    writePty: (d) => {
      writes.push(d);
      if (d.startsWith("\x1b[200~") && paste !== null) t.noteOutput(paste);
      else if (d === "\r" && enter !== null) t.noteOutput(enter);
    },
    screenSize: () => ({ cols: 40, rows: 12 }),
    hold: hold ?? (() => (left) => releases.push(left)),
    boxEmptied: () => { emptied += 1; },
    emptyForMs,
    log: (...a) => logs.push(a),
    tickMs: 5,
    keyQuietMs: 60,
    pasteWaitMs: 100,
    confirmMs: 100,
    flushMs: 5,
  });
  if (screen !== null) t.noteOutput(screen);
  const person = (bytes) => t.personInput(bytes, (d) => writes.push(d));
  const messages = () => logs.map(([, msg, extra]) => (extra?.reason ? `${msg}: ${extra.reason}` : msg));
  return { t, writes, logs, person, messages, releases, emptied: () => emptied };
}

const PASTE = "\x1b[200~/remote-control\x1b[201~";
const typedCommand = (writes) => writes.filter((w) => w === PASTE).length;

test("the command line drops --remote-control only for a new Antigravity session with a starting task", () => {
  const tail = ["--remote-control"];
  assert.deepEqual(splitRemoteControl({ agent: "antigravity", hasPrompt: true, tail }), { tail: [], typeLater: true });
  // No task, a reopened conversation or `agy -c`: the flag works there and stays.
  assert.deepEqual(splitRemoteControl({ agent: "antigravity", hasPrompt: false, tail }), { tail, typeLater: false });
  // Remote Control off, or left out because this version hasn't got it.
  assert.deepEqual(splitRemoteControl({ agent: "antigravity", hasPrompt: true, tail: [] }), { tail: [], typeLater: false });
  for (const agent of ["claude", "codex"]) {
    assert.deepEqual(splitRemoteControl({ agent, hasPrompt: true, tail }), { tail, typeLater: false }, agent);
  }
});

test("nothing is typed until the conversation is found, then the command goes in once", async () => {
  const m = make();
  await wait(60);
  assert.deepEqual(m.writes, [], "an empty box alone is not a sign the task has begun");
  m.t.conversationFound();
  await wait(80);
  assert.deepEqual(m.writes, [PASTE, "\r"]);
  m.t.conversationFound();
  m.t.noteOutput(HINT);
  await wait(60);
  assert.equal(typedCommand(m.writes), 1, "never twice");
  assert.deepEqual(m.messages(), ["antigravity remote control typed", "antigravity remote control on"]);
  m.t.end();
  assert.equal(m.messages().length, 2, "nothing more to record at the end");
});

for (const [what, screen] of [
  ["part-typed words", box("fix the", 9)],
  ["part-typed words with the cursor moved to the start", box("fix the", 2)],
  ["a permission question", `\x1b[2J\x1b[5;1HAllow this command?\x1b[6;1H> 1. Yes\x1b[7;1H  2. No\x1b[9;1H`],
  ["a question with lines round it", `\x1b[2J\x1b[5;1H${LINE}\x1b[6;1H> 1. Red\x1b[7;1H  2. Blue\x1b[9;1H`],
  ["a panel that draws an empty box but keeps the cursor", box("") + "\x1b[11;1H"],
  ["shell mode", box("", 2, "!")],
  ["words on a second line", `\x1b[2J\x1b[5;1H${LINE}\x1b[6;1H> \x1b[7;1H  second line\x1b[8;1H${LINE}\x1b[6;3H`],
  ["the folder-trust question", `\x1b[2J\x1b[5;1HDo you trust this folder?\x1b[6;1H> Yes, I trust this folder\x1b[7;1H  No, exit\x1b[9;1H`],
]) {
  test(`never typed over ${what}; typed once the empty box is back`, async () => {
    const m = make({ screen });
    m.t.conversationFound();
    await wait(100);
    assert.deepEqual(m.writes, []);
    m.t.noteOutput(HINT);
    await wait(80);
    assert.deepEqual(m.writes, [PASTE, "\r"]);
    m.t.end();
  });
}

test("a totally blank box (everything erased) counts as empty", async () => {
  const m = make({ screen: box("") });
  m.person("ab\x7f\x7f");
  m.t.conversationFound();
  await wait(150);
  assert.equal(typedCommand(m.writes), 1);
  m.t.end();
});

test("a half-typed / command with the cursor moved home looks like the suggestion, but the keys say otherwise", async () => {
  const m = make();
  m.person("/model");
  m.person("\x01");
  m.t.noteOutput(box("\x1b[94m/model\x1b[39m", 2));
  m.t.conversationFound();
  await wait(150);
  assert.equal(typedCommand(m.writes), 0);
  m.t.end();
});

test("keys pressed in the last moment hold it back", async () => {
  const m = make();
  m.t.conversationFound();
  m.person("\x1b[A");
  m.person("\x15");
  await wait(30);
  assert.equal(typedCommand(m.writes), 0, "too soon after a key");
  await wait(120);
  assert.equal(typedCommand(m.writes), 1);
  m.t.end();
});

test("answering a question with a key is not a half-typed message", async () => {
  const m = make({ screen: `\x1b[2J\x1b[5;1HAllow this command?\x1b[6;1H> 1. Yes\x1b[7;1H  2. No\x1b[9;1H` });
  m.t.conversationFound();
  m.person("1");
  await wait(20);
  m.t.noteOutput(HINT);
  await wait(150);
  assert.equal(typedCommand(m.writes), 1);
  m.t.end();
});

test("the terminal's own replies are not the person typing", async () => {
  const m = make();
  m.person("\x1b]11;rgb:0000/0000/0000\x07");
  m.person("\x1b[12;1R");
  m.person("\x1b[I");
  m.t.conversationFound();
  await wait(40);
  assert.equal(typedCommand(m.writes), 1);
  m.t.end();
});

test("the person sent /remote-control themselves: it is left to them", async () => {
  const m = make();
  m.person("/remote-control\r");
  m.t.conversationFound();
  await wait(150);
  assert.equal(typedCommand(m.writes), 0);
  assert.deepEqual(m.messages(), ["antigravity remote control left to the person"]);
});

test("Remote Control already shows as on: nothing is typed", async () => {
  const m = make({ screen: HINT + ON });
  m.t.conversationFound();
  await wait(80);
  assert.equal(typedCommand(m.writes), 0);
  assert.deepEqual(m.messages(), ["antigravity remote control on"]);
});

test("the command doesn't show in the box: Enter is not pressed and it is never tried again", async () => {
  const m = make({ paste: `\x1b[2J\x1b[5;1HAllow this command?\x1b[6;1H> 1. Yes\x1b[9;1H` });
  m.t.conversationFound();
  await wait(200);
  assert.deepEqual(m.writes, [PASTE]);
  m.t.noteOutput(HINT);
  await wait(60);
  assert.equal(typedCommand(m.writes), 1);
  assert.deepEqual(m.messages(), ["antigravity remote control left off: not-submitted"]);
});

test("Enter pressed but Remote Control never says it is on: recorded as not confirmed", async () => {
  const m = make({ enter: HINT });
  m.t.conversationFound();
  await wait(220);
  assert.deepEqual(m.messages(), ["antigravity remote control typed", "antigravity remote control left off: not-confirmed"]);
});

test("keys pressed while the command is going in wait until Enter has gone", async () => {
  const m = make({ paste: null });
  m.t.conversationFound();
  while (typedCommand(m.writes) === 0) await wait(2);
  m.person("x");
  m.person("\x1b");
  assert.deepEqual(m.writes, [PASTE], "held");
  m.t.noteOutput(COMMAND_TYPED);
  await wait(80);
  assert.deepEqual(m.writes, [PASTE, "\r", "x", "\x1b"]);
  m.person("y");
  assert.equal(m.writes.at(-1), "y", "typing is direct again");
  m.t.end();
});

test("the session ends first: nothing is typed and the record says so", async () => {
  const m = make({ screen: box("draft", 7) });
  m.t.conversationFound();
  await wait(30);
  m.t.end();
  m.t.noteOutput(HINT);
  m.t.end();
  await wait(60);
  assert.deepEqual(m.writes, []);
  assert.deepEqual(m.messages(), ["antigravity remote control left off: session-ended"]);
});

test("no conversation was ever found: left off and recorded, once", async () => {
  const m = make();
  m.t.leaveOff("conversation-not-found");
  m.t.conversationFound();
  await wait(60);
  m.t.end();
  assert.deepEqual(m.writes, []);
  assert.deepEqual(m.messages(), ["antigravity remote control left off: conversation-not-found"]);
});

test("the session ends before any conversation: recorded as not found", () => {
  const m = make();
  m.t.end();
  assert.deepEqual(m.messages(), ["antigravity remote control left off: conversation-not-found"]);
});

test("waits while another message is being typed into the session", async () => {
  let busy = true;
  let released = 0;
  const m = make({ hold: () => (busy ? null : () => { released += 1; }) });
  m.t.conversationFound();
  await wait(60);
  assert.deepEqual(m.writes, []);
  busy = false;
  await wait(80);
  assert.deepEqual(m.writes, [PASTE, "\r"]);
  assert.equal(released, 1);
  m.t.end();
});

test("the record holds no screen content, link or typed words", async () => {
  const m = make({ enter: HINT + ON + "\x1b[4;1H     Hostname: some-host https://example.test/secret" });
  m.person("private words\r");
  m.t.conversationFound();
  await wait(200);
  m.t.end();
  assert.doesNotMatch(JSON.stringify(m.logs), /private words|some-host|example\.test|Hostname/);
});

test("peer messages wait while the command is going in, then go through", async () => {
  const writes = [];
  const pb = createPeerBridge({
    agent: "antigravity",
    explicitCmd: false,
    envValue: null,
    replyCommand: "vibecodes-msg",
    writePty: (d) => writes.push(d),
    delay: () => Promise.resolve(),
    startsIdle: true,
  });
  pb.handleHook({ hookEventName: "SessionStart" });
  pb.handleHook({ hookEventName: "Stop" });
  const release = pb.holdTyping();
  assert.equal(typeof release, "function");
  const sent = pb.deliver({ id: "1", from: { sid: "s", agent: "claude" }, text: "hello" });
  await wait(20);
  assert.deepEqual(writes, [], "nothing typed while held");
  release();
  await sent;
  assert.equal(writes.length, 2);
});

test("no hold while a message is already being typed", async () => {
  let go;
  const pb = createPeerBridge({
    agent: "antigravity",
    explicitCmd: false,
    envValue: null,
    replyCommand: "vibecodes-msg",
    writePty: () => {},
    delay: () => new Promise((r) => { go ??= r; }),
    startsIdle: true,
  });
  pb.handleHook({ hookEventName: "SessionStart" });
  pb.handleHook({ hookEventName: "Stop" });
  void pb.deliver({ id: "1", from: { sid: "s", agent: "claude" }, text: "hello" });
  await wait(5);
  assert.equal(pb.state.phase, "typing");
  assert.equal(pb.holdTyping(), null);
  go();
});

// The command was pasted and never recognised, so it may still be sitting in the box (card 1187).
const NOT_RECOGNISED = box("\x1b[94m/remote-contr\x1b[39m", 15);

test("command left unsent: the hold ends saying so, and the box seen empty later is reported once", async () => {
  const m = make({ paste: NOT_RECOGNISED });
  m.t.conversationFound();
  await wait(220);
  assert.deepEqual(m.releases, [{ unsent: true }]);
  await wait(150);
  assert.equal(m.emptied(), 0, "not while the text is still there");
  m.t.noteOutput(HINT);
  await wait(200);
  assert.equal(m.emptied(), 1);
  m.t.noteOutput(NOT_RECOGNISED + HINT);
  await wait(150);
  assert.equal(m.emptied(), 1, "and the watch is over");
  assert.equal(typedCommand(m.writes), 1, "never a second try");
  m.t.end();
});

test("command left unsent: a question on screen is not an empty box", async () => {
  const m = make({ paste: `\x1b[2J\x1b[5;1HAllow this command?\x1b[6;1H> 1. Yes\x1b[9;1H` });
  m.t.conversationFound();
  await wait(350);
  assert.equal(m.emptied(), 0);
  m.t.noteOutput(HINT);
  await wait(200);
  assert.equal(m.emptied(), 1);
  m.t.end();
});

test("command left unsent with the cursor moved to its start: still not empty", async () => {
  // Antigravity colours a slash command, so only the words say it is still there.
  const m = make({ paste: box("\x1b[94m/remote-control\x1b[39m", 2) });
  m.t.conversationFound();
  await wait(350);
  assert.deepEqual(m.releases, [{ unsent: true }]);
  assert.equal(m.emptied(), 0);
  m.t.end();
});

test("a paste that never showed: the empty box has to stay empty a while before it counts", async () => {
  const m = make({ paste: null, emptyForMs: 250 });
  m.t.conversationFound();
  while (m.releases.length === 0) await wait(5);
  await wait(60);
  assert.equal(m.emptied(), 0, "a late redraw could still show it");
  await wait(350);
  assert.equal(m.emptied(), 1);
  m.t.end();
});

test("command left unsent: the session ending stops the watch", async () => {
  const m = make({ paste: null, emptyForMs: 150 });
  m.t.conversationFound();
  while (m.releases.length === 0) await wait(5);
  m.t.end();
  await wait(250);
  assert.equal(m.emptied(), 0);
});

test("the command sent properly: the hold ends with nothing left in the box", async () => {
  const m = make();
  m.t.conversationFound();
  await wait(200);
  assert.deepEqual(m.releases, [undefined]);
  assert.equal(m.emptied(), 0);
  m.t.end();
});

/** A real peer bridge for an idle Antigravity session, with a fake terminal. */
function idlePeer() {
  const writes = [];
  const status = [];
  let t = 1_700_000_000_000;
  const pb = createPeerBridge({
    agent: "antigravity",
    explicitCmd: false,
    envValue: null,
    replyCommand: "vibecodes-msg",
    writePty: (d) => writes.push(d),
    sendCarryOnStatus: (f) => status.push(f),
    now: () => t,
    delay: () => wait(1),
    startsIdle: true,
  });
  pb.handleHook({ hookEventName: "SessionStart" });
  const turnStarts = () => pb.handleHook({ hookEventName: "PreInvocation", invocationNum: 0 });
  const turnEnds = () => pb.handleHook({ hookEventName: "Stop", fullyIdle: true });
  turnEnds();
  const say = (text) => pb.deliver({ id: text, from: { sid: "s", agent: "claude" }, text });
  const at = (ms) => (t += ms);
  return { pb, writes, status, turnStarts, turnEnds, say, at };
}

test("unsent text in the box: no message is typed after it, and the waiting one goes in once the box is empty", async () => {
  const m = idlePeer();
  const release = m.pb.holdTyping();
  const sent = m.say("hello");
  release({ unsent: true });
  assert.equal(await sent, "waiting", "a message that was already waiting");
  assert.equal(await m.say("again"), "waiting", "and a new one");
  await wait(30);
  assert.deepEqual(m.writes, []);
  m.pb.boxEmptied();
  await wait(60);
  assert.equal(m.writes.length, 2);
  assert.ok(m.writes[0].indexOf("hello") < m.writes[0].indexOf("again"), "both, in order");
});

test("unsent text in the box: Ctrl-U clears the mark", async () => {
  const m = idlePeer();
  m.pb.holdTyping()({ unsent: true });
  m.pb.handleInput("\x15");
  await m.say("hello");
  assert.equal(m.writes.length, 2);
});

test("unsent text in the box: team chat and a carry-on wait too, and go once it is empty", async () => {
  const m = idlePeer();
  m.pb.holdTyping()({ unsent: true });
  m.at(2000);
  assert.deepEqual(m.pb.chatReady(), { ok: false, why: "draft" });
  await m.pb.requestCarryOn({ kind: "carry-on", taskNumber: 7, stepId: "11111111-1111-1111-1111-111111111111", at: 1, mode: "auto" });
  assert.equal(m.status.at(-1).why, "draft");
  m.pb.boxEmptied();
  m.at(2000);
  await m.pb.tick();
  assert.equal(m.writes.length, 2);
});

test("a message that waited is not typed over words the person started meanwhile, and still arrives", async () => {
  const m = idlePeer();
  const release = m.pb.holdTyping();
  const sent = m.say("hello");
  m.pb.handleInput("my own wo");
  release();
  assert.equal(await sent, "waiting");
  assert.deepEqual(m.writes, []);
  assert.equal(await m.say("again"), "waiting");
  // They send their words; the messages follow that reply, once, in order.
  m.turnStarts();
  m.turnEnds();
  await wait(40);
  assert.equal(m.writes.length, 2);
  assert.ok(m.writes[0].indexOf("hello") < m.writes[0].indexOf("again"));
});

test("held messages being typed after a reply look again after waiting too", async () => {
  const m = idlePeer();
  m.turnStarts();
  await m.say("first");
  await m.say("second");
  m.turnEnds();
  const release = m.pb.holdTyping();
  await wait(20);
  assert.equal(m.pb.state.phase, "typing", "taken, and waiting for the hold to end");
  m.pb.handleInput("x");
  release();
  await wait(20);
  assert.deepEqual(m.writes, []);
  assert.equal(m.pb.state.inbox.length, 2);
  m.turnStarts();
  m.turnEnds();
  await wait(40);
  assert.equal(m.writes.length, 2);
  assert.ok(m.writes[0].indexOf("first") < m.writes[0].indexOf("second"));
});

test("a message that waited while a reply began is kept for the end of it", async () => {
  const m = idlePeer();
  const release = m.pb.holdTyping();
  const sent = m.say("hello");
  m.turnStarts();
  release();
  assert.equal(await sent, "waiting");
  assert.deepEqual(m.writes, []);
  m.turnEnds();
  await wait(40);
  assert.equal(m.writes.length, 2);
});

test("a carry-on that waited is not typed over the person's words, and still arrives", async () => {
  const m = idlePeer();
  m.at(2000);
  const release = m.pb.holdTyping();
  const asked = m.pb.requestCarryOn({ kind: "carry-on", taskNumber: 7, stepId: "11111111-1111-1111-1111-111111111111", at: 1, mode: "auto" });
  m.pb.handleInput("x");
  release();
  await asked;
  assert.deepEqual(m.writes, []);
  assert.deepEqual(m.status.map((f) => [f.s, f.why]), [["held", "draft"]]);
  m.turnStarts();
  m.turnEnds();
  m.at(2000);
  await m.pb.tick();
  assert.equal(m.writes.length, 2);
  assert.match(m.writes[0], /#7/);
  assert.equal(m.status.at(-1).stepId, "11111111-1111-1111-1111-111111111111");
  assert.notEqual(m.status.at(-1).s, "held");
});

test("a new message typed together with held ones: after waiting, all of them are kept, in order", async () => {
  const m = idlePeer();
  m.turnStarts();
  await m.say("first");
  m.turnEnds();
  // Before the held one is typed, something takes the keyboard and another message arrives.
  const release = m.pb.holdTyping();
  const sent = m.say("second");
  m.pb.handleInput("x");
  release();
  assert.equal(await sent, "waiting");
  await wait(20);
  assert.deepEqual(m.writes, []);
  assert.deepEqual(m.pb.state.inbox.map((i) => i.id), ["first", "second"]);
});
