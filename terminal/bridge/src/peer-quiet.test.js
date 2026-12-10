// Card 1139 (round two): a reopened Codex tab fires no hook until someone types
// (Codex sends SessionStart only with the first prompt), so its phase stays
// "unknown". A quiet tab with no unsent text must still take messages.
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
const pause = (ms = 10) => new Promise((r) => setTimeout(r, ms));

for (const agent of ["codex", "claude", "antigravity"]) {
  test(`${agent}: reopened tab, no hooks, quiet for a while: the message is typed, not held`, async () => {
    const { bridge, writes, tick } = make(agent);
    bridge.noteOutput(); // the banner and prompt, then silence
    tick(12_000);
    const p = bridge.deliver(msg());
    await pause();
    assert.equal(writes.length, 2);
    assert.equal(writes[1], "\r");
    if (agent === "antigravity") bridge.handleHook({ hookEventName: "PreInvocation", invocationNum: 0 });
    else hook(bridge, "UserPromptSubmit");
    assert.equal(await p, "delivered");
  });
}

test("tab still printing: the message waits, then is typed once the output goes quiet", async () => {
  const { bridge, writes, tick } = make();
  bridge.noteOutput();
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
