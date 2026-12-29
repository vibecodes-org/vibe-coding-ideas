// Run: node --test src/codex-passthrough.test.js
// A fake shared server and a fake screen on real sockets. Nothing touches Codex.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";

import { startCodexPassThrough, withSessionSettings, withTrustedFolders } from "./codex-passthrough.js";

const skip = process.platform === "win32";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pt-"));
const cleanups = [];
after(() => {
  for (const done of cleanups) done();
  fs.rmSync(root, { recursive: true, force: true });
});

const until = async (fn, ms = 4000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
};

let n = 0;
/** The shared server: records what reaches it, and can be killed and replaced. */
async function fakeServer() {
  const socket = path.join(root, `u${++n}.sock`);
  const got = [];
  let server;
  let wss;
  const start = async () => {
    fs.rmSync(socket, { force: true });
    server = http.createServer();
    wss = new WebSocketServer({ server });
    wss.on("connection", (ws) =>
      ws.on("message", (data) => {
        const msg = JSON.parse(data);
        got.push(msg);
        if (msg.id === undefined || msg.method === "hang") return;
        const results = {
          "thread/start": () => ({ thread: { id: msg.params.ephemeral ? "title" : "t1", ephemeral: Boolean(msg.params.ephemeral) } }),
          "thread/resume": () => ({ thread: { id: msg.params.threadId, ephemeral: false } }),
          "config/read": () => ({ config: { model: "m", projects: { "/kept": { trust_level: "untrusted" } } } }),
        };
        const answer = { id: msg.id, result: results[msg.method]?.() ?? {} };
        ws.send(JSON.stringify(answer));
      }),
    );
    await new Promise((r) => server.listen(socket, r));
  };
  const stop = () => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
  };
  await start();
  cleanups.push(stop);
  return { socket, got, stop, start };
}

async function screenOn(socket) {
  const ws = new WebSocket(`ws+unix://${socket}:/`);
  const got = [];
  let closed = null;
  ws.on("message", (d) => got.push(JSON.parse(d)));
  ws.on("close", (code) => (closed = code));
  ws.on("error", () => {});
  await new Promise((r) => ws.once("open", r));
  let id = 0;
  const send = (method, params) => {
    ws.send(JSON.stringify({ id: ++id, method, params }));
    return id;
  };
  const answer = async (wanted) => {
    await until(() => got.some((m) => m.id === wanted));
    return got.find((m) => m.id === wanted);
  };
  const ask = (method, params) => answer(send(method, params));
  return { ws, got, send, answer, ask, closed: () => closed };
}

const SETTINGS = { config: { hooks: "mine", model_reasoning_effort: "high" }, developerInstructions: "note", trustedFolders: ["/p", "/p/copy"], model: "saved-model" };

async function session(extra = {}) {
  const upstream = await fakeServer();
  const threads = [];
  const rejoined = [];
  const requests = [];
  const through = await startCodexPassThrough({
    dir: path.join(root, "d"),
    upstream: async () => upstream.socket,
    settings: (request) => {
      requests.push(request);
      return SETTINGS;
    },
    onThread: (t) => threads.push(t),
    onRejoined: (id) => rejoined.push(id),
    ...extra,
  });
  cleanups.push(() => through.close());
  const screen = await screenOn(through.socket);
  return { upstream, through, screen, threads, rejoined, requests };
}

const sent = (upstream, method) => upstream.got.filter((m) => m.method === method).map((m) => m.params);

test("settings are merged over the screen's own and instructions added after them", () => {
  assert.deepEqual(
    withSessionSettings({ cwd: "/p", model: "mine", config: { a: 1, hooks: "theirs" }, developerInstructions: "theirs" }, SETTINGS),
    { cwd: "/p", model: "mine", config: { a: 1, hooks: "mine", model_reasoning_effort: "high" }, developerInstructions: "theirs\n\nnote" },
  );
  assert.equal(withSessionSettings({ model: null }, SETTINGS).model, "saved-model");
  assert.deepEqual(withSessionSettings(undefined, {}), { config: {} });
});

test("trusted folders are added, never removed", () => {
  const result = { config: { projects: { "/kept": { trust_level: "untrusted" } } } };
  assert.deepEqual(withTrustedFolders(result, ["/p"]).config.projects, { "/kept": { trust_level: "untrusted" }, "/p": { trust_level: "trusted" } });
  assert.equal(withTrustedFolders(result, []), result);
});

test("starting, resuming and forking a conversation carry this session's settings", { skip }, async () => {
  const s = await session();
  assert.match(path.basename(s.through.socket), new RegExp(`^p${process.pid}-[0-9a-f]{8}\\.sock$`));
  await s.screen.ask("thread/start", { cwd: "/p" });
  await s.screen.ask("thread/resume", { threadId: "old", model: null });
  await s.screen.ask("thread/fork", { threadId: "old", model: "chosen" });
  await s.screen.ask("turn/start", { threadId: "t1" });
  const [start] = sent(s.upstream, "thread/start");
  assert.equal(start.config.hooks, "mine");
  assert.equal(start.developerInstructions, "note");
  assert.equal(sent(s.upstream, "thread/resume")[0].model, "saved-model");
  assert.equal(sent(s.upstream, "thread/fork")[0].model, "chosen");
  assert.deepEqual(sent(s.upstream, "turn/start"), [{ threadId: "t1" }], "nothing else is touched");
  assert.deepEqual(s.requests, [
    { method: "thread/start", threadId: null },
    { method: "thread/resume", threadId: "old" },
    { method: "thread/fork", threadId: "old" },
  ]);
  assert.deepEqual(s.through.threadIds(), ["t1", "old"]);
});

// An ordinary warning is folded away behind "1 warning - f2 to view" until the
// first turn starts, which hid the phone code (card 1187).
test("our own line is sent as one Codex shows in the conversation, never as a folded-away warning", { skip }, async () => {
  const s = await session();
  assert.equal(s.through.notify("too early"), false, "there is no conversation to show it in yet");
  await s.screen.ask("thread/start", { cwd: "/p" });
  assert.equal(s.through.notify("Remote Control is on."), true);
  await until(() => s.screen.got.some((m) => m.method));
  assert.deepEqual(
    s.screen.got.filter((m) => m.method),
    [{ method: "modelProvider/authRecoveryStarted", params: { threadId: "t1", turnId: "", provider: "vibecodes", message: "Remote Control is on." } }],
  );
});

test("the screen's throwaway title conversation gets no settings and its title doesn't replace the name", { skip }, async () => {
  const s = await session({ keepName: () => true });
  await s.screen.ask("thread/start", { cwd: "/p" });
  await s.screen.ask("thread/start", { cwd: "/p", ephemeral: true, threadSource: "thread_title" });
  assert.deepEqual(sent(s.upstream, "thread/start")[1], { cwd: "/p", ephemeral: true, threadSource: "thread_title" });
  assert.deepEqual(s.through.threadIds(), ["t1"]);
  assert.equal(s.through.currentThread(), "t1");
  assert.deepEqual(await s.screen.ask("thread/name/set", { threadId: "t1", name: "A title" }), { id: 3, result: {} });
  await s.screen.ask("thread/name/set", { threadId: "t1", name: "Typed with /rename" });
  assert.deepEqual(sent(s.upstream, "thread/name/set"), [{ threadId: "t1", name: "Typed with /rename" }]);
});

test("without a name of its own, the screen's title goes through", { skip }, async () => {
  const s = await session({ keepName: () => false });
  await s.screen.ask("thread/start", { ephemeral: true, threadSource: "thread_title" });
  await s.screen.ask("thread/name/set", { threadId: "t1", name: "A title" });
  assert.equal(sent(s.upstream, "thread/name/set").length, 1);
});

test("the trust question is answered with this session's folders, and nothing overtakes it", { skip }, async () => {
  const s = await session({
    settings: async () => {
      await new Promise((r) => setTimeout(r, 40));
      return SETTINGS;
    },
  });
  const first = s.screen.send("config/read", { cwd: "/p" });
  const second = s.screen.send("other", {});
  const answered = await s.screen.answer(first);
  await s.screen.answer(second);
  assert.deepEqual(answered.result.config.projects, {
    "/kept": { trust_level: "untrusted" },
    "/p": { trust_level: "trusted" },
    "/p/copy": { trust_level: "trusted" },
  });
  assert.equal(answered.result.config.model, "m");
  assert.deepEqual(s.screen.got.map((m) => m.id), [first, second]);
});

test("a conversation is never started without the session's settings", { skip }, async () => {
  const s = await session({
    settings: () => {
      throw new Error("no hook file");
    },
  });
  const answer = await s.screen.ask("thread/start", { cwd: "/p" });
  assert.match(answer.error.message, /couldn't prepare/);
  assert.equal(sent(s.upstream, "thread/start").length, 0);
});

test("when the server restarts, the screen is rejoined with its settings", { skip }, async () => {
  const s = await session();
  await s.screen.ask("initialize", { clientInfo: { name: "screen" } });
  s.screen.ws.send(JSON.stringify({ method: "initialized" }));
  await s.screen.ask("thread/start", { cwd: "/p" });
  const stuck = s.screen.send("hang", {});
  await until(() => s.upstream.got.some((m) => m.method === "hang"));
  s.upstream.got.length = 0;
  s.upstream.stop();
  await s.upstream.start();
  assert.match((await s.screen.answer(stuck)).error.message, /restarted/);
  await until(() => s.rejoined.length === 1);
  assert.deepEqual(s.rejoined, ["t1"]);
  assert.deepEqual(s.upstream.got.map((m) => m.method), ["initialize", "initialized", "thread/resume"]);
  const [resumed] = sent(s.upstream, "thread/resume");
  assert.equal(resumed.threadId, "t1");
  assert.equal(resumed.config.hooks, "mine");
  assert.equal(resumed.model, "saved-model");
  await s.screen.ask("turn/start", { threadId: "t1" });
  assert.equal(s.screen.got.filter((m) => String(m.id).startsWith("vibecodes-")).length, 0, "the screen never sees our own requests");
  assert.equal(s.screen.closed(), null);
});

test("with no server to join, the screen is closed rather than left waiting", { skip }, async () => {
  const through = await startCodexPassThrough({ dir: path.join(root, "d"), upstream: async () => null, settings: () => ({}) });
  cleanups.push(() => through.close());
  const screen = await screenOn(through.socket);
  await until(() => screen.closed() !== null);
  assert.equal(screen.closed(), 1011);
  through.close();
  assert.equal(fs.existsSync(through.socket), false);
});
