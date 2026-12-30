// Run: node --test src/codex-remote.test.js
// A fake shared server and pass-through stand in: nothing touches Codex.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { codexRemoteSettings, createCodexRemote } from "./codex-remote.js";
import { codexHookCurlConfig, createPeerBridge, startHookServer } from "./peer-bridge.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cxr-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ID = "01a2bc7c-b6b3-7a92-b85e-725834f78ce7";
const settle = () => new Promise((r) => setTimeout(r, 30));

/** A Codex home with one recorded conversation and one trusted project. */
function codexHome(trusted = []) {
  const home = fs.mkdtempSync(path.join(root, "h-"));
  fs.mkdirSync(path.join(home, "sessions", "2026"), { recursive: true });
  fs.writeFileSync(
    path.join(home, "sessions", "2026", `rollout-x-${ID}.jsonl`),
    JSON.stringify({ type: "turn_context", payload: { model: "gpt-saved", effort: "xhigh" } }) + "\n",
  );
  fs.writeFileSync(path.join(home, "config.toml"), trusted.map((f) => `[projects."${f}"]\ntrust_level = "trusted"\n`).join(""));
  return { CODEX_HOME: home };
}

const SESSION = {
  cmdArgs: ["-m", "gpt-new", "-c", "model_reasoning_effort=low"],
  mainDir: "/p",
  runDir: "/p/.claude/worktrees/w",
  curlrcPath: "/tmp/hook.curlrc",
  sessionVars: { VIBECODES_SESSION: "tok", VIBECODES_MAIL_DIR: "/m" },
  agents: [{ name: "atlas", path: "/a/atlas.toml" }],
  autoCompactWindow: 120000,
  note: "how to message",
  name: "A card · repo",
};

test("a new conversation gets everything the usual launch sets, at the chosen effort", () => {
  const s = codexRemoteSettings(SESSION, { method: "thread/start", threadId: null }, { env: codexHome(["/p"]) });
  assert.equal(s.developerInstructions, "how to message");
  assert.equal(s.model, null);
  assert.deepEqual(s.trustedFolders, ["/p", "/p/.claude/worktrees/w"]);
  assert.equal(s.config.model_reasoning_effort, "low");
  assert.equal(s.config.model_auto_compact_token_limit, 120000);
  assert.equal(s.config["agents.atlas.config_file"], "/a/atlas.toml");
  assert.equal(s.config["shell_environment_policy.set.VIBECODES_SESSION"], "tok");
  assert.equal(s.config["shell_environment_policy.set.VIBECODES_MAIL_DIR"], "/m");
  assert.ok(s.config.hooks.UserPromptSubmit);
  assert.ok(JSON.stringify(s.config.hooks).includes("/tmp/hook.curlrc"));
  assert.deepEqual(s.config.projects["/p"], { trust_level: "trusted" });
});

test("a resumed conversation keeps the model and effort it last ran on", () => {
  const s = codexRemoteSettings(SESSION, { method: "thread/resume", threadId: ID }, { env: codexHome() });
  assert.equal(s.model, "gpt-saved");
  assert.equal(s.config.model_reasoning_effort, "xhigh");
});

test("an untrusted project is not marked trusted, and absent settings are left out", () => {
  const s = codexRemoteSettings({ cmdArgs: [], mainDir: "/p", runDir: "/p" }, { method: "thread/start", threadId: null }, { env: codexHome(["/elsewhere"]) });
  assert.deepEqual(s.trustedFolders, []);
  assert.deepEqual(s.config, {});
});

// The shared server runs the hooks itself, with none of the session's environment.
test("a conversation on the shared server is reminded to name its tab, by its own session", { skip: process.platform === "win32" }, async (t) => {
  const bridge = createPeerBridge({
    agent: "codex",
    explicitCmd: false,
    envValue: "tok",
    writePty: () => {},
    screenSize: () => null,
    replyCommand: "vibecodes-msg",
    startsIdle: true,
    nameReminder: () => "NAME IT",
  });
  const secret = "s".repeat(32);
  const hooks = await startHookServer({ secret, onEvent: (j) => bridge.handleHook(j) });
  t.after(() => hooks.close());
  const curlrcPath = path.join(root, "naming hook.curlrc");
  fs.writeFileSync(curlrcPath, codexHookCurlConfig(hooks.port, secret));
  for (const [method, threadId] of [["thread/start", null], ["thread/resume", ID]]) {
    const { config } = codexRemoteSettings({ ...SESSION, curlrcPath }, { method, threadId }, { env: codexHome() });
    const { command } = config.hooks.UserPromptSubmit[0].hooks[0];
    const answer = await new Promise((resolve, reject) => {
      const child = execFile("/bin/sh", ["-c", command], { env: { PATH: process.env.PATH } }, (e, out) => (e ? reject(e) : resolve(out)));
      child.stdin.end(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: ID, prompt: "fix the cart" }));
    });
    assert.equal(JSON.parse(answer).hookSpecificOutput.additionalContext, "NAME IT", method);
  }
});

/** A fake server membership and pass-through that record what is asked of them. */
function harness({ join = {}, enable = { ok: true }, link = { kind: "code", code: "ABCD-EFGH" }, nameOk = () => true } = {}) {
  const calls = [];
  const notices = [];
  let hooks = null;
  const threads = [];
  const member = {
    ok: true,
    upstream: async () => "/nowhere",
    leave: async () => calls.push("leave"),
    noteThread: async (id) => calls.push(`note ${id}`),
    attached: async () => calls.push("attached"),
    enableRemoteControl: async () => {
      calls.push("enable");
      return typeof enable === "function" ? enable() : enable;
    },
    linkPhone: async () => link,
    unarchive: async (id) => calls.push(`unarchive ${id}`),
    nameThread: async (id, name) => {
      calls.push(`name ${name}`);
      return nameOk();
    },
    ...join,
  };
  const remote = createCodexRemote({
    sessionId: "s1",
    env: codexHome(),
    dir: root,
    shared: { join: async () => member },
    startPassThrough: async (deps) => {
      hooks = deps;
      return {
        socket: "/tmp/pass.sock",
        threadIds: () => threads,
        notify: (message) => notices.push(message) > 0,
        close: () => calls.push("through closed"),
      };
    },
  });
  const thread = async (method = "thread/start", ephemeral = false) => {
    if (!ephemeral) threads.push(ID);
    hooks.onThread({ id: ID, ephemeral, method });
    await settle();
  };
  return { remote, calls, notices, thread, hooks: () => hooks };
}

test("a conversation the screen resumed is noted as resumed, a new or forked one is not", async () => {
  const notes = [];
  const h = harness({ join: { noteThread: async (id, options) => notes.push(options) } });
  await h.remote.start(SESSION);
  await h.thread("thread/start");
  await h.thread("thread/resume");
  await h.thread("thread/fork");
  assert.deepEqual(notes, [{ resumed: false }, { resumed: true }, { resumed: false }]);
});

test("Remote Control is switched on only once a conversation carries this session's settings", async () => {
  const h = harness();
  const started = await h.remote.start(SESSION);
  assert.equal(started.ok, true);
  assert.deepEqual(h.calls, [], "nothing is switched on while no conversation exists");
  assert.deepEqual(started.screenArgs("go"), [...SESSION.cmdArgs, "--remote", "unix:///tmp/pass.sock", "-C", SESSION.runDir, "go"]);
  await h.thread("thread/start", true);
  assert.deepEqual(h.calls, [], "the screen's throwaway title conversation counts for nothing");
  await h.thread();
  assert.deepEqual(h.calls, [`note ${ID}`, "attached", "name A card · repo", "enable"]);
  assert.deepEqual(h.notices, ["Remote Control is on. To link your phone: open ChatGPT on it, choose Codex, add a computer and enter ABCD-EFGH."]);
  assert.equal(h.remote.owns(ID), true);
});

test("a Remote Control that can't be switched on is said inside Codex", async () => {
  const h = harness({ enable: { ok: false, reason: "remote-control-disabled" } });
  await h.remote.start(SESSION);
  await h.thread();
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /couldn't turn on Remote Control/);
  assert.doesNotMatch(h.notices[0], /\x1b/);
});

test("after a server restart it is switched on again, and a failure to do so is said", async () => {
  const answers = [{ ok: true }, { ok: false, reason: "no-connection" }];
  const h = harness({ enable: () => answers.shift() });
  await h.remote.start(SESSION);
  await h.thread();
  h.hooks().onRejoined(ID);
  await settle();
  assert.equal(h.calls.filter((c) => c === "enable").length, 2);
  assert.match(h.notices.at(-1), /couldn't be turned back on/);
});

test("a name the server refused is set after the conversation's first turn", async () => {
  let ok = false;
  const h = harness({ nameOk: () => ok });
  await h.remote.start(SESSION);
  await h.thread();
  ok = true;
  await h.remote.conversationSeen(ID);
  await h.remote.conversationSeen(ID);
  assert.equal(h.calls.filter((c) => c.startsWith("name ")).length, 2, "asked again once, then left alone");
});

test("a resume brings the put-away conversation back before the screen starts, and doesn't rename it", async () => {
  const h = harness();
  await h.remote.start({ ...SESSION, cmdArgs: ["resume", ID] });
  assert.deepEqual(h.calls, [`unarchive ${ID}`]);
  await h.thread("thread/resume");
  assert.ok(!h.calls.some((c) => c.startsWith("name ")));
});

test("closing leaves the server once, even when asked while it is still starting", async () => {
  let release;
  const held = new Promise((r) => (release = r));
  const h = harness();
  const slow = createCodexRemote({
    sessionId: "s2",
    env: codexHome(),
    dir: root,
    shared: { join: async () => (await held, { ok: true, upstream: async () => null, leave: async () => h.calls.push("leave") }) },
    startPassThrough: async () => ({ socket: "x", threadIds: () => [], notify: () => true, close: () => h.calls.push("through closed") }),
  });
  const starting = slow.start(SESSION);
  const closing = slow.close();
  release();
  assert.equal((await starting).ok, false);
  await closing;
  await slow.close();
  assert.deepEqual(h.calls, ["leave"]);
});

test("a server that can't be joined is reported, and nothing is left running", async () => {
  const remote = createCodexRemote({ sessionId: "s3", env: {}, dir: root, shared: { join: async () => ({ ok: false, reason: "not-chatgpt" }) } });
  assert.deepEqual(await remote.start(SESSION), { ok: false, reason: "not-chatgpt" });
});
