// Remote Control launch — bridge-side proof (task 5c8969cc, "Start with Remote
// Control on").
//
//   A launch link carrying `remoteControl=1` must spawn Claude Code with the
//   fixed literal `--remote-control` IMMEDIATELY after `claude` — on fresh,
//   `--resume <id>` and `--continue` launches — so the bootstrap prompt (the
//   last argv element) is never read as the flag's optional session name.
//   Without the field the argv is exactly today's. Codex never gets the flag
//   (card 1187: its sessions are shared through a server instead). Antigravity
//   gets it LAST, with its model, effort and auto mode on a fresh session only.
//   A new Antigravity session with a starting prompt does NOT get it on the
//   command line (1.6.7 then drops the prompt): the bridge types
//   `/remote-control` into the session once the task has begun.
//
// Same harness as worktree-fallback.test.mjs: the REAL bridge entry against the
// Node stand-in relay, with fake `claude`/`codex` shims on PATH that echo their
// argv between markers. SHELL=/usr/bin/false defeats the login-shell PATH
// capture so the shims win over any real install.
//
// Run: cd terminal/test && node --test remote-control-launch.test.mjs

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

import { writeFakeAgent, winEnv, killBridge, rmDir, withStartPromptRead, testHome } from "./fake-agent.mjs";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ENTRY = path.resolve(__dirname, "../bridge/src/index.js");
const ARGV_CMD = path.resolve(__dirname, "./argv-cmd.mjs");
const AGY_REMOTE_CMD = path.resolve(__dirname, "./agy-remote-cmd.mjs");
const HARD_TIMEOUT_MS = 20000;
const SECRET = "remote-control-launch-test-secret";
const RESUME_ID = "99999999-8888-7777-6666-555555555555";
const PROMPT = "Reply with exactly RC-PROMPT-OK";

/** A PATH dir holding `claude`, `codex` and `agy` shims that exec the argv echo stand-in. */
function makeFakeAgentBin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-fake-agents-"));
  for (const name of ["claude", "codex", "agy"]) {
    writeFakeAgent(dir, name, ARGV_CMD);
  }
  return dir;
}

function makeCommittedRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-rc-repo-"));
  execFileSync("git", ["-C", dir, "init", "-q"]);
  fs.writeFileSync(path.join(dir, "README"), "hi\n");
  execFileSync("git", ["-C", dir, "add", "README"]);
  execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init"]);
  return dir;
}

function spawnBridge(argv, env = {}) {
  const child = spawn(process.execPath, [BRIDGE_ENTRY, ...argv], {
    env: {
      ...winEnv(),
      PATH: process.env.PATH,
      HOME: testHome(),
      BRIDGE_MAX_SECONDS: "60",
      TERMINAL_APP_URL: "http://127.0.0.1:1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => process.stdout.write(d));
  child.stderr.on("data", (d) => process.stderr.write(d));
  return child;
}

function waitForText(getBuf, text, ms, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const iv = setInterval(() => {
      if (getBuf().includes(text)) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - started > ms) {
        clearInterval(iv);
        reject(new Error(`timed out after ${ms}ms waiting for ${label}: ${JSON.stringify(text)}`));
      }
    }, 25);
  });
}

async function connectBrowserLeg(relayUrl, session, browserToken) {
  let buf = "";
  const ws = new WebSocket(`${relayUrl}/?session=${session}&role=browser&token=${encodeURIComponent(browserToken)}`);
  ws.on("message", (data) => {
    buf += Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
  });
  await Promise.race([
    once(ws, "open"),
    new Promise((_, rej) => setTimeout(() => rej(new Error("browser ws open timeout")), 5000)),
  ]);
  return { ws, getBuf: () => buf };
}

/** Fire one launch link (extra link params merged in, plus an optional raw
 *  query suffix appended verbatim); resolve the argv the fake agent saw. */
async function launch(t, linkParams, rawSuffix = "", env = {}, seen = {}) {
  const session = `rc-${Math.random().toString(36).slice(2, 8)}`;
  const owner = "user-RC-" + Math.random().toString(36).slice(2, 8);
  const fakeBin = makeFakeAgentBin();
  const cwd = makeCommittedRepo();
  let relay;
  let bridge;
  let browser;
  t.after(async () => {
    try { browser?.terminate(); } catch { /* ignore */ }
    killBridge(bridge);
    if (relay) await relay.close();
    rmDir(fakeBin);
    rmDir(cwd);
  });

  const tokens = await mintSessionTokens({ sub: owner, idea: "idea-RC", sid: session, secret: SECRET });
  relay = await startStandinRelay({ port: 0, secret: SECRET });
  const launchUrl = buildLaunchDeepLink({ relay: relay.url, session, token: tokens.bridge, cwd, ...linkParams }) + rawSuffix;

  const leg = await connectBrowserLeg(relay.url, session, tokens.browser);
  browser = leg.ws;
  bridge = spawnBridge(["--launch-url", launchUrl], {
    PATH: [fakeBin, process.env.PATH].join(path.delimiter),
    SHELL: "/usr/bin/false",
    ...env,
  });

  await waitForText(leg.getBuf, "ARGV_END", HARD_TIMEOUT_MS, "argv marker");
  seen.screen = leg.getBuf();
  if (seen.wantReload) {
    // A reloaded page: the relay's own replay of the hello has no `dropped`.
    const again = await connectBrowserLeg(relay.url, session, tokens.browser);
    t.after(() => again.ws.terminate());
    await waitForText(again.getBuf, '"dropped"', HARD_TIMEOUT_MS, "what was left out, told to the new page");
    seen.reloaded = again.getBuf();
  }
  const m = leg.getBuf().match(/ARGV_BEGIN(.*?)ARGV_END/s);
  assert.ok(m, "argv markers present in the PTY stream");
  return withStartPromptRead(JSON.parse(m[1]));
}

test("fresh prompt launch with model+permissionMode+worktree+remoteControl: --remote-control first, prompt last", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, {
    model: "opus",
    permissionMode: "auto",
    worktree: true,
    remoteControl: true,
    prompt: PROMPT,
  });
  assert.equal(argv[0], "--remote-control", JSON.stringify(argv));
  assert.equal(argv[1], "--session-id");
  assert.equal(argv[argv.length - 1], PROMPT, "prompt is the LAST element, verbatim");
  assert.equal(argv.filter((a) => a === "--remote-control").length, 1, "flag appears once");
  assert.ok(argv.includes("--worktree") && argv.includes("--model") && argv.includes("--permission-mode"));
});

test("resume_id + remoteControl -> ['--remote-control','--resume',id]", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, { resumeId: RESUME_ID, remoteControl: true });
  assert.deepEqual(argv.slice(0, 3), ["--remote-control", "--resume", RESUME_ID]);
});

test("resume=1 + remoteControl -> ['--remote-control','--continue']", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, { resume: true, remoteControl: true });
  assert.deepEqual(argv.slice(0, 2), ["--remote-control", "--continue"]);
});

test("remoteControl absent -> argv[0] is --session-id, no flag (today's launch)", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, { prompt: PROMPT });
  assert.equal(argv[0], "--session-id");
  assert.ok(!argv.includes("--remote-control"));
});

test("agent=codex + remoteControl -> codex argv never has --remote-control", { timeout: 60000 }, async (t) => {
  // Codex is shared through a server, never through this flag; with a fake
  // codex there is no server to reach, so it starts as usual.
  const argv = await launch(t, { agent: "codex", prompt: PROMPT, remoteControl: true });
  assert.ok(!argv.includes("--remote-control"), JSON.stringify(argv));
});

// Card 1187: Antigravity's own model, effort, auto mode and Remote Control.
test("antigravity fresh launch with a task: model, effort and auto mode are passed, --remote-control is NOT", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, {
    agent: "antigravity",
    model: "gemini-4-neon",
    effort: "high",
    permissionMode: "auto",
    remoteControl: true,
    prompt: PROMPT,
  });
  assert.ok(!argv.includes("--remote-control"), JSON.stringify(argv));
  assert.deepEqual(argv.slice(0, 6), ["--model", "gemini-4-neon", "--effort", "high", "--mode", "auto"]);
  assert.equal(argv[argv.length - 2], "-i", "the prompt follows -i and is last");
});

test("antigravity fresh launch with no task: --remote-control stays on the command line", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, { agent: "antigravity", remoteControl: true });
  assert.equal(argv[argv.length - 1], "--remote-control", JSON.stringify(argv));
  assert.ok(!argv.includes("-i"), JSON.stringify(argv));
});

test("antigravity `-c` resume keeps --remote-control", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, { agent: "antigravity", resume: true, remoteControl: true, prompt: PROMPT });
  assert.equal(argv[0], "-c", JSON.stringify(argv));
  assert.equal(argv[argv.length - 1], "--remote-control", JSON.stringify(argv));
});

test("antigravity with a task: /remote-control is typed into the session once, after the task began", { timeout: 60000 }, async (t) => {
  const session = `rc-${Math.random().toString(36).slice(2, 8)}`;
  const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "vc-fake-agy-"));
  writeFakeAgent(fakeBin, "agy", AGY_REMOTE_CMD);
  const cwd = makeCommittedRepo();
  let relay;
  let bridge;
  let browser;
  t.after(async () => {
    try { browser?.terminate(); } catch { /* ignore */ }
    killBridge(bridge);
    if (relay) await relay.close();
    rmDir(fakeBin);
    rmDir(cwd);
  });
  const tokens = await mintSessionTokens({ sub: "user-RC-typed", idea: "idea-RC", sid: session, secret: SECRET });
  relay = await startStandinRelay({ port: 0, secret: SECRET });
  const launchUrl = buildLaunchDeepLink({ relay: relay.url, session, token: tokens.bridge, cwd, agent: "antigravity", remoteControl: true, prompt: PROMPT });
  const leg = await connectBrowserLeg(relay.url, session, tokens.browser);
  browser = leg.ws;
  bridge = spawnBridge(["--launch-url", launchUrl], { PATH: [fakeBin, process.env.PATH].join(path.delimiter), SHELL: "/usr/bin/false" });
  let logs = "";
  bridge.stderr.on("data", (d) => { logs += d; });

  await waitForText(leg.getBuf, "TYPED_TIMES=1;", HARD_TIMEOUT_MS, "the typed command");
  await waitForText(() => logs, "antigravity remote control on", HARD_TIMEOUT_MS, "the record");
  const argv = JSON.parse(leg.getBuf().match(/ARGV_BEGIN(.*?)ARGV_END/s)[1]);
  assert.ok(argv.includes("-i") && !argv.includes("--remote-control"), JSON.stringify(argv));
  assert.match(logs, /conversation id found[\s\S]*antigravity remote control typed/);
});

// A key pressed while the command is going in must not land between the command and its Enter.
test("antigravity with a task: the person's key waits until the command's Enter has gone", { timeout: 60000 }, async (t) => {
  const session = `rc-${Math.random().toString(36).slice(2, 8)}`;
  const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "vc-fake-agy-"));
  writeFakeAgent(fakeBin, "agy", AGY_REMOTE_CMD);
  const cwd = makeCommittedRepo();
  let relay;
  let bridge;
  let browser;
  t.after(async () => {
    try { browser?.terminate(); } catch { /* ignore */ }
    killBridge(bridge);
    if (relay) await relay.close();
    rmDir(fakeBin);
    rmDir(cwd);
  });
  const tokens = await mintSessionTokens({ sub: "user-RC-key", idea: "idea-RC", sid: session, secret: SECRET });
  relay = await startStandinRelay({ port: 0, secret: SECRET });
  const launchUrl = buildLaunchDeepLink({ relay: relay.url, session, token: tokens.bridge, cwd, agent: "antigravity", remoteControl: true, prompt: PROMPT });
  const leg = await connectBrowserLeg(relay.url, session, tokens.browser);
  browser = leg.ws;
  bridge = spawnBridge(["--launch-url", launchUrl], { PATH: [fakeBin, process.env.PATH].join(path.delimiter), SHELL: "/usr/bin/false", VC_AGY_SLOW_BOX: "1" });

  await waitForText(leg.getBuf, "PASTE_SEEN", HARD_TIMEOUT_MS, "the command being pasted");
  browser.send(Buffer.from("x"), { binary: true }); // keys are binary frames
  await waitForText(leg.getBuf, "AFTER=x;", HARD_TIMEOUT_MS, "the key, after the command");
  assert.match(leg.getBuf(), /TYPED_TIMES=1;[\s\S]*AFTER=x;/);
});

test("antigravity resume: keeps its own model and mode, --remote-control still last", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, {
    agent: "antigravity",
    resumeId: RESUME_ID,
    model: "gemini-4-neon",
    effort: "high",
    permissionMode: "auto",
    remoteControl: true,
  });
  assert.deepEqual(argv.slice(0, 2), ["--conversation", RESUME_ID]);
  assert.equal(argv[argv.length - 1], "--remote-control", JSON.stringify(argv));
  assert.ok(!argv.includes("--model") && !argv.includes("--mode"), JSON.stringify(argv));
});

test("antigravity with nothing chosen: no model, mode or remote flag (today's launch)", { timeout: 60000 }, async (t) => {
  const argv = await launch(t, { agent: "antigravity", prompt: PROMPT });
  for (const flag of ["--model", "--effort", "--mode", "--remote-control"]) assert.ok(!argv.includes(flag), flag);
});

test("an older Antigravity: what it can't do is left out, and the terminal says so", { timeout: 60000 }, async (t) => {
  const seen = { wantReload: true };
  const argv = await launch(
    t,
    { agent: "antigravity", model: "gemini-4-neon", effort: "high", permissionMode: "auto", remoteControl: true, prompt: PROMPT },
    "",
    { VC_FAKE_HELP: "  --mode  Set the mode (accept-edits, plan)\n  --model", VC_FAKE_MODELS: "gemini-helium-low\tGemini Helium (Low)\n" },
    seen,
  );
  for (const flag of ["--model", "--effort", "--mode", "--remote-control"]) assert.ok(!argv.includes(flag), JSON.stringify(argv));
  assert.equal(argv[argv.length - 2], "-i", "the prompt still follows -i");
  assert.match(seen.screen, /doesn't have auto mode/);
  assert.match(seen.screen, /doesn't have Remote Control/);
  assert.match(seen.screen, /doesn't offer gemini-4-neon at high/);
  assert.match(seen.reloaded, /"dropped":\["auto","remote-control","model"\]/);
});

test("an older Codex: auto mode is left out, inline so the note stays on screen", { timeout: 60000 }, async (t) => {
  const seen = {};
  const argv = await launch(t, { agent: "codex", permissionMode: "auto", prompt: PROMPT }, "", { VC_FAKE_HELP: "  --no-alt-screen\n" }, seen);
  assert.ok(!argv.includes("--approve-for-me") && argv.includes("--no-alt-screen"), JSON.stringify(argv));
  assert.match(seen.screen, /doesn't have auto mode/);
});
