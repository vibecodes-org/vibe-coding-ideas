// Run: node --test src/codex-server.test.js
// A fake `codex` stands in for the real one: a script that listens on the socket
// it is given, answers the app-server calls and writes down each one. Nothing
// here touches Codex.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";

import {
  codexScreenArgs,
  codexServerEnv,
  codexSessionTrust,
  createSharedCodexServer,
  lastCodexModel,
  trustedCodexFolders,
} from "./codex-server.js";

const skip = process.platform === "win32";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cx-"));
const started = new Set();

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A process we started stays listed for a moment after it dies, until it is
// collected, so "gone" is waited for.
const gone = async (pid) => {
  for (let t = 0; t < 2000 && alive(pid); t += 20) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
};

const fake = path.join(root, "codex");
fs.writeFileSync(
  fake,
  `#!${process.execPath}
const fs = require("fs");
const http = require("http");
const { WebSocketServer } = require(${JSON.stringify(createRequire(import.meta.url).resolve("ws"))});
const argv = process.argv.slice(2);
const env = process.env;
const note = (entry) => env.FAKE_LOG && fs.appendFileSync(env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
note({ spawned: argv, cwd: process.cwd(), env: Object.keys(env).filter((k) => /^(VIBECODES|CLAUDE|BRIDGE_|TERMINAL_|CODEX_)/.test(k)).sort() });
if (env.FAKE_EXIT) process.exit(1);
if (env.FAKE_IGNORE_TERM) process.on("SIGTERM", () => {});
const move = (from, to, id) => {
  const file = require("path").join(env.CODEX_HOME || "/nonexistent", from, "rollout-" + id + ".jsonl");
  if (fs.existsSync(file)) fs.renameSync(file, require("path").join(env.CODEX_HOME, to, "rollout-" + id + ".jsonl"));
};
// Codex's own archive command.
if (argv.includes("archive")) {
  note({ cli: "archive", id: argv[argv.length - 1] });
  if (env.FAKE_ARCHIVE_FAILS && fs.existsSync(env.FAKE_ARCHIVE_FAILS)) process.exit(1);
  move("sessions", "archived_sessions", argv[argv.length - 1]);
  process.exit(0);
}
const socket = argv[argv.indexOf("--listen") + 1].slice("unix://".length);
const server = http.createServer();
new WebSocketServer({ server }).on("connection", (ws) => ws.on("message", (data) => {
  const { id, method, params } = JSON.parse(data);
  if (id === undefined) return;
  if (method !== "initialize") note({ method, params });
  const busy = (env.FAKE_BUSY || "").split(",");
  const answers = {
    initialize: () => ({ userAgent: "fake" }),
    "account/read": () => ({ account: { type: env.FAKE_ACCOUNT || "chatgpt", email: "someone@example.com" } }),
    "remoteControl/enable": () => ({ status: "connecting" }),
    "remoteControl/status/read": () => ({ status: env.FAKE_STATUS || "connected", environmentId: "env-1" }),
    "remoteControl/client/list": () => ({ data: env.FAKE_CLIENTS ? [{ clientId: "c1" }] : [], nextCursor: null }),
    "remoteControl/pairing/start": () => ({ manualPairingCode: env.FAKE_CODE || "ABCD-EFGH" }),
    "thread/list": () => ({ data: params.ancestorThreadId === env.FAKE_PARENT ? [{ id: "helper-1" }] : [] }),
    "thread/turns/list": () => ({ data: [{ id: "turn-" + params.threadId, status: busy.includes(params.threadId) ? "inProgress" : "completed" }] }),
    "turn/interrupt": () => ({}),
    "thread/archive": () => {
      // As Codex does: the saved conversation moves to the archived folder.
      if (env.FAKE_ARCHIVE_FAILS && fs.existsSync(env.FAKE_ARCHIVE_FAILS)) return null;
      move("sessions", "archived_sessions", params.threadId);
      return {};
    },
    "thread/unarchive": () => ({}),
    "thread/name/set": () => ({}),
  };
  const result = answers[method] ? answers[method]() : null;
  ws.send(JSON.stringify(result ? { id, result } : { id, error: { message: answers[method] ? "failed" : "unknown" } }));
}));
if (!env.FAKE_NO_SOCKET) server.listen(socket);
else setInterval(() => {}, 1000);
`,
  { mode: 0o755 },
);

let n = 0;
/** A server of its own folder, with a log of what reached the fake program. */
function make(env = {}, extra = {}) {
  n += 1;
  const dir = path.join(root, `s${n}`);
  const log = path.join(root, `log${n}.jsonl`);
  const childEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...env, FAKE_LOG: log };
  const shared = createSharedCodexServer({ dir, env: childEnv, command: fake, watch: null, ...extra });
  const entries = () => {
    if (!fs.existsSync(log)) return [];
    const all = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    for (const e of all) started.add(e.pid);
    return all;
  };
  const spawns = () => entries().filter((e) => e.spawned);
  const calls = (method) => entries().filter((e) => e.method === method);
  const record = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, "codex.json"), "utf8"));
    } catch {
      return null;
    }
  };
  return { shared, dir, childEnv, entries, spawns, calls, record };
}

after(() => {
  for (const name of fs.readdirSync(root)) {
    if (name.endsWith(".jsonl")) for (const line of fs.readFileSync(path.join(root, name), "utf8").trim().split("\n")) started.add(JSON.parse(line).pid);
  }
  for (const pid of started) {
    if (alive(pid)) process.kill(pid, "SIGKILL");
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("every session joins one server, started without remote control and without the session's environment", { skip }, async () => {
  const s = make({ VIBECODES_PEER_HOOK: "/private/hook", CLAUDE_CODE_X: "1", BRIDGE_CMD: "x", CODEX_COMPANION: "1", CODEX_HOME: "/somewhere" });
  const a = await s.shared.join("a");
  const b = await s.shared.join("b");
  assert.equal(a.ok, true, a.reason);
  assert.equal(b.ok, true, b.reason);
  assert.equal(a.socket, b.socket);
  assert.equal(s.spawns().length, 1);
  const [spawned] = s.spawns();
  assert.deepEqual(spawned.spawned, ["-c", "check_for_update_on_startup=false", "app-server", "--listen", `unix://${a.socket}`]);
  assert.deepEqual(spawned.env, ["CODEX_HOME"]);
  assert.equal(fs.statSync(s.dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(s.dir, "codex.json")).mode & 0o777, 0o600);
  assert.deepEqual(s.record().users.map((u) => u.sessionId), ["a", "b"]);
  assert.equal(s.calls("remoteControl/enable").length, 0, "joining never switches Remote Control on");
  await a.leave();
  await b.leave();
  assert.equal(await gone(spawned.pid), true);
  assert.equal(fs.existsSync(path.join(s.dir, "codex.json")), false);
  assert.equal(fs.existsSync(a.socket), false);
});

test("stopping one session interrupts and archives its conversations and leaves the other's alone", { skip }, async () => {
  const s = make({ FAKE_BUSY: "a1,helper-1", FAKE_PARENT: "a1" });
  const a = await s.shared.join("a");
  const b = await s.shared.join("b");
  await a.noteThread("a1");
  await a.noteThread("a1");
  await a.noteThread("a2");
  await b.noteThread("b1");
  assert.deepEqual(s.record().users[0].threads, ["a1", "a2"]);
  await a.leave();
  assert.deepEqual(s.calls("turn/interrupt").map((c) => c.params), [
    { threadId: "a1", turnId: "turn-a1" },
    { threadId: "helper-1", turnId: "turn-helper-1" },
  ]);
  assert.deepEqual(s.calls("thread/archive").map((c) => c.params.threadId).sort(), ["a1", "a2", "helper-1"]);
  // Everything is interrupted before anything is archived.
  const methods = s.entries().map((e) => e.method).filter((m) => m === "turn/interrupt" || m === "thread/archive");
  assert.ok(methods.lastIndexOf("turn/interrupt") < methods.indexOf("thread/archive"));
  assert.deepEqual(s.record().users.map((u) => u.sessionId), ["b"]);
  assert.equal(alive(s.spawns()[0].pid), true, "another session is still using it");
  await b.leave();
  assert.equal(await gone(s.spawns()[0].pid), true);
});

test("remote control is switched on only once every session's settings are on the server", { skip }, async () => {
  const s = make();
  const a = await s.shared.join("a");
  const b = await s.shared.join("b");
  await a.attached();
  let enabled = null;
  const pending = a.enableRemoteControl().then((r) => (enabled = r));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(s.calls("remoteControl/enable").length, 0, "session b isn't attached yet");
  await b.attached();
  await pending;
  assert.deepEqual(enabled, { ok: true });
  assert.deepEqual(s.calls("remoteControl/enable").map((c) => c.params), [{ ephemeral: true }]);
  await a.leave();
  await b.leave();
});

test("a phone code is offered only when no phone is linked, and is never written or printed", { skip }, async () => {
  const printed = [];
  const originals = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    originals[level] = console[level];
    console[level] = (...args) => printed.push(args.join(" "));
  }
  try {
    const first = make({ FAKE_CODE: "WXYZ-1234" });
    const a = await first.shared.join("a");
    assert.deepEqual(await a.linkPhone(), { kind: "code", code: "WXYZ-1234" });
    assert.doesNotMatch(fs.readFileSync(path.join(first.dir, "codex.json"), "utf8"), /WXYZ/);
    await a.leave();
  } finally {
    Object.assign(console, originals);
  }
  assert.doesNotMatch(printed.join("\n"), /WXYZ/);

  const linked = await make({ FAKE_CLIENTS: "1" }).shared.join("a");
  assert.deepEqual(await linked.linkPhone(), { kind: "linked" });
  await linked.leave();

  // A "code" that could move the cursor or print text of its own is not a code.
  const odd = await make({ FAKE_CODE: "\u001b[2Jhello" }).shared.join("a");
  assert.deepEqual(await odd.linkPhone(), { kind: "no-code" });
  await odd.leave();
});

test("remote control that errors or stays off is reported", { skip }, async () => {
  for (const [status, reason] of [
    ["errored", "remote-control-errored"],
    ["disabled", "remote-control-disabled"],
  ]) {
    const s = make({ FAKE_STATUS: status }, { connectWaitMs: 300, attachWaitMs: 100 });
    const a = await s.shared.join("a");
    assert.deepEqual(await a.enableRemoteControl(), { ok: false, reason });
    await a.leave();
  }
});

test("when the server can't be had, nothing is left running", { skip }, async () => {
  for (const [env, reason, extra] of [
    [{ FAKE_ACCOUNT: "apiKey" }, "not-chatgpt"],
    [{ FAKE_EXIT: "1" }, "server-exited"],
    [{ FAKE_NO_SOCKET: "1" }, "no-socket", { socketWaitMs: 600 }],
  ]) {
    const s = make(env, extra);
    assert.deepEqual(await s.shared.join("a"), { ok: false, reason }, reason);
    assert.equal(await gone(s.spawns()[0].pid), true, `${reason}: server still running`);
    assert.equal(s.record(), null, `${reason}: record left`);
  }
});

test("a missing program, or a socket path too long to use, is refused without starting anything", { skip }, async () => {
  const missing = createSharedCodexServer({ dir: path.join(root, "m"), env: { PATH: "/nowhere" }, command: path.join(root, "nope") });
  assert.deepEqual(await missing.join("m"), { ok: false, reason: "not-started" });
  const long = createSharedCodexServer({ dir: path.join(root, "x".repeat(120)), env: {}, command: fake });
  assert.deepEqual(await long.join("l"), { ok: false, reason: "socket-path-too-long" });
});

test("a server that ignores being asked to stop is killed within the shutdown window", { skip }, async () => {
  const s = make({ FAKE_IGNORE_TERM: "1" });
  const a = await s.shared.join("a");
  const t = Date.now();
  await a.leave();
  assert.ok(Date.now() - t < 5000);
  assert.equal(await gone(s.spawns()[0].pid), true);
});

test("a server that dies is started again on the same socket, and attachment starts over", { skip }, async () => {
  const s = make();
  const a = await s.shared.join("a");
  await a.attached();
  const first = s.spawns()[0].pid;
  assert.equal(s.record().users[0].attached, first);
  process.kill(first, "SIGKILL");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await a.upstream(), a.socket);
  assert.equal(s.spawns().length, 2);
  const second = s.spawns()[1].pid;
  assert.equal(s.record().server.pid, second);
  assert.notEqual(s.record().users[0].attached, second, "not attached to the new one yet");
  await a.leave();
  assert.equal(await gone(second), true);
  assert.equal(await a.upstream(), null, "nothing restarts it once the session has left");
  assert.equal(s.spawns().length, 2);
});

/** A bridge of its own process, joined with one conversation, to be killed. */
async function otherBridge(s, sessionId, threadId, { watched = false, plain = false } = {}) {
  const moduleUrl = pathToFileURL(fileURLToPath(new URL("./codex-server.js", import.meta.url))).href;
  const bridge = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { createSharedCodexServer } = await import(${JSON.stringify(moduleUrl)});
       const shared = createSharedCodexServer({ dir: ${JSON.stringify(s.dir)}, env: ${JSON.stringify(s.childEnv)}, command: ${JSON.stringify(fake)}${watched ? "" : ", watch: null"} });
       const j = await shared.${plain ? "track" : "join"}(${JSON.stringify(sessionId)});
       await j.${plain ? "note" : "noteThread"}(${JSON.stringify(threadId)});
       console.log(j.ok ? "joined" : j.reason);
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  started.add(bridge.pid);
  const said = await new Promise((r) => {
    bridge.stdout.once("data", (d) => r(String(d).trim()));
    bridge.once("exit", (code) => r(`ended with ${code}`));
  });
  assert.equal(said, "joined");
  const kill = async () => {
    bridge.kill("SIGKILL");
    await new Promise((r) => bridge.once("exit", r));
  };
  return { kill };
}

test("a killed bridge's conversations are stopped by the next sweep, and the last one takes the server", { skip }, async () => {
  const s = make({ FAKE_BUSY: "dead-1" });
  const mine = await s.shared.join("alive");
  await mine.noteThread("alive-1");
  const other = await otherBridge(s, "dead", "dead-1");
  assert.equal(await s.shared.sweep(), 0, "its bridge is still running");
  await other.kill();
  assert.equal(await s.shared.sweep(), 1);
  assert.deepEqual(s.calls("turn/interrupt").map((c) => c.params.threadId), ["dead-1"]);
  assert.deepEqual(s.calls("thread/archive").map((c) => c.params.threadId), ["dead-1"]);
  assert.equal(alive(s.spawns()[0].pid), true);
  await mine.leave();

  const alone = make();
  const only = await otherBridge(alone, "dead", "dead-2");
  await only.kill();
  assert.equal(await alone.shared.sweep(), 1);
  assert.equal(await gone(alone.spawns()[0].pid), true);
  assert.equal(alone.record(), null);
});

test("the sweep never ends a process that isn't the recorded server, and clears old screen sockets", { skip }, async () => {
  const dir = path.join(root, "stale");
  fs.mkdirSync(dir);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  started.add(other.pid);
  const psStart = spawnSync("ps", ["-o", "lstart=", "-p", String(other.pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC0" }, encoding: "utf8" }).stdout.trim();
  const users = [{ sessionId: "x", pid: gone, started: "Mon Jan  1 00:00:00 2001", threads: [] }];
  fs.writeFileSync(path.join(dir, `p${gone}-ab12.sock`), "");
  fs.writeFileSync(path.join(dir, `p${process.pid}-cd34.sock`), "");
  const shared = createSharedCodexServer({ dir, env: {}, command: fake });
  for (const server of [
    // Same start time, but its command line doesn't name the socket.
    { pid: other.pid, started: psStart },
    // A reused pid: the start time differs.
    { pid: other.pid, started: "Mon Jan  1 00:00:00 2001" },
  ]) {
    fs.writeFileSync(path.join(dir, "codex.json"), JSON.stringify({ server, users }));
    assert.equal(await shared.sweep(), 1);
    assert.equal(alive(other.pid), true);
  }
  assert.deepEqual(fs.readdirSync(dir), [`p${process.pid}-cd34.sock`]);
  other.kill("SIGKILL");
});

test("unarchive and the conversation's name go to the server", { skip }, async () => {
  const s = make();
  const a = await s.shared.join("a");
  assert.equal(await a.unarchive("t1"), true);
  assert.equal(await a.nameThread("t1", "Card name · folder"), true);
  assert.deepEqual(s.calls("thread/unarchive").map((c) => c.params), [{ threadId: "t1" }]);
  assert.deepEqual(s.calls("thread/name/set").map((c) => c.params), [{ threadId: "t1", name: "Card name · folder" }]);
  await a.leave();
});

test("the server's environment keeps Codex's home and nothing of a session", () => {
  assert.deepEqual(codexServerEnv({ PATH: "/bin", CODEX_HOME: "/h", CODEX_SANDBOX: "x", VIBECODES_SESSION: "t", CLAUDECODE: "1", BRIDGE_CWD: "/x", TERMINAL_SESSION: "y" }), {
    PATH: "/bin",
    CODEX_HOME: "/h",
  });
});

test("folders are trusted only for a project Codex already trusts", () => {
  const config = [
    'model = "x"',
    '[projects."/Users/me/My Project"]',
    'trust_level = "trusted"',
    "[projects.'/Users/me/other']",
    "trust_level = 'untrusted'",
    '[projects."/Users/me/caf\\u00e9"]',
    'trust_level = "trusted" # yes',
    "[mcp_servers.x]",
    'trust_level = "trusted"',
  ].join("\n");
  assert.deepEqual([...trustedCodexFolders(config)], ["/Users/me/My Project", "/Users/me/café"]);
  const copy = "/Users/me/My Project/.claude/worktrees/abc";
  assert.deepEqual(codexSessionTrust({ configText: config, folders: ["/Users/me/My Project", copy, copy] }), ["/Users/me/My Project", copy]);
  assert.deepEqual(codexSessionTrust({ configText: config, folders: ["/Users/me/other", copy] }), []);
  assert.deepEqual(codexSessionTrust({ configText: null, folders: ["/Users/me/My Project", copy] }), []);
});

test("a conversation's last model and effort are read from Codex's record", () => {
  const home = path.join(root, "codex-home");
  const day = path.join(home, "sessions", "2026", "12", "28");
  fs.mkdirSync(day, { recursive: true });
  fs.mkdirSync(path.join(home, "archived_sessions"));
  const id = "01a2bca7-92be-7113-bf07-8060190d9625";
  const turn = (model, effort) => JSON.stringify({ type: "turn_context", payload: { model, effort } });
  fs.writeFileSync(
    path.join(day, `rollout-2026-12-28T12-00-00-${id}.jsonl`),
    [turn("first", "low"), JSON.stringify({ type: "event_msg", payload: { message: '"turn_context"' } }), turn("last", "high"), "{half"].join("\n"),
  );
  const env = { CODEX_HOME: home };
  assert.deepEqual(lastCodexModel(id, env), { model: "last", effort: "high" });
  const archived = "01a2bca7-92be-7113-bf07-000000000000";
  fs.writeFileSync(path.join(home, "archived_sessions", `rollout-2026-12-27T12-00-00-${archived}.jsonl`), turn("old", undefined));
  assert.deepEqual(lastCodexModel(archived, env), { model: "old", effort: null });
  assert.equal(lastCodexModel("01a2bca7-92be-7113-bf07-111111111111", env), null);
  assert.equal(lastCodexModel("../../etc/passwd", env), null);
  assert.equal(lastCodexModel(id, { CODEX_HOME: path.join(root, "none") }), null);
});

test("the screen attaches to the session's own pass-through and starts in the given folder", () => {
  assert.deepEqual(
    codexScreenArgs({ cmdArgs: ["resume", "abc"], socket: "/s/1.sock", runDir: "/p/my copy", flags: ["-m", "m1"], prompt: "hello there" }),
    ["resume", "abc", "--remote", "unix:///s/1.sock", "-C", "/p/my copy", "-m", "m1", "hello there"],
  );
  assert.deepEqual(codexScreenArgs({ cmdArgs: [], socket: "/s/1.sock", runDir: "/p" }), ["--remote", "unix:///s/1.sock", "-C", "/p"]);
});

const ONE = "11111111-1111-4111-8111-111111111111";
const TWO = "22222222-2222-4222-8222-222222222222";

/** A Codex home holding these saved conversations, none archived. */
function codexHomeWith(...ids) {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  fs.mkdirSync(path.join(home, "sessions"));
  fs.mkdirSync(path.join(home, "archived_sessions"));
  for (const id of ids) fs.writeFileSync(path.join(home, "sessions", `rollout-${id}.jsonl`), "");
  const has = (folder, id) => fs.existsSync(path.join(home, folder, `rollout-${id}.jsonl`));
  return { home, open: (id) => has("sessions", id), archived: (id) => has("archived_sessions", id) };
}

const until = async (check, ms = 12_000) => {
  for (let t = 0; t < ms; t += 100) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return check();
};

test("a conversation that couldn't be archived stays owed until it has been", { skip }, async () => {
  const codex = codexHomeWith(ONE);
  const broken = path.join(codex.home, "broken");
  fs.writeFileSync(broken, "");
  const s = make({ CODEX_HOME: codex.home, FAKE_ARCHIVE_FAILS: broken });
  const a = await s.shared.join("a");
  await a.noteThread(ONE);
  await a.leave();
  assert.deepEqual(s.record().pending, [ONE], "still open to a phone, so still listed");
  assert.equal(await gone(s.spawns()[0].pid), true, "nobody is using the server");
  fs.rmSync(broken);
  await s.shared.sweep();
  assert.equal(codex.archived(ONE), true);
  assert.equal(s.record(), null);
});

test("a conversation a bridge and server both died with is archived by the next sweep", { skip }, async () => {
  const codex = codexHomeWith(ONE);
  const s = make({ CODEX_HOME: codex.home });
  const other = await otherBridge(s, "dead", ONE);
  await other.kill();
  const [first] = s.spawns();
  process.kill(first.pid, "SIGKILL");
  assert.equal(await gone(first.pid), true);
  await s.shared.sweep();
  assert.equal(codex.archived(ONE), true);
  assert.equal(s.calls("remoteControl/enable").length, 0, "the server started for it can't be reached by a phone");
  assert.equal(await gone(s.spawns().at(-1).pid), true);
  assert.equal(s.record(), null);
});

test("a conversation another session has resumed is not archived under it", { skip }, async () => {
  const codex = codexHomeWith(ONE);
  const s = make({ CODEX_HOME: codex.home });
  const b = await s.shared.join("b");
  const other = await otherBridge(s, "dead", ONE);
  await other.kill();
  await b.noteThread(ONE);
  await s.shared.sweep();
  assert.equal(codex.open(ONE), true);
  assert.equal(s.calls("thread/archive").length, 0);
  await b.leave();
  assert.equal(codex.archived(ONE), true);
});

test("resuming a conversation owed an archive takes it off the list", { skip }, async () => {
  const codex = codexHomeWith(ONE, TWO);
  const broken = path.join(codex.home, "broken");
  fs.writeFileSync(broken, "");
  const s = make({ CODEX_HOME: codex.home, FAKE_ARCHIVE_FAILS: broken });
  const a = await s.shared.join("a");
  await a.noteThread(ONE);
  await a.noteThread(TWO);
  await a.leave();
  await s.shared.keep(TWO);
  assert.deepEqual(s.record().pending, [ONE]);
  const b = await s.shared.join("b");
  await b.unarchive(ONE);
  assert.deepEqual(s.record().pending, []);
  assert.deepEqual(s.record().users[0].threads, [ONE]);
  fs.rmSync(broken);
  await b.leave();
  assert.equal(s.record(), null);
});

test("a killed bridge is finished by the watcher within seconds, with nothing else running", { skip }, async () => {
  const codex = codexHomeWith(ONE);
  const s = make({ CODEX_HOME: codex.home });
  const other = await otherBridge(s, "dead", ONE, { watched: true });
  const { watcher } = s.record();
  started.add(watcher.pid);
  await other.kill();
  assert.equal(await until(() => codex.archived(ONE)), true);
  assert.equal(await until(() => s.record() === null), true);
  assert.equal(await gone(s.spawns()[0].pid), true, "the server is stopped");
  assert.equal(await until(() => !alive(watcher.pid)), true, "and the watcher ends");
});

test("a second session on the same server starts no second watcher", { skip }, async () => {
  const watched = [];
  const s = make({}, { watch: () => (watched.push(1), { pid: process.pid, started: null }) });
  const a = await s.shared.join("a");
  const b = await s.shared.join("b");
  assert.equal(watched.length, 1);
  await a.leave();
  await b.leave();
});

/** A conversation id as Codex makes them (UUIDv7): it says when it was made. */
function madeAt(ms = Date.now()) {
  const time = ms.toString(16).padStart(12, "0");
  const tail = randomBytes(8).toString("hex");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${tail.slice(0, 3)}-8${tail.slice(3, 6)}-${tail.slice(4, 16)}`;
}
const BEFORE = () => madeAt(Date.now() - 60_000);
const serverStarts = (s) => s.spawns().filter((e) => e.spawned.includes("app-server")).length;

/** A Codex home where conversations can be saved as a session goes along. */
function emptyCodexHome() {
  const codex = codexHomeWith();
  const file = (folder, id) => path.join(codex.home, folder, `rollout-${id}.jsonl`);
  return {
    ...codex,
    save: (id) => (fs.writeFileSync(file("sessions", id), ""), id),
    reopen: (id) => fs.renameSync(file("archived_sessions", id), file("sessions", id)),
  };
}

test("an ordinary session's conversation is put away with Codex's own command when it ends, with no server", { skip }, async () => {
  const codex = emptyCodexHome();
  const s = make({ CODEX_HOME: codex.home });
  const a = await s.shared.track("a");
  assert.equal(a.ok, true, a.reason);
  const id = codex.save(madeAt());
  await a.note(id, { source: "startup" });
  assert.equal(codex.open(id), true, "a running session's conversation stays open");
  await a.leave();
  assert.equal(codex.archived(id), true);
  assert.equal(serverStarts(s), 0);
  assert.equal(s.record(), null);
});

test("a conversation started in Terminal is never put away", { skip }, async () => {
  const codex = emptyCodexHome();
  const s = make({ CODEX_HOME: codex.home });
  const a = await s.shared.track("a");
  const old = codex.save(BEFORE());
  const resumed = codex.save(madeAt(Date.now() + 1000));
  const unknown = codex.save(ONE);
  // Switched to from inside the session: one made before it, one made while it was open.
  await a.note(old);
  await a.note(resumed, { source: "resume" });
  // One whose age can't be told.
  await a.note(unknown);
  await a.leave();
  for (const id of [old, resumed, unknown]) assert.equal(codex.open(id), true, id);
  assert.equal(s.entries().length, 0, "Codex is not asked to do anything");
  assert.equal(s.record(), null);
});

test("a conversation VibeCodes started is put away again after it is reopened", { skip }, async () => {
  const codex = emptyCodexHome();
  const s = make({ CODEX_HOME: codex.home });
  const id = codex.save(madeAt(Date.now() - 500));
  const first = await s.shared.track("a");
  await first.note(id, { source: "startup" });
  await first.leave();
  codex.reopen(id);
  await new Promise((r) => setTimeout(r, 20));
  const again = await s.shared.track("b");
  await again.note(id, { source: "resume" });
  await again.leave();
  assert.equal(codex.archived(id), true);
});

test("an ordinary session whose bridge was killed is finished by the next sweep", { skip }, async () => {
  const codex = emptyCodexHome();
  const s = make({ CODEX_HOME: codex.home });
  const id = codex.save(madeAt(Date.now() + 1000));
  const other = await otherBridge(s, "dead", id, { plain: true });
  assert.equal(await s.shared.sweep(), 0, "its bridge is still running");
  assert.equal(codex.open(id), true);
  await other.kill();
  assert.equal(await s.shared.sweep(), 1);
  assert.equal(codex.archived(id), true);
  assert.equal(serverStarts(s), 0);
  assert.equal(s.record(), null);
});

test("an ordinary session whose bridge was killed is finished by the watcher", { skip }, async () => {
  const codex = emptyCodexHome();
  const s = make({ CODEX_HOME: codex.home });
  const id = codex.save(madeAt(Date.now() + 1000));
  const other = await otherBridge(s, "dead", id, { plain: true, watched: true });
  const { watcher } = s.record();
  started.add(watcher.pid);
  await other.kill();
  assert.equal(await until(() => codex.archived(id)), true);
  assert.equal(await until(() => s.record() === null), true);
});

test("a conversation Codex couldn't put away stays owed, and the tidy finds Codex where the session did", { skip }, async () => {
  const codex = emptyCodexHome();
  const broken = path.join(codex.home, "broken");
  fs.writeFileSync(broken, "");
  const s = make({ CODEX_HOME: codex.home, FAKE_ARCHIVE_FAILS: broken, PATH: `${root}:${process.env.PATH}` }, { command: "codex" });
  const a = await s.shared.track("a");
  const id = codex.save(madeAt());
  await a.note(id);
  await a.leave();
  assert.deepEqual(s.record().pending, [id]);
  fs.rmSync(broken);
  // The helper's tidy starts with a much shorter PATH.
  const tidy = createSharedCodexServer({ dir: s.dir, env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME, CODEX_HOME: codex.home }, watch: null });
  await tidy.sweep();
  assert.equal(codex.archived(id), true);
  assert.equal(s.record(), null);
});

test("an ordinary session doesn't keep the shared server running, or hold up Remote Control", { skip }, async () => {
  const s = make({}, { attachWaitMs: 8000 });
  const plain = await s.shared.track("plain");
  const a = await s.shared.join("a");
  await a.attached();
  const t0 = Date.now();
  assert.deepEqual(await a.enableRemoteControl(), { ok: true });
  assert.ok(Date.now() - t0 < 4000, "nothing to wait for");
  await a.leave();
  assert.equal(await gone(s.spawns()[0].pid), true, "the server is stopped");
  assert.deepEqual(s.record().users.map((u) => u.sessionId), ["plain"]);
  await plain.leave();
  assert.equal(s.record(), null);
});

test("a Terminal conversation resumed in a Remote Control session is stopped but not put away", { skip }, async () => {
  const codex = emptyCodexHome();
  const mine = codex.save(madeAt());
  const theirs = codex.save(BEFORE());
  const s = make({ CODEX_HOME: codex.home, FAKE_BUSY: theirs });
  const a = await s.shared.join("a");
  await a.noteThread(mine);
  await a.noteThread(theirs, { resumed: true });
  await a.leave();
  assert.deepEqual(s.calls("turn/interrupt").map((c) => c.params.threadId), [theirs]);
  assert.deepEqual(s.calls("thread/archive").map((c) => c.params.threadId), [mine]);
  assert.equal(codex.open(theirs), true);
  assert.equal(codex.archived(mine), true);
});

test("a dead bridge's resumed Terminal conversation is not put away by the sweep", { skip }, async () => {
  const codex = emptyCodexHome();
  const theirs = codex.save(BEFORE());
  const s = make({ CODEX_HOME: codex.home });
  const b = await s.shared.join("b");
  const moduleUrl = pathToFileURL(fileURLToPath(new URL("./codex-server.js", import.meta.url))).href;
  const bridge = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { createSharedCodexServer } = await import(${JSON.stringify(moduleUrl)});
       const shared = createSharedCodexServer({ dir: ${JSON.stringify(s.dir)}, env: ${JSON.stringify(s.childEnv)}, command: ${JSON.stringify(fake)}, watch: null });
       const j = await shared.join("dead");
       await j.noteThread(${JSON.stringify(theirs)}, { resumed: true });
       console.log("joined");
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  started.add(bridge.pid);
  const said = await new Promise((r) => {
    bridge.stdout.once("data", (d) => r(String(d).trim()));
    bridge.once("exit", (code) => r(`ended with ${code}`));
  });
  assert.equal(said, "joined");
  bridge.kill("SIGKILL");
  await new Promise((r) => bridge.once("exit", r));
  assert.equal(await s.shared.sweep(), 1);
  assert.equal(codex.open(theirs), true);
  assert.equal(s.calls("thread/archive").length, 0);
  await b.leave();
});
