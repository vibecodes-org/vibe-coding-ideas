// Card 1158: the empty typing box, read from a true copy of the screen. The layouts and the partial
// redraws below are what Claude Code 2.1.351 and Codex 0.175.0 really draw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createScreenBox } from "./screen-box.js";
import { createPeerBridge } from "./peer-bridge.js";

const LINE = "─".repeat(40);
const ARROW = { claude: "❯", codex: "›" };
const HINT = { claude: 'Try "fix lint errors"', codex: "Ask Codex to do anything" };
const settle = () => new Promise((r) => setTimeout(r, 20));
/** A full frame; `row` is the box's text after the arrow and a space, cursor column is 1-based. */
const frame = (agent, row, col = 3, arrow = ARROW[agent]) =>
  `\x1b[2J\x1b[5;1H${LINE}\x1b[6;1H${arrow} ${row}\x1b[7;1H${LINE}\x1b[8;1H  ⏵⏵ auto mode on (shift+tab to cycle)\x1b[6;${col}H`;
const dim = (t) => `\x1b[2m${t}\x1b[22m`;

async function read(agent, ...writes) {
  const box = createScreenBox({ agent, cols: 40, rows: 10 });
  for (const w of writes) box.write(w);
  await settle();
  return box.isEmpty();
}

for (const agent of ["claude", "codex"]) {
  test(`${agent}: an empty box, with or without the grey suggestion, is empty`, async () => {
    assert.equal(await read(agent, frame(agent, "")), true);
    assert.equal(await read(agent, frame(agent, dim(HINT[agent]))), true);
  });

  test(`${agent}: typed words, then cleared by a partial redraw`, async () => {
    const start = frame(agent, dim(HINT[agent]));
    const typed = "\x1b[6;3Hhalf typed\x1b[K";
    assert.equal(await read(agent, start, typed), false);
    assert.equal(await read(agent, start, typed, `\x1b[6;3H${dim(HINT[agent])}\x1b[K\x1b[6;3H`), true);
  });

  test(`${agent}: words with the cursor moved to the start, a menu, a shell prompt and a second line are not empty`, async () => {
    assert.equal(await read(agent, frame(agent, "recalled words")), false);
    assert.equal(await read(agent, frame(agent, "1. Yes, proceed")), false);
    assert.equal(await read(agent, frame(agent, "", 3, "!")), false);
    assert.equal(await read(agent, frame(agent, "", 3, " ")), false);
    // a first line left empty with words under it
    assert.equal(await read(agent, `\x1b[2J\x1b[5;1H${LINE}\x1b[6;1H${ARROW[agent]} \x1b[7;1H  words\x1b[8;1H${LINE}\x1b[6;3H`), false);
    // an old message in the conversation, not the box
    assert.equal(await read(agent, `\x1b[2J\x1b[6;1H${ARROW[agent]} \x1b[6;3H`), false);
  });
}

// Claude Code now shows a dim suggested next reply with the cursor before it. Not typed words.
test("claude: a dim suggested reply is an empty box, typed words are not", async () => {
  assert.equal(await read("claude", frame("claude", dim("Yes it's on"))), true);
  assert.equal(await read("claude", frame("claude", dim("Yes it's on")), "\x1b[6;3Hhello\x1b[K"), false);
  assert.equal(await read("claude", frame("claude", "Yes it's on")), false, "not dim means typed");
});

test("claude: the look-alike box on the agents screen is not the session's box", async () => {
  assert.equal(await read("claude", frame("claude", dim("describe a task for a new session"))), false);
});

// On many terminals Codex draws no lines: a plain or shaded strip with a blank row above and below.
test("codex without lines: empty only while its grey suggestion shows", async () => {
  const strip = (row) => `\x1b[2J\x1b[6;1H› ${row}\x1b[8;1H  GPT-6.2-Sol medium · ~/projects/x\x1b[6;3H`;
  assert.equal(await read("codex", strip(dim(HINT.codex))), true);
  assert.equal(await read("codex", strip("")), false, "maybe blank first lines of a longer message");
  assert.equal(await read("codex", strip("recalled words")), false);
  assert.equal(await read("claude", strip(dim(HINT.claude)).replace("›", "❯")), false, "Claude always draws its lines");
});

test("antigravity and unknown screens are never called empty", async () => {
  assert.equal(await read("antigravity", frame("claude", "")), false);
  assert.equal(await read("claude"), false);
});

function session(agent) {
  let t = 1_700_000_000_000;
  const bridge = createPeerBridge({
    agent, explicitCmd: false, envValue: "s.v", replyCommand: "/x", writePty: () => {}, now: () => t,
    screenSize: () => ({ cols: 40, rows: 10 }),
  });
  return { bridge, at: (ms) => (t += ms), show: async (d) => { bridge.noteOutput(d); await settle(); } };
}

for (const agent of ["claude", "codex"]) {
  test(`${agent}: a new session nobody has used is ready once its empty box has been quiet for ten seconds`, async () => {
    const s = session(agent);
    await s.show(frame(agent, dim(HINT[agent])));
    s.at(5_000);
    assert.equal(s.bridge.chatReady().ok, false);
    s.at(5_000);
    assert.deepEqual(s.bridge.chatReady(), { ok: true });
  });

  test(`${agent}: a new session showing a question, or a turn running, is not ready`, async () => {
    const q = session(agent);
    await q.show(frame(agent, "1. Yes, I trust this folder"));
    q.at(60_000);
    assert.equal(q.bridge.chatReady().ok, false);
    const w = session(agent);
    await w.show(frame(agent, "") + "\x1b[2;1HWorking (esc to interrupt)\x1b[6;3H");
    w.at(60_000);
    assert.equal(w.bridge.chatReady().ok, false);
  });

  test(`${agent}: words typed then deleted one by one stop blocking; a long line only part cleared keeps blocking`, async () => {
    const s = session(agent);
    s.bridge.handleHook({ hook_event_name: "Stop" });
    await s.show(frame(agent, dim(HINT[agent])));
    s.at(2_000);
    s.bridge.handleInput("hi");
    assert.equal(s.bridge.chatReady().ok, false, "a key just now: the screen may not have caught up");
    await s.show("\x1b[6;3Hhi\x1b[K");
    s.at(2_000);
    assert.deepEqual(s.bridge.chatReady(), { ok: false, why: "draft" });
    s.bridge.handleInput("\x7f\x7f");
    await s.show(`\x1b[6;3H${dim(HINT[agent])}\x1b[K\x1b[6;3H`);
    s.at(2_000);
    assert.deepEqual(s.bridge.chatReady(), { ok: true });
    s.bridge.handleInput("a long line");
    s.bridge.handleInput("\x15");
    await s.show("\x1b[6;3Hstill here\x1b[K");
    s.at(2_000);
    assert.equal(s.bridge.chatReady().ok, false);
  });
}

for (const agent of ["claude", "codex"]) {
  test(`${agent}: Escape stops a turn or closes a question without a hook: ready again once the empty box is quiet`, async () => {
    for (const ev of ["UserPromptSubmit", "PermissionRequest"]) {
      const s = session(agent);
      s.bridge.handleHook({ hook_event_name: ev, prompt: "go" });
      await s.show(frame(agent, "1. Yes, proceed"));
      s.at(60_000);
      assert.equal(s.bridge.chatReady().ok, false, `${ev}: the question is still open`);
      s.bridge.handleInput("\x1b");
      await s.show(frame(agent, dim(HINT[agent])));
      s.at(5_000);
      assert.equal(s.bridge.chatReady().ok, false, `${ev}: not sure yet`);
      s.at(5_000);
      assert.deepEqual(s.bridge.chatReady(), { ok: true }, ev);
    }
  });
}
