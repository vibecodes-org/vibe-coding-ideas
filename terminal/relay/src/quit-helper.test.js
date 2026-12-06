// Card 943aeb0f: the real Durable Object's /end handling of `closeHelper=1`
// (the helper update flow's "end, then close the helper"). The close order is
// a quit-helper frame to the BRIDGE leg only, sent before the close; an
// ordinary end sends nothing extra. The stand-in relay twin is covered in
// terminal/test/quit-helper.test.mjs.
//
// Run: cd terminal/relay && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { TerminalRelay } from "./index.js";
import { isQuitHelperFrame } from "../../shared/control-frames.mjs";
import { mintControlToken } from "../../shared/session-token.mjs";
import { makeFakeStorage, makeFakeState, makeLiveSocket } from "./fake-do.test-util.js";

const SECRET = "quit-helper-do-secret";
const ENV = { VIBECODES_APP_URL: "https://app.example.test", TERMINAL_SESSION_SECRET: SECRET };
const SID = "sess-quit-helper-1";

function liveSession() {
  const now = Date.now();
  const storage = makeFakeStorage({ owner: "user-A", sid: SID, sessionStartedAt: now, lastActivityAt: now });
  const state = makeFakeState(storage);
  const bridge = makeLiveSocket(state, "bridge");
  const browser = makeLiveSocket(state, "browser");
  const relay = new TerminalRelay(state, ENV);
  relay.notifyAppSessionClosed = async () => {};
  return { bridge, browser, relay };
}

async function end(relay, query) {
  const control = await mintControlToken({ sub: "user-A", sid: SID, secret: SECRET });
  const url = `https://relay.example.test/end?session=${SID}${query}`;
  const req = new Request(url, { method: "POST", headers: { Authorization: `Bearer ${control}` } });
  return relay.handleEnd(req, new URL(url));
}

test("closeHelper=1: the bridge leg gets quit-helper before its close; the browser does not", async () => {
  const { bridge, browser, relay } = liveSession();
  const res = await end(relay, "&closeHelper=1");
  assert.deepEqual(await res.json(), { ended: true, helperCloseSent: true });
  assert.equal(bridge.sent.filter(isQuitHelperFrame).length, 1);
  assert.equal(browser.sent.filter(isQuitHelperFrame).length, 0);
  assert.deepEqual(bridge.closes, [[1000, "ended-by-user"]]);
});

test("an ordinary end sends no close order and answers exactly as before", async () => {
  const { bridge, relay } = liveSession();
  const res = await end(relay, "");
  assert.deepEqual(await res.json(), { ended: true });
  assert.equal(bridge.sent.filter(isQuitHelperFrame).length, 0);
});

test("closeHelper=1 with no live bridge leg reports no order sent", async () => {
  const { bridge, relay } = liveSession();
  bridge.serializeAttachment({ role: "bridge", sub: "user-A", retired: true });
  const res = await end(relay, "&closeHelper=1");
  assert.deepEqual(await res.json(), { ended: true });
});
