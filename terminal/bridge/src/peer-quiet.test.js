// Card 1139 (round two): a reopened Codex tab fires no hook until someone types
// (Codex sends SessionStart only with the first prompt), so its phase stays
// "unknown". A tab that is quiet, shows its empty input prompt last and has no
// unsent text takes messages. Silence alone does not: a choice screen is silent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPeerBridge } from "./peer-bridge.js";

const NOW = 1_700_000_000_000;
const FROM = { sid: "s1aaaaaa-1111", agent: "claude", folder: "app" };

function make(agent = "codex") {
  const writes = [];
  let t = NOW;
  const bridge = createPeerBridge({
    agent,
    explicitCmd: false,
    envValue: "me.proof",
    replyCommand: "/x/vibecodes-msg",
    writePty: (d) => writes.push(d),
    now: () => t,
    delay: (ms) => new Promise((r) => setTimeout(r, ms > 200 ? 30 : 1)),
  });
  return { bridge, writes, tick: (ms) => (t += ms) };
}
const msg = (id = "d1") => ({ id, from: FROM, text: "hi" });
const hook = (b, name) => b.handleHook({ hook_event_name: name });

const E = "\x1b";
// Screen text as each agent paints it (colours and cursor moves included).
const SCREENS = {
  codexPrompt: `${E}[2J${E}[H>_ OpenAI Codex (v0.1)\r\n${E}[2m model: gpt-5${E}[0m\r\n${E}[10;1H${E}[1m›${E}[0m ${E}[2mFind and fix a bug in @filename${E}[0m\r\n${E}[12;3H${E}[2m? for shortcuts                       100% context left${E}[0m`,
  // Real current Codex idle screen: a status line sits between prompt and footer.
  codexStatusWarn: `${E}[10;1H${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m\r\n${E}[11;3H${E}[2mGPT-5.6-Terra medium · ~/projects/vibe-coding-ideas · Read starting task file · Main [default]${E}[0m\r\n${E}[12;3H${E}[2m← for agents · ? for shortcuts            ⚠ 2 warnings · f2 to view${E}[0m`,
  codexStatusPlain: `${E}[10;1H${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m\r\n${E}[11;3H${E}[2mGPT-5.6-Terra medium · ~/projects/vibe-coding-ideas · Main [default]${E}[0m\r\n${E}[12;3H${E}[2m← for agents · ? for shortcuts${E}[0m`,
  codexStatusButUpdate: `${E}[10;1H Update available! 0.1 -> 0.2\r\n › 1. Update now\r\n${E}[11;3H${E}[2mGPT-5.6-Terra medium · ~/projects · Main${E}[0m\r\n${E}[12;3H? for shortcuts`,
  codexThreeStatus: `${E}[10;1H›${E}[0m Ask Codex to do anything\r\n a one\r\n b two\r\n c three\r\n? for shortcuts`,
  claudePrompt: `${E}[2J${E}[H${E}[38;5;174m ✻ Welcome to Claude Code${E}[0m\r\n╭──────────────────────────────╮\r\n│ > ${E}[7m ${E}[0m                          │\r\n╰──────────────────────────────╯\r\n  ? for shortcuts`,
  claudeTrust: `${E}[2J${E}[H Do you trust the files in this folder?\r\n\r\n /Users/x/new-clone\r\n\r\n ❯ 1. Yes, proceed\r\n   2. No, exit\r\n\r\n Enter to confirm · Esc to cancel`,
  claudePermission: `╭──────────────────────────────╮\r\n│ Bash command                 │\r\n│   npm install                │\r\n│ Do you want to proceed?      │\r\n│ ❯ 1. Yes                     │\r\n│   2. Yes, and don't ask again │\r\n│   3. No                      │\r\n╰──────────────────────────────╯`,
  codexUpdate: `${E}[2J${E}[H ✨ Update available! 0.1 -> 0.2\r\n\r\n › 1. Update now (runs \`npm install -g @openai/codex\`)\r\n   2. Skip\r\n   3. Skip until next version\r\n\r\n Press enter to continue`,
  codexPermission: `Would you like to run the following command?\r\n  $ rm -rf build\r\n› 1. Yes, proceed (y)\r\n  2. Yes, and don't ask again for this command (a)\r\n  3. No, and tell Codex what to do differently (esc)\r\n\r\n  Press enter to confirm or esc to cancel`,
  codexWorking: `${E}[10;1H• Working (12s • esc to interrupt)\r\n${E}[12;1H› Find and fix a bug in @filename\r\n  ? for shortcuts                       100% context left`,
  antigravityPrompt: `${E}[2J${E}[H Antigravity\r\n > ${E}[7m ${E}[0m\r\n`,
};
const pause = (ms = 10) => new Promise((r) => setTimeout(r, ms));

for (const [agent, screen] of [["codex", "codexPrompt"], ["codex", "codexStatusWarn"], ["codex", "codexStatusPlain"], ["claude", "claudePrompt"]]) {
  test(`${agent}: reopened tab, no hooks, quiet, empty prompt last: the message is typed, not held`, async () => {
    const { bridge, writes, tick } = make(agent);
    bridge.noteOutput(SCREENS[screen]);
    tick(12_000);
    const p = bridge.deliver(msg());
    await pause();
    assert.equal(writes.length, 2);
    assert.equal(writes[1], "\r");
    hook(bridge, "UserPromptSubmit");
    assert.equal(await p, "delivered");
  });
}

for (const [agent, screen] of [
  ["claude", "claudeTrust"],
  ["claude", "claudePermission"],
  ["codex", "codexUpdate"],
  ["codex", "codexPermission"],
  ["codex", "codexWorking"],
  ["codex", "codexStatusButUpdate"],
  ["codex", "codexThreeStatus"],
]) {
  test(`${agent}: quiet ${screen} screen with no hooks: the message is held and nothing is typed`, async () => {
    const { bridge, writes, tick } = make(agent);
    bridge.noteOutput(SCREENS[screen]);
    tick(60_000);
    assert.equal(await bridge.deliver(msg()), "waiting");
    bridge.tick();
    await pause();
    assert.equal(writes.length, 0);
  });
}

test("antigravity: its prompt is not recognised from the screen, so a quiet tab holds the message", async () => {
  const { bridge, writes, tick } = make("antigravity");
  bridge.noteOutput(SCREENS.antigravityPrompt);
  tick(60_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("a quiet tab with no screen text at all (nothing readable) holds", async () => {
  const { bridge, writes, tick } = make();
  tick(60_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("new output takes back a screen-based idle: a question appearing after the decision holds the next message", async () => {
  const { bridge, writes, tick } = make();
  bridge.noteOutput(SCREENS.codexPrompt);
  tick(12_000);
  bridge.tick();
  assert.equal(bridge.state.phase, "idle");
  bridge.noteOutput(SCREENS.codexUpdate);
  assert.equal(bridge.state.phase, "unknown");
  tick(12_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("tab still printing: the message waits, then is typed once the output goes quiet", async () => {
  const { bridge, writes, tick } = make();
  bridge.noteOutput(SCREENS.codexPrompt);
  tick(2_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
  tick(12_000);
  bridge.tick();
  await pause();
  assert.equal(writes.length, 2);
  hook(bridge, "UserPromptSubmit");
});

test("quiet but the person has unsent text: still held", async () => {
  const { bridge, writes, tick } = make();
  bridge.noteOutput(SCREENS.codexPrompt);
  bridge.handleInput("half a sen");
  tick(60_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("quiet while a permission prompt is open: still held", async () => {
  const { bridge, writes, tick } = make();
  hook(bridge, "PermissionRequest");
  tick(60_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("quiet while a turn is running (busy): still held", async () => {
  const { bridge, writes, tick } = make();
  hook(bridge, "UserPromptSubmit");
  tick(60_000);
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("after an unconfirmed paste (phase back to unknown) a quiet tab takes the next message", async () => {
  const { bridge, writes, tick } = make();
  hook(bridge, "Stop");
  bridge.noteOutput(SCREENS.codexPrompt);
  const first = bridge.deliver(msg("a"));
  await pause(80); // nothing confirms the submit
  assert.equal(await first, "unconfirmed");
  assert.equal(bridge.state.phase, "unknown");
  bridge.handleInput("\x15"); // the person clears the pasted text
  writes.length = 0;
  tick(12_000);
  const second = bridge.deliver(msg("b"));
  await pause();
  assert.equal(writes.length, 2);
  hook(bridge, "UserPromptSubmit");
  assert.equal(await second, "delivered");
});
