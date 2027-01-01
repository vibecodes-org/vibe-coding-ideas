// A session's own copy of the project (card 1187), end to end through the REAL
// bridge: where each program is actually started, what it is told, what a
// reopened session does, and what is written down for the tidy.
//
// Stand-in relay, fake `claude` / `codex` / `agy` on PATH (they report their
// arguments and folder), real throwaway git repositories and a throwaway HOME,
// so nothing on this machine's own records is read or written.
//
// Run: cd terminal/test && node --test separate-copy.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { startStandinRelay } from "./standin-relay.mjs";
import { mintSessionTokens } from "../shared/session-token.mjs";
import { buildLaunchDeepLink } from "../shared/deep-link.mjs";
import { writeFakeAgent, winEnv, killBridge, rmDir, withStartPromptRead, IS_WIN } from "./fake-agent.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ENTRY = path.resolve(__dirname, "../bridge/src/index.js");
const SECRET = "separate-copy-test-secret";
const WAIT_MS = 20000;
const skip = process.platform === "win32";

// What each fake program does: say where it is and what it was given, do the
// one thing the real program does that the bridge relies on, then wait.
const FAKE = `
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const argv = process.argv.slice(2);
const at = (flag) => argv[argv.indexOf(flag) + 1];
if (process.env.VC_FAKE === "claude" && argv.includes("--worktree")) {
  const id = at("--worktree");
  execFileSync("git", ["worktree", "add", "-q", "-b", "worktree-" + id, path.join(".claude", "worktrees", id)]);
}
// Codex's own archive and unarchive commands move the conversation's file.
const move = argv.includes("archive") ? ["sessions", "archived_sessions"] : argv.includes("unarchive") ? ["archived_sessions", "sessions"] : null;
if (process.env.VC_FAKE === "codex" && move) {
  const [from, to] = move.map((folder) => path.join(process.env.HOME, ".codex", folder));
  const name = "rollout-" + argv.at(-1) + ".jsonl";
  if (fs.existsSync(path.join(from, name))) {
    fs.mkdirSync(to, { recursive: true });
    fs.renameSync(path.join(from, name), path.join(to, name));
  }
  process.exit(0);
}
if (process.env.VC_FAKE === "codex" && !argv.includes("resume")) {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  const dir = path.join(process.env.HOME, ".codex", "sessions", String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "rollout-1.jsonl"), JSON.stringify({ type: "session_meta", payload: { id: "11111111-2222-3333-4444-555555555555", cwd: process.cwd(), source: "cli" } }) + "\\n");
}
process.stdout.write("RUN_BEGIN" + JSON.stringify({ argv, cwd: process.cwd() }) + "RUN_END\\n");
// Codex reports its conversation through its hooks: do what the hook command does.
if (process.env.VC_FAKE === "codex" && process.env.VC_FAKE_HOOK_ID && process.env.VIBECODES_PEER_HOOK) {
  const url = /url = "([^"]+)"/.exec(fs.readFileSync(process.env.VIBECODES_PEER_HOOK, "utf8"))[1];
  const resumed = argv.includes("resume");
  if (!resumed) {
    fs.mkdirSync(path.join(process.env.HOME, ".codex", "sessions"), { recursive: true });
    fs.writeFileSync(path.join(process.env.HOME, ".codex", "sessions", "rollout-" + process.env.VC_FAKE_HOOK_ID + ".jsonl"), "{}\\n");
  }
  await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hook_event_name: "SessionStart", source: resumed ? "resume" : "startup", session_id: process.env.VC_FAKE_HOOK_ID }) });
}
// An agent that names its tab: takes the reminder from the prompt hook and runs the command in it.
if (process.env.VC_FAKE_NAME && process.env.VIBECODES_PEER_HOOK) {
  const url = /url = "([^"]+)"/.exec(fs.readFileSync(process.env.VIBECODES_PEER_HOOK, "utf8"))[1];
  const prompt = process.env.VC_FAKE === "codex"
    ? { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "fix it" }
    : { hookEventName: "PreInvocation", conversationId: "c1", invocationNum: 0 };
  let command = null;
  for (let i = 0; i < 50 && !command; i++) {
    const answer = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(prompt) });
    // The backquoted part of "no name yet ... run: \`<command> name ..."
    command = /has no name yet.*?\x60(.+?) name /s.exec(JSON.stringify(await answer.json()))?.[1];
    if (!command) await new Promise((r) => setTimeout(r, 100));
  }
  execFileSync("/bin/sh", ["-c", command + ' name "' + process.env.VC_FAKE_NAME + '"'], { stdio: "ignore" });
}
// What the first prompt's hook hands this agent, written down: the request it was started with.
// Not for "agy mcp add": that adds the board connector and starts no conversation.
if (process.env.VC_FAKE_FIRST_OUT && process.env.VIBECODES_PEER_HOOK && argv[0] !== "mcp") {
  const url = /url = "([^"]+)"/.exec(fs.readFileSync(process.env.VIBECODES_PEER_HOOK, "utf8"))[1];
  const prompt = process.env.VC_FAKE === "codex"
    ? { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "fix it" }
    : { hookEventName: "PreInvocation", conversationId: "c1", invocationNum: 0 };
  // A real agent takes longer to start than the app takes to say what the session is called.
  await new Promise((r) => setTimeout(r, 1500));
  const answer = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(prompt) });
  fs.writeFileSync(process.env.VC_FAKE_FIRST_OUT + ".part", await answer.text());
  fs.renameSync(process.env.VC_FAKE_FIRST_OUT + ".part", process.env.VC_FAKE_FIRST_OUT);
}
process.stdin.resume();
`;
const CODEX_ID = "11111111-2222-3333-4444-555555555555";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function world(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vc-sep-")));
  t.after(() => rmDir(root));
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  const project = path.join(home, "projects", "demo");
  for (const dir of [home, bin, project]) fs.mkdirSync(dir, { recursive: true });
  sh(project, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(project, "README"), "hi\n");
  sh(project, "add", "README");
  sh(project, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  for (const [name, role] of [["claude", "claude"], ["codex", "codex"], ["agy", "antigravity"]]) {
    const script = path.join(root, `fake-${name}.mjs`);
    fs.writeFileSync(script, `process.env.VC_FAKE = ${JSON.stringify(role)};\n${FAKE}`);
    writeFakeAgent(bin, name, script);
  }
  return { root, home, bin, project, copies: path.join(home, ".vibecodes", "copies") };
}

function waitFor(check, label, getLog = () => "") {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const iv = setInterval(() => {
      const value = check();
      if (value) {
        clearInterval(iv);
        resolve(value);
      } else if (Date.now() - started > WAIT_MS) {
        clearInterval(iv);
        reject(new Error(`timed out waiting for ${label}\n${getLog().slice(-3000)}`));
      }
    }, 25);
  });
}

/** One launch through the bridge; resolves once the fake program has started. */
async function launch(t, w, link, env = {}, { started = true, ipc = false } = {}) {
  const session = `sep-${Math.random().toString(36).slice(2, 8)}`;
  const tokens = await mintSessionTokens({ sub: "user-S", idea: "idea-S", sid: session, secret: SECRET });
  const relay = await startStandinRelay({ port: 0, secret: SECRET });
  let browser;
  let bridge;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    browser?.terminate();
    if (bridge) killBridge(bridge);
    await relay.close();
  };
  // Before anything that can fail: a relay left open keeps the whole file running.
  t.after(close);
  let stream = "";
  browser = new WebSocket(`${relay.url}/?session=${session}&role=browser&token=${encodeURIComponent(tokens.browser)}`);
  browser.on("message", (data) => (stream += String(data)));
  await once(browser, "open");
  const url = buildLaunchDeepLink({ relay: relay.url, session, token: tokens.bridge, ...link });
  let log = "";
  bridge = spawn(process.execPath, [BRIDGE_ENTRY, "--launch-url", url], {
    env: {
      ...winEnv(w.home),
      PATH: [w.bin, process.env.PATH].join(path.delimiter),
      HOME: w.home,
      SHELL: "/usr/bin/false", // defeat the login-shell PATH capture so the fakes win
      BRIDGE_MAX_SECONDS: "60",
      TERMINAL_APP_URL: "http://127.0.0.1:1",
      ...env,
    },
    // With a channel the bridge believes the Mac app started it, which is when it sets up its hooks.
    stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc"] : [])],
  });
  bridge.stdout.on("data", (d) => (log += d));
  bridge.stderr.on("data", (d) => (log += d));
  /** Ask the bridge to stop, as the helper does, and wait for it to finish. */
  const stop = async () => {
    const gone = once(bridge, "exit");
    bridge.kill("SIGTERM");
    await gone;
    await close();
  };
  // An encrypted session's screen can't be read here: only its control frames can.
  if (!started) return { stream: () => stream, log: () => log, stop };
  const run = await waitFor(() => stream.match(/RUN_BEGIN(.*?)RUN_END/s), "the program to start", () => log);
  const { argv, cwd } = JSON.parse(run[1]);
  return {
    argv: withStartPromptRead(argv),
    rawArgv: argv,
    cwd,
    stream: () => stream,
    log: () => log,
    stop,
  };
}

const record = (w, id) => JSON.parse(fs.readFileSync(path.join(w.copies, `${id}.json`), "utf8"));
const records = (w) => (fs.existsSync(w.copies) ? fs.readdirSync(w.copies).filter((n) => n.endsWith(".json")) : []);
const onlyCopy = (w) => {
  const names = fs.readdirSync(path.join(w.project, ".claude", "worktrees"));
  assert.equal(names.length, 1, `one copy, got ${names}`);
  return path.join(w.project, ".claude", "worktrees", names[0]);
};

for (const agent of ["codex", "antigravity"]) {
  test(`${agent}: a second session is started inside its own copy and told so; the main folder is untouched`, { skip, timeout: 90000 }, async (t) => {
    const w = world(t);
    const s = await launch(t, w, { agent, cwd: w.project, worktree: true, prompt: "Do the thing" });
    const copy = onlyCopy(w);
    assert.equal(s.cwd, copy);
    assert.match(s.stream(), /this one has its own copy of the files/);
    const prompt = s.argv.find((a) => a.includes("Do the thing"));
    assert.ok(prompt?.includes(`your own copy of its files on this Mac: ${copy}`), `the agent is told where it is: ${prompt}`);
    assert.ok(!prompt.includes(`already in this board's project folder on this Mac: ${w.project}`), "not told it is in the main folder");
    assert.equal(sh(w.project, "status", "--porcelain"), "", "nothing shows in the main folder");
    await s.stop();
    const [name] = records(w);
    assert.equal(record(w, name.slice(0, -5)).runDir, copy);
    assert.ok(record(w, name.slice(0, -5)).lastUsedAt, "when it was last used is written down");
  });

  test(`${agent}: a session on its own works in the main folder, with no copy`, { skip, timeout: 90000 }, async (t) => {
    const w = world(t);
    const s = await launch(t, w, { agent, cwd: w.project, prompt: "Do the thing" });
    assert.equal(s.cwd, w.project);
    assert.equal(fs.existsSync(path.join(w.project, ".claude", "worktrees")), false);
    assert.deepEqual(records(w), []);
  });
}

test("antigravity: a copy is only added to its folders when the main folder is already trusted", { skip, timeout: 90000 }, async (t) => {
  const w = world(t);
  const untrusted = await launch(t, w, { agent: "antigravity", cwd: w.project, worktree: true });
  assert.ok(!untrusted.argv.includes(untrusted.cwd), "not trusted: it asks as usual");
  await untrusted.stop();

  const trusted = world(t);
  const dir = path.join(trusted.home, ".gemini", "antigravity-cli");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ trustedWorkspaces: [trusted.project] }));
  const s = await launch(t, trusted, { agent: "antigravity", cwd: trusted.project, worktree: true });
  const i = s.argv.indexOf("--add-dir");
  assert.equal(s.argv[i + 1], onlyCopy(trusted));
});

test("codex: resuming goes back into the copy it ran in, and sets the copy up again if it was removed", { skip, timeout: 120000 }, async (t) => {
  const w = world(t);
  const first = await launch(t, w, { agent: "codex", cwd: w.project, worktree: true });
  const copy = onlyCopy(w);
  await first.stop();

  const again = await launch(t, w, { agent: "codex", cwd: w.project, resumeId: CODEX_ID });
  assert.equal(again.cwd, copy);
  assert.deepEqual(again.argv.slice(0, 2), ["resume", CODEX_ID]);
  assert.doesNotMatch(again.stream(), /had been tidied away/);
  await again.stop();

  sh(w.project, "worktree", "remove", "--force", copy);
  const rebuilt = await launch(t, w, { agent: "codex", cwd: w.project, resumeId: CODEX_ID });
  assert.equal(rebuilt.cwd, copy);
  assert.match(rebuilt.stream(), /had been tidied away, so it has been set up again/);
});

test("claude: the copy it makes is written down, and put back before it is resumed", { skip, timeout: 120000 }, async (t) => {
  const w = world(t);
  const first = await launch(t, w, { cwd: w.project, worktree: true });
  const id = first.argv[first.argv.indexOf("--worktree") + 1];
  const copy = path.join(w.project, ".claude", "worktrees", id);
  await waitFor(() => fs.existsSync(path.join(w.copies, `${id}.json`)), "the copy to be recorded", first.log);
  assert.equal(record(w, id).agent, "claude");
  await first.stop();

  sh(w.project, "worktree", "remove", "--force", copy);
  const again = await launch(t, w, { cwd: w.project, resumeId: id });
  assert.equal(fs.existsSync(path.join(copy, "README")), true, "the copy is back");
  assert.match(again.stream(), /had been tidied away/);
});

/**
 * The app, answering the session key (the bridge sets up its hooks only for a session that has one)
 * and, when `names` is given, keeping the names sessions give themselves. `card`: the session
 * was launched on a card, so it has a name already.
 */
async function fakeApp(t, names = null, { card = false } = {}) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (names && req.url === "/api/terminal/session/name") {
        const { name } = JSON.parse(body);
        if (name) names.push(name);
        res.end(JSON.stringify({ named: card || names.length > 0, typed: false, ownName: names.at(-1) ?? null }));
        return;
      }
      const key = req.url === "/api/terminal/session/key";
      res.end(JSON.stringify(key ? { delivered: true, sessionKey: Buffer.alloc(32, 7).toString("base64") } : { delivered: false }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("codex: the conversation id its hooks report is told to the page, so Resume can name it", { skip, timeout: 90000 }, async (t) => {
  const w = world(t);
  const id = "01999999-aaaa-7bbb-8ccc-dddddddddddd";
  const env = { VC_FAKE_HOOK_ID: id, TERMINAL_APP_URL: await fakeApp(t) };
  const s = await launch(t, w, { agent: "codex", cwd: w.project, prompt: "Do the thing" }, env, { started: false, ipc: true });
  await waitFor(() => s.stream().includes(`"conv":"${id}"`), "the page to be told the conversation id", s.log);
});

for (const agent of ["codex", "antigravity"]) {
  test(`${agent}: a session in its own copy names its tab like any other`, { skip, timeout: 90000 }, async (t) => {
    const w = world(t);
    const names = [];
    const env = { VC_FAKE_NAME: "Empty cart fix", TERMINAL_APP_URL: await fakeApp(t, names) };
    const s = await launch(t, w, { agent, cwd: w.project, worktree: true }, env, { started: false, ipc: true });
    await waitFor(() => names.length > 0, "the name to reach the app", s.log);
    assert.deepEqual(names, ["Empty cart fix"]);
    await waitFor(() => s.stream().includes('"t":"session-named"'), "the page to be told", s.log);
    assert.ok(onlyCopy(w), "it was working in its own copy");
  });
}

// Card 1187: Antigravity is asked to name its tab with the request it was started with.
for (const [agent, card, asked] of [["antigravity", false, true], ["antigravity", true, false], ["codex", false, false]]) {
  test(`${agent}${card ? " on a card" : ""}: the starting request ${asked ? "carries" : "carries no"} reminder to name the tab`, { skip, timeout: 90000 }, async (t) => {
    const w = world(t);
    const out = path.join(w.root, "first-prompt.json");
    const env = { VC_FAKE_FIRST_OUT: out, TERMINAL_APP_URL: await fakeApp(t, [], { card }) };
    const s = await launch(t, w, { agent, cwd: w.project, prompt: "Do the thing" }, env, { started: false, ipc: true });
    await waitFor(() => fs.existsSync(out), "the first prompt to be answered", s.log);
    const answer = fs.readFileSync(out, "utf8");
    if (asked) assert.match(answer, /has no name yet/);
    else assert.doesNotMatch(answer, /has no name yet/);
  });
}

/** A conversation id that says it was made a minute from now, so it is after the session starts. */
const newConversationId = () => {
  const hex = (Date.now() + 60_000).toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7abc-8def-0123456789ab`;
};

test("codex: with Remote Control off, its conversation is put away when the session ends and brought back when reopened", { skip: skip || (IS_WIN && "Codex conversations aren't put away on Windows"), timeout: 120000 }, async (t) => {
  const w = world(t);
  const id = newConversationId();
  const env = { VC_FAKE_HOOK_ID: id, TERMINAL_APP_URL: await fakeApp(t) };
  const saved = (folder) => fs.existsSync(path.join(w.home, ".codex", folder, `rollout-${id}.jsonl`));
  const options = { started: false, ipc: true };
  const s = await launch(t, w, { agent: "codex", cwd: w.project, prompt: "Do the thing" }, env, options);
  await waitFor(() => s.stream().includes(`"conv":"${id}"`), "the conversation to be reported", s.log);
  await s.stop();
  assert.equal(saved("archived_sessions"), true, `put away\n${s.log().slice(-3000)}`);
  assert.equal(saved("sessions"), false);

  const again = await launch(t, w, { agent: "codex", cwd: w.project, resumeId: id }, env, options);
  await waitFor(() => saved("sessions"), "the conversation to be brought back", again.log);
  await waitFor(() => again.log().includes("peer message hooks reporting"), "the resumed program to report", again.log);
  await again.stop();
  assert.equal(saved("archived_sessions"), true, `put away again\n${again.log().slice(-3000)}`);
});

test("codex: a conversation VibeCodes didn't start is left in Codex's list", { skip: skip || (IS_WIN && "Codex conversations aren't put away on Windows"), timeout: 90000 }, async (t) => {
  const w = world(t);
  const sessions = path.join(w.home, ".codex", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `rollout-${CODEX_ID}.jsonl`), "{}\n");
  const env = { VC_FAKE_HOOK_ID: CODEX_ID, TERMINAL_APP_URL: await fakeApp(t) };
  const s = await launch(t, w, { agent: "codex", cwd: w.project, resumeId: CODEX_ID }, env, { started: false, ipc: true });
  await waitFor(() => s.log().includes("peer message hooks reporting"), "the program to report", s.log);
  await s.stop();
  assert.equal(fs.existsSync(path.join(sessions, `rollout-${CODEX_ID}.jsonl`)), true);
});
