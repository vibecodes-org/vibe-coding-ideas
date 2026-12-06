// Card 943aeb0f: "End sessions & update" must also close the helper app, even
// when the helper's own control link is down. The close order rides on the
// session-end call: relay -> bridge frame -> bridge IPC -> helper clean quit.
//
// Covers: the shared frame, the helper's IPC check, the stand-in relay's
// `closeHelper=1` handling (twin of the real DO, pinned separately in
// relay/src/quit-helper.test.js), and the REAL bridge relaying the frame to
// its forking parent as {type:"quit-helper"}.
//
// Run: cd terminal/test && node --test quit-helper.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { startStandinRelay } from "./standin-relay.mjs";
import { mintSessionTokens, mintControlToken } from "../shared/session-token.mjs";
import { encodeAttachedFrame, encodeQuitHelperFrame, isAttachedFrame, isQuitHelperFrame } from "../shared/control-frames.mjs";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ENTRY = path.resolve(__dirname, "../bridge/src/index.js");
const MINI_PARENT = path.resolve(__dirname, "./mini-parent.mjs");
const SECRET = "quit-helper-test-secret";

async function waitFor(pred, ms, label, pollMs = 25) {
  const started = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - started > ms) throw new Error(`timed out after ${ms}ms waiting for ${label}`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

test("quit-helper frame round-trips and is disjoint from other frames", () => {
  assert.equal(isQuitHelperFrame(encodeQuitHelperFrame()), true);
  assert.equal(isQuitHelperFrame(encodeAttachedFrame()), false);
  assert.equal(isQuitHelperFrame(JSON.stringify({ type: "quit-helper" })), false);
  assert.equal(isAttachedFrame(encodeQuitHelperFrame()), false);
  assert.equal(isQuitHelperFrame(undefined), false);
});

test("helper: isQuitHelperMessage accepts only the exact quit-helper message", () => {
  const { isQuitHelperMessage } = require("../helper/lifecycle.js");
  assert.equal(isQuitHelperMessage({ type: "quit-helper" }), true);
  assert.equal(isQuitHelperMessage({ type: "busy", busy: true }), false);
  assert.equal(isQuitHelperMessage({ t: "quit-helper" }), false);
  assert.equal(isQuitHelperMessage(null), false);
  assert.equal(isQuitHelperMessage("quit-helper"), false);
});

async function openTextLeg(relayUrl, session, role, token) {
  const ws = new WebSocket(`${relayUrl}/?session=${session}&role=${role}&token=${encodeURIComponent(token)}`);
  const leg = { ws, texts: [], closed: null };
  ws.on("message", (data, isBinary) => { if (!isBinary) leg.texts.push(String(data)); });
  ws.on("close", (code, reasonBuf) => { leg.closed = [code, reasonBuf ? reasonBuf.toString() : ""]; });
  await Promise.race([once(ws, "open"), new Promise((_, rej) => setTimeout(() => rej(new Error("open timeout")), 5000))]);
  return leg;
}

async function endWith(t, query) {
  const session = `qh-${Math.random().toString(36).slice(2, 8)}`;
  const owner = `user-${Math.random().toString(36).slice(2, 8)}`;
  const relay = await startStandinRelay({ port: 0, secret: SECRET });
  t.after(() => relay.close());
  const tokens = await mintSessionTokens({ sub: owner, idea: "idea-QH", sid: session, secret: SECRET });
  const browser = await openTextLeg(relay.url, session, "browser", tokens.browser);
  const bridge = await openTextLeg(relay.url, session, "bridge", tokens.bridge);
  await waitFor(() => relay.sessions.get(session)?.bridge && relay.sessions.get(session)?.browser, 5000, "pair live");
  const control = await mintControlToken({ sub: owner, sid: session, secret: SECRET });
  const res = await fetch(`${relay.httpUrl}/end?session=${session}${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${control}` },
  });
  await waitFor(() => browser.closed && bridge.closed, 5000, "both legs closed");
  return { res, bridge, browser };
}

test("POST /end with closeHelper=1 sends the bridge (only) a quit-helper frame before closing it", { timeout: 15000 }, async (t) => {
  const { res, bridge, browser } = await endWith(t, "&closeHelper=1");
  assert.deepEqual(await res.json(), { ended: true, helperCloseSent: true });
  assert.ok(bridge.texts.some((x) => isQuitHelperFrame(x)), "bridge leg got the close order");
  assert.equal(browser.texts.some((x) => isQuitHelperFrame(x)), false, "the browser never gets it");
  assert.deepEqual(bridge.closed, [1000, "ended-by-user"]);
});

test("an ordinary POST /end never sends the close order", { timeout: 15000 }, async (t) => {
  const { res, bridge } = await endWith(t, "");
  assert.deepEqual(await res.json(), { ended: true });
  assert.equal(bridge.texts.some((x) => isQuitHelperFrame(x)), false);
});

test("the real bridge hands the close order to its helper over IPC", { timeout: 40000 }, async (t) => {
  const session = `qh-b-${Math.random().toString(36).slice(2, 8)}`;
  const owner = `user-${Math.random().toString(36).slice(2, 8)}`;
  const relay = await startStandinRelay({ port: 0, secret: SECRET });
  t.after(() => relay.close());
  const tokens = await mintSessionTokens({ sub: owner, idea: "idea-QH", sid: session, secret: SECRET });
  const browser = await openTextLeg(relay.url, session, "browser", tokens.browser);
  t.after(() => { try { browser.ws.terminate(); } catch { /* ignore */ } });

  const mini = spawn(process.execPath, [MINI_PARENT, BRIDGE_ENTRY, "--cmd", "sleep 30"], {
    env: {
      PATH: process.env.PATH,
      RELAY_URL: relay.url,
      SESSION_ID: session,
      BRIDGE_TOKEN: tokens.bridge,
      BRIDGE_MAX_SECONDS: "60",
      TERMINAL_APP_URL: "http://127.0.0.1:1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  mini.stdout.setEncoding("utf8");
  mini.stdout.on("data", (d) => { out += d; });
  mini.stderr.on("data", () => {});
  t.after(() => { if (mini.exitCode === null) mini.kill("SIGKILL"); });
  const lines = () => out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const bridgePid = (await waitFor(() => lines().find((m) => m.type === "bridge-pid"), 10000, "bridge-pid")).pid;
  t.after(() => { try { process.kill(bridgePid, "SIGKILL"); } catch { /* ignore */ } });
  await waitFor(() => relay.sessions.get(session)?.bridge && relay.sessions.get(session)?.browser, 15000, "pair live");

  const control = await mintControlToken({ sub: owner, sid: session, secret: SECRET });
  const res = await fetch(`${relay.httpUrl}/end?session=${session}&closeHelper=1`, {
    method: "POST",
    headers: { Authorization: `Bearer ${control}` },
  });
  assert.deepEqual(await res.json(), { ended: true, helperCloseSent: true });
  await waitFor(() => lines().find((m) => m.relayed && m.type === "quit-helper"), 10000, "quit-helper IPC message");
});
