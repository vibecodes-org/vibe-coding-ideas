// A resumed Antigravity session keeps its model (card 1187).
//
// `agy --conversation <id>` and `agy -c` without `--model` reopen on
// Antigravity's own default, so the bridge reads which model the conversation
// last answered with and passes it back. Nothing about it travels in the launch
// link: an older or newer website makes no difference.
//
// Same harness as remote-control-launch.test.mjs: the REAL bridge entry against
// the stand-in relay, with a fake `agy` on PATH that echoes its argv, and a
// throwaway HOME holding the records Antigravity would have written.
//
// Run: cd terminal/test && node --test agy-resume-model.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { startStandinRelay } from "./standin-relay.mjs";
import { mintSessionTokens } from "../shared/session-token.mjs";
import { buildLaunchDeepLink } from "../shared/deep-link.mjs";
import { writeFakeAgent, winEnv, killBridge, rmDir, testHome } from "./fake-agent.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ENTRY = path.resolve(__dirname, "../bridge/src/index.js");
const ARGV_CMD = path.resolve(__dirname, "./argv-cmd.mjs");
const SECRET = "agy-resume-model-test-secret";
const ID = "99999999-8888-7777-6666-555555555555";
const OTHER = "99999999-8888-7777-6666-000000000000";
// One of the two models the fake `agy models` lists.
const KEPT = "gemini-helium-medium";

const answer = (model) => JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model, content: "ok" });

/**
 * Fire one resume link and answer what the fake agy was started with, and the screen.
 * @param {{ link: object, transcripts?: Record<string, string[]>, last?: boolean, env?: object }} o
 *   `transcripts`: conversation id -> the models it answered with. `last`:
 *   record ID as this folder's last conversation, as `agy -c` would reopen it.
 */
async function resume(t, { link, transcripts = {}, last = false, env = {} }) {
  const session = `ar-${Math.random().toString(36).slice(2, 8)}`;
  const home = testHome();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "vc-ar-bin-"));
  writeFakeAgent(bin, "agy", ARGV_CMD);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vc-ar-repo-"));
  execFileSync("git", ["-C", cwd, "init", "-q"]);

  const state = path.join(home, ".gemini", "antigravity-cli");
  for (const [id, models] of Object.entries(transcripts)) {
    const dir = path.join(state, "brain", id, ".system_generated", "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "transcript.jsonl"), models.map(answer).join("\n"));
  }
  if (last) {
    fs.mkdirSync(path.join(state, "cache"), { recursive: true });
    // Antigravity records the real folder, not a symlinked way to it.
    fs.writeFileSync(path.join(state, "cache", "last_conversations.json"), JSON.stringify({ [fs.realpathSync(cwd)]: ID, "/another/project": OTHER }));
  }

  let bridge;
  let browser;
  const relay = await startStandinRelay({ port: 0, secret: SECRET });
  t.after(async () => {
    try { browser?.terminate(); } catch { /* ignore */ }
    killBridge(bridge);
    await relay.close();
    rmDir(bin);
    rmDir(cwd);
  });

  const tokens = await mintSessionTokens({ sub: "user-AR", idea: "idea-AR", sid: session, secret: SECRET });
  const url = buildLaunchDeepLink({ relay: relay.url, session, token: tokens.bridge, cwd, agent: "antigravity", ...link });
  let screen = "";
  browser = new WebSocket(`${relay.url}/?session=${session}&role=browser&token=${encodeURIComponent(tokens.browser)}`);
  browser.on("message", (d) => { screen += d.toString("utf8"); });
  await once(browser, "open");

  bridge = spawn(process.execPath, [BRIDGE_ENTRY, "--launch-url", url], {
    env: {
      ...winEnv(home),
      PATH: [bin, process.env.PATH].join(path.delimiter),
      HOME: home,
      SHELL: "/usr/bin/false",
      BRIDGE_MAX_SECONDS: "60",
      TERMINAL_APP_URL: "http://127.0.0.1:1",
      ...env,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  bridge.stderr.on("data", (d) => process.stderr.write(d));

  const started = Date.now();
  while (!screen.includes("ARGV_END")) {
    assert.ok(Date.now() - started < 20000, `agy never started; screen: ${screen}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  const argv = JSON.parse(screen.match(/ARGV_BEGIN(.*?)ARGV_END/s)[1]);
  // The bridge adds its own folder and settings arguments; only these matter here.
  const pick = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "-c" || argv[i] === "--remote-control") pick.push(argv[i]);
    if (["--conversation", "--model", "--effort", "--mode"].includes(argv[i])) pick.push(argv[i], argv[++i]);
  }
  return { argv: pick, screen };
}

const UNKNOWN = /couldn't tell which model this conversation was using/;
const GONE = /couldn't confirm Antigravity still offers gemini-9-retired-low, the model this conversation was using/;

test("resume by id passes the model the conversation last used", { timeout: 60000 }, async (t) => {
  const { argv, screen } = await resume(t, { link: { resumeId: ID }, transcripts: { [ID]: ["gemini-4-neon-high", KEPT] } });
  assert.deepEqual(argv, ["--conversation", ID, "--model", KEPT]);
  assert.doesNotMatch(screen, UNKNOWN);
});

test("most recent resume passes the model of the conversation it will continue", { timeout: 60000 }, async (t) => {
  const { argv } = await resume(t, { link: { resume: true }, last: true, transcripts: { [ID]: [KEPT], [OTHER]: ["gemini-4-neon-high"] } });
  assert.deepEqual(argv, ["-c", "--model", KEPT]);
});

test("the model is kept with Remote Control on, and mode is not added", { timeout: 60000 }, async (t) => {
  const { argv } = await resume(t, { link: { resumeId: ID, remoteControl: true, permissionMode: "auto" }, transcripts: { [ID]: [KEPT] } });
  assert.deepEqual(argv, ["--conversation", ID, "--model", KEPT, "--remote-control"]);
});

test("resume by id with no record still opens, and says the model isn't known", { timeout: 60000 }, async (t) => {
  const { argv, screen } = await resume(t, { link: { resumeId: ID } });
  assert.deepEqual(argv, ["--conversation", ID]);
  assert.match(screen, UNKNOWN);
});

test("most recent resume with no record still opens, and says the model isn't known", { timeout: 60000 }, async (t) => {
  const { argv, screen } = await resume(t, { link: { resume: true } });
  assert.deepEqual(argv, ["-c"]);
  assert.match(screen, UNKNOWN);
});

test("a model no longer offered is left out, said plainly, and the session still opens", { timeout: 60000 }, async (t) => {
  for (const link of [{ resumeId: ID }, { resume: true }]) {
    const { argv, screen } = await resume(t, { link, last: true, transcripts: { [ID]: ["gemini-9-retired-low"] } });
    assert.deepEqual(argv, link.resume ? ["-c"] : ["--conversation", ID]);
    assert.match(screen, GONE);
    assert.doesNotMatch(screen, UNKNOWN);
  }
});

test("when the models can't be listed, the session still opens without one", { timeout: 60000 }, async (t) => {
  const { argv, screen } = await resume(t, { link: { resumeId: ID }, transcripts: { [ID]: [KEPT] }, env: { VC_FAKE_MODELS: "" } });
  assert.deepEqual(argv, ["--conversation", ID]);
  assert.match(screen, /couldn't confirm Antigravity still offers gemini-helium-medium/);
});
