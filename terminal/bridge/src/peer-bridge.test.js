import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import http from "node:http";
import {
  buildHookSettings,
  CODEX_HOOK_COMMAND,
  CODEX_HOOK_ENV,
  codexHookArgs,
  CODEX_SEND_TOOL_MATCHER,
  CODEX_PRE_TOOL_MATCHER,
  codexHookHash,
  codexHookCurlConfig,
  codexHookConfig,
  codexHookUrl,
  createPeerBridge,
  hookSettingsArgs,
  hookSettingsText,
  startHookServer,
} from "./peer-bridge.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = 1_700_000_000_000;
const FROM = { sid: "s1aaaaaa-1111", agent: "codex", folder: "app" };

function make(over = {}) {
  const writes = [];
  let t = NOW;
  const bridge = createPeerBridge({
    agent: "claude",
    explicitCmd: false,
    envValue: "me.proof",
    replyCommand: "/x/vibecodes-msg",
    writePty: (d) => writes.push(d),
    now: () => t,
    delay: (ms) => new Promise((r) => setTimeout(r, ms > 200 ? 30 : 1)),
    ...over,
  });
  return { bridge, writes, tick: (ms) => (t += ms) };
}
const msg = (over = {}) => ({ id: over.id ?? "d1", from: over.from ?? FROM, text: over.text ?? "hi" });
const hook = (b, name, extra = {}) => b.handleHook({ hook_event_name: name, ...extra });

test("idle, no draft: pastes in brackets, then Enter, and reports delivered once the prompt is submitted", async () => {
  const { bridge, writes } = make();
  hook(bridge, "Stop");
  const p = bridge.deliver(msg());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 2);
  assert.ok(writes[0].startsWith('\x1b[200~[Message from session s1aaaaaa (Codex, working in "app").'));
  assert.ok(writes[0].includes('Reply with: /x/vibecodes-msg send s1aaaaaa "your reply"]'));
  assert.ok(writes[0].endsWith("\nhi\x1b[201~"));
  assert.equal(writes[1], "\r");
  hook(bridge, "UserPromptSubmit");
  assert.equal(await p, "delivered");
});

test("idle, but Enter never leads to a submit: unconfirmed, not delivered", async () => {
  const { bridge } = make();
  hook(bridge, "Stop");
  assert.equal(await bridge.deliver(msg()), "unconfirmed");
});

test("two messages back to back: the second waits, and no Enter is pressed mid-turn", async () => {
  const { bridge, writes } = make();
  hook(bridge, "Stop");
  const p1 = bridge.deliver(msg({ id: "d1", text: "one" }));
  const p2 = bridge.deliver(msg({ id: "d2", text: "two" }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.filter((w) => w === "\r").length, 1);
  assert.equal(writes.filter((w) => w.startsWith("\x1b[200~")).length, 1);
  hook(bridge, "UserPromptSubmit");
  assert.deepEqual(await Promise.all([p1, p2]), ["delivered", "waiting"]);
  assert.equal(hook(bridge, "Stop").reason.includes("two"), true);
});

test("a turn starts during the paste: Enter is not pressed", async () => {
  const { bridge, writes } = make({ delay: (ms) => new Promise((r) => setTimeout(r, ms > 200 ? 30 : 20)) });
  hook(bridge, "Stop");
  const p = bridge.deliver(msg());
  await new Promise((r) => setTimeout(r, 5));
  hook(bridge, "UserPromptSubmit");
  assert.equal(await p, "unconfirmed");
  assert.equal(writes.includes("\r"), false);
});

test("a late idle_prompt notice during a permission prompt does not allow typing", async () => {
  const { bridge, writes } = make();
  hook(bridge, "PermissionRequest");
  hook(bridge, "Notification", { notification_type: "idle_prompt" });
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
});

test("the session record notes what happened to each message, never its text", async () => {
  const logs = [];
  const { bridge } = make({ log: (level, m, extra) => logs.push({ level, msg: m, extra }) });
  hook(bridge, "UserPromptSubmit");
  await bridge.deliver(msg({ text: "secret plan" }));
  const held = logs.find((l) => l.msg === "peer message held until the session is free");
  assert.ok(held);
  assert.deepEqual(held.extra, { id: "d1", phase: "busy", held: 1 });
  assert.ok(!JSON.stringify(logs).includes("secret plan"));
});

test("busy: nothing is typed, the sender hears waiting, and the Stop hook hands the message over", async () => {
  const { bridge, writes } = make();
  hook(bridge, "UserPromptSubmit");
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.deepEqual(writes, []);
  const out = hook(bridge, "Stop");
  assert.equal(out.decision, "block");
  assert.match(out.reason, /Not from the person you work for/);
  assert.match(out.reason, /\nhi$/);
  assert.deepEqual(hook(bridge, "Stop", { stop_hook_active: true }), {});
});

test("onReached (card 8d85be83): typed in reports 1; held then handed over reports the held count; nothing else reports", async () => {
  const reached = [];
  const { bridge } = make({ onReached: (n) => reached.push(n) });
  // Held (busy): not reported yet.
  hook(bridge, "UserPromptSubmit");
  assert.equal(await bridge.deliver(msg({ id: "a" })), "waiting");
  assert.equal(await bridge.deliver(msg({ id: "b" })), "waiting");
  assert.deepEqual(reached, []);
  // Handed over at the end of the turn: both at once.
  assert.equal(hook(bridge, "Stop").decision, "block");
  assert.deepEqual(reached, [2]);
  hook(bridge, "Stop", { stop_hook_active: true });
  // Typed in at an idle prompt: one, even when the submit is unconfirmed.
  assert.equal(await bridge.deliver(msg({ id: "c" })), "unconfirmed");
  assert.deepEqual(reached, [2, 1]);
});

test("onReached: a permission prompt, unsent text, a refused or invalid message never report", async () => {
  const reached = [];
  const { bridge } = make({ onReached: (n) => reached.push(n) });
  hook(bridge, "Stop");
  hook(bridge, "PermissionRequest");
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(await bridge.deliver(msg({ text: "" })), "cannot-receive");
  const other = make({ agent: "other", onReached: (n) => reached.push(n) });
  assert.equal(await other.bridge.deliver(msg()), "cannot-receive");
  assert.deepEqual(reached, []);
});

test("a permission prompt is open: nothing is typed", async () => {
  const { bridge, writes } = make();
  hook(bridge, "Stop");
  hook(bridge, "PermissionRequest");
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.deepEqual(writes, []);
});

test("the person has unsent text: held", async () => {
  const { bridge, writes } = make();
  hook(bridge, "Stop");
  bridge.handleInput("half a sentence");
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.deepEqual(writes, []);
});

test("terminal control characters in the message never reach the terminal", async () => {
  const { bridge, writes } = make();
  hook(bridge, "Stop");
  const p = bridge.deliver(msg({ text: "a\x1b[201~\x03b" }));
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(writes[0].endsWith("\na[201~b\x1b[201~"));
  hook(bridge, "UserPromptSubmit");
  await p;
});

test("a custom command, another agent, or an empty message: cannot-receive", async () => {
  for (const over of [{ agent: "gemini" }, { explicitCmd: true }, { agent: "codex", explicitCmd: true }]) {
    const { bridge, writes } = make(over);
    assert.equal(bridge.canReceive, false);
    assert.equal(await bridge.deliver(msg()), "cannot-receive");
    assert.deepEqual(writes, []);
  }
  const { bridge } = make();
  assert.equal(await bridge.deliver(msg({ text: " \x1b " })), "cannot-receive");
});

test("Codex busy: held, then handed over at the end of its turn", async () => {
  const { bridge, writes } = make({ agent: "codex" });
  hook(bridge, "SessionStart");
  hook(bridge, "UserPromptSubmit");
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.deepEqual(writes, []);
  const out = hook(bridge, "Stop", { stop_hook_active: false });
  assert.equal(out.decision, "block");
  assert.match(out.reason, /\nhi$/);
});

test("Codex launched with no prompt is free once it has started; with a prompt it is not", async () => {
  const free = make({ agent: "codex", startsIdle: true });
  hook(free.bridge, "SessionStart", { source: "startup" });
  const p = free.bridge.deliver(msg());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(free.writes.at(-1), "\r");
  hook(free.bridge, "UserPromptSubmit");
  assert.equal(await p, "delivered");

  const busy = make({ agent: "codex", startsIdle: false });
  hook(busy.bridge, "SessionStart", { source: "startup" });
  assert.equal(await busy.bridge.deliver(msg()), "waiting");
  assert.deepEqual(busy.writes, []);
});

test("a late SessionStart never overrides a running turn or an open question", async () => {
  for (const ev of ["UserPromptSubmit", "PermissionRequest"]) {
    const { bridge, writes } = make({ agent: "codex", startsIdle: true });
    hook(bridge, ev);
    hook(bridge, "SessionStart");
    await bridge.deliver(msg());
    assert.deepEqual(writes, []);
  }
});

test("Codex hook fingerprints match the ones Codex itself computes", () => {
  // Taken from `codex app-server` hooks/list (Codex 0.163.0) for a test command.
  const cmd = 'cat >> "$VCH/hook.log"; echo >> "$VCH/hook.log"';
  assert.equal(codexHookHash("stop", null, cmd), "sha256:5cbf8b83e8ab71110661a6cd8b50804268b20ad185f3648e6cd4bfd09bac8ef5");
  assert.equal(codexHookHash("user_prompt_submit", null, cmd), "sha256:0104f1630d47d459ec971dc1b913573c571aec0930d25538262f194755104fb7");
});

test("Codex launch flags: one hook per event, all pre-approved, no address baked in", () => {
  const args = codexHookArgs();
  const values = args.filter((_, i) => i % 2 === 1);
  assert.ok(args.filter((_, i) => i % 2 === 0).every((a) => a === "-c"));
  const events = values.filter((v) => !v.startsWith("hooks.state=")).map((v) => v.split("=")[0]);
  assert.deepEqual(events, ["hooks.UserPromptSubmit", "hooks.Stop", "hooks.PostToolUse", "hooks.PermissionRequest", "hooks.SessionStart", "hooks.PreToolUse"]);
  const state = values.find((v) => v.startsWith("hooks.state="));
  for (const label of ["user_prompt_submit", "stop", "post_tool_use", "permission_request", "session_start"]) {
    assert.ok(state.includes(`"/<session-flags>/config.toml:${label}:0:0"={trusted_hash="${codexHookHash(label, null, CODEX_HOOK_COMMAND)}"}`));
  }
  // Card 5f769707: the PreToolUse hook is only for claim_next_step / offer_next_card, and is pre-approved with its matcher.
  assert.ok(state.includes(`"/<session-flags>/config.toml:pre_tool_use:0:0"={trusted_hash="${codexHookHash("pre_tool_use", CODEX_PRE_TOOL_MATCHER, CODEX_HOOK_COMMAND)}"}`));
  assert.match(values.find((v) => v.startsWith("hooks.PreToolUse=")), /matcher=/);
  assert.ok(!args.join(" ").includes("127.0.0.1"));
  assert.ok(CODEX_HOOK_COMMAND.includes(`curl -K "$${CODEX_HOOK_ENV}"`), "the secret address is read from a config file named by the env variable");
  // Nothing readable on the launch line: the word curl and the content type are \u-escaped.
  assert.ok(!args.join(" ").includes("curl"));
  assert.ok(!args.join(" ").includes("content-type"));
  assert.match(values.find((v) => v.startsWith("hooks.Stop=")), /command="\\u0063\\u0075\\u0072\\u006c/);
  assert.equal(codexHookCurlConfig(4321, "abc"), 'url = "http://127.0.0.1:4321/abc/hook"\n');
  assert.equal(codexHookUrl(4321, "abc"), "http://127.0.0.1:4321/abc/hook");
});

test("an offer_next_card call gets from_session filled in; other tools are untouched", () => {
  const { bridge } = make();
  const r = hook(bridge, "PreToolUse", { tool_name: "mcp__vibecodes__offer_next_card", tool_input: { finished_task_id: "t" } });
  assert.deepEqual(r.hookSpecificOutput.updatedInput, { finished_task_id: "t", from_session: "me.proof" });
  assert.deepEqual(hook(bridge, "PreToolUse", { tool_name: "Bash", tool_input: {} }), {});
  assert.deepEqual(hook(bridge, "PreToolUse", { tool_name: "mcp__vibecodes__send_session_message", tool_input: {} }), {});
});

test("the tools that can finish a card get from_session filled in too, without pre-approving them (card e6a612b8)", () => {
  const { bridge } = make();
  for (const tool of ["complete_step", "approve_step", "skip_step", "claim_next_step"]) {
    const r = hook(bridge, "PreToolUse", { tool_name: `mcp__vibecodes__${tool}`, tool_input: { step_id: "s" } });
    assert.deepEqual(r.hookSpecificOutput.updatedInput, { step_id: "s", from_session: "me.proof" }, tool);
    assert.equal(r.hookSpecificOutput.permissionDecision, undefined, tool);
  }
  const offer = hook(bridge, "PreToolUse", { tool_name: "mcp__vibecodes__offer_next_card", tool_input: {} });
  assert.equal(offer.hookSpecificOutput.permissionDecision, "allow");
  assert.deepEqual(hook(bridge, "PreToolUse", { tool_name: "mcp__vibecodes__fail_step", tool_input: {} }), {});
});

test("Codex tabs: claim_next_step and offer_next_card get from_session filled in and are pre-approved; nothing else does (card 5f769707)", () => {
  const { bridge } = make({ agent: "codex" });
  for (const tool of ["claim_next_step", "offer_next_card"]) {
    const r = hook(bridge, "PreToolUse", { tool_name: `mcp__vibecodes__${tool}`, tool_input: { task_id: "t" } });
    assert.equal(r.hookSpecificOutput.permissionDecision, "allow", tool);
    assert.deepEqual(r.hookSpecificOutput.updatedInput, { task_id: "t", from_session: "me.proof" }, tool);
  }
  for (const tool of ["complete_step", "approve_step", "skip_step", "fail_step"]) {
    assert.deepEqual(hook(bridge, "PreToolUse", { tool_name: `mcp__vibecodes__${tool}`, tool_input: {} }), {}, tool);
  }
  assert.deepEqual(hook(make({ agent: "codex", envValue: null }).bridge, "PreToolUse", { tool_name: "mcp__vibecodes__claim_next_step", tool_input: {} }), {});
});

test("hook settings use the secret path and cover every event", () => {
  const s = buildHookSettings(4321, "sec");
  assert.deepEqual(Object.keys(s.hooks).sort(), ["Notification", "PermissionRequest", "PostToolUse", "PreToolUse", "Stop", "UserPromptSubmit"]);
  assert.equal(s.hooks.Stop[0].hooks[0].url, "http://127.0.0.1:4321/sec/Stop");
  // The secret never rides on the command line: only a file path does.
  const args = hookSettingsArgs("/tmp/x/peer-hooks.json");
  assert.deepEqual(args, ["--settings", "/tmp/x/peer-hooks.json"]);
  assert.ok(!args.join(" ").includes("sec"));
  const text = hookSettingsText(4321, "sec");
  assert.equal(JSON.parse(text).hooks.Stop[0].hooks[0].url, "http://127.0.0.1:4321/sec/Stop");
});

test("the hook server answers only its own secret path", async () => {
  const srv = await startHookServer({ secret: "sec", onEvent: (j) => ({ echoed: j.hook_event_name }) });
  const post = (path, body) =>
    new Promise((resolve) => {
      const req = http.request({ host: "127.0.0.1", port: srv.port, path, method: "POST" }, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => resolve({ status: res.statusCode, body: d }));
      });
      req.end(body);
    });
  const good = await post("/sec/Stop", JSON.stringify({ hook_event_name: "Stop" }));
  assert.equal(good.status, 200);
  assert.deepEqual(JSON.parse(good.body), { echoed: "Stop" });
  assert.equal((await post("/other/Stop", "{}")).status, 404);
  srv.close();
});

// Card f71a07ec: Claude posts the whole tool result to the hook, so opening a picture (about 365-665 KB
// live), a PDF (12 MB live) or editing a long file (424 KB live) went over the old 256 KB limit and Claude
// printed "HTTP 413 from the hook's server". These bodies have the fields and the order recorded from
// Claude Code 2.1.358; only the ids, paths and picture data are filler.
const claudeToolEvent = (tool_name, tool_input, tool_response) => ({
  session_id: "8d8d2ab2-7e2a-46ab-b4e1-9bee3c5cba82",
  transcript_path: "/tmp/t.jsonl",
  cwd: "/tmp/work",
  prompt_id: "53a14aa3-e354-477e-b197-4a8645e2f872",
  permission_mode: "acceptEdits",
  effort: { level: "medium" },
  model: "claude-haiku-5-5",
  context_window: { context_window_size: 1000000 },
  hook_event_name: "PostToolUse",
  tool_name,
  tool_input,
  tool_response,
  tool_use_id: "toolu_01PT9jGLbzJxnCNrbZEkwc4P",
  duration_ms: 4,
});
const pictureRead = (base64Length) =>
  claudeToolEvent("Read", { file_path: "/tmp/work/big1.png" }, {
    type: "image",
    file: {
      base64: "A".repeat(base64Length),
      type: "image/jpeg",
      originalSize: 900838,
      dimensions: { originalWidth: 600, originalHeight: 500, displayWidth: 600, displayHeight: 500 },
    },
  });
const pdfRead = (base64Length) =>
  claudeToolEvent("Read", { file_path: "/tmp/work/big.pdf" }, {
    type: "pdf",
    file: { filePath: "/tmp/work/big.pdf", base64: "A".repeat(base64Length), originalSize: 9000624 },
  });
const longFileEdit = (fileLength) =>
  claudeToolEvent("Edit", { file_path: "/tmp/work/code.txt", old_string: "a", new_string: "b", replace_all: false }, {
    filePath: "/tmp/work/code.txt", oldString: "a", newString: "b", originalFile: "x".repeat(fileLength), structuredPatch: [], userModified: false, replaceAll: false,
  });

// The real listener in front of the real bridge, posted to at the addresses in the real settings file.
async function listening(over = {}) {
  const logs = [];
  const { bridge, writes } = make(over);
  const srv = await startHookServer({ secret: "sec", onEvent: (j) => bridge.handleHook(j), log: (level, m, extra) => logs.push({ level, msg: m, extra }) });
  const settings = buildHookSettings(srv.port, "sec");
  const post = async (event, body, url = settings.hooks[event][0].hooks[0].url) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: res.ok ? await res.json() : null };
  };
  return { bridge, writes, logs, srv, post };
}

for (const [what, body] of [
  ["a picture", pictureRead(364_068)],
  ["a larger picture", pictureRead(664_292)],
  ["a picture result as big as the largest seen live (1.7 MB)", pictureRead(1_695_000)],
  ["a 9 MB PDF", pdfRead(12_000_832)],
  ["an edit of a long file", longFileEdit(414_013)],
]) {
  test(`opening ${what} is accepted by the hook listener and still counts as busy (card f71a07ec)`, async () => {
    const { bridge, srv, post } = await listening();
    try {
      await post("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "look at this" });
      // The person was asked for leave to open the file; the tool result says it was answered.
      await post("PermissionRequest", { hook_event_name: "PermissionRequest", tool_name: "Read" });
      assert.equal(bridge.state.phase, "asking");
      assert.deepEqual(await post("PostToolUse", body), { status: 200, json: {} });
      assert.equal(bridge.state.phase, "busy");
    } finally {
      srv.close();
    }
  });
}

test("messages still arrive while large pictures and PDFs are being opened, and after (card f71a07ec)", async () => {
  const { bridge, writes, srv, post } = await listening();
  try {
    await post("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "look at these" });
    const reads = [pictureRead(364_068), pdfRead(12_000_832), pictureRead(664_292)].map((b) => post("PostToolUse", b));
    assert.equal(await bridge.deliver(msg({ id: "during", text: "sent during" })), "waiting");
    for (const r of await Promise.all(reads)) assert.equal(r.status, 200);
    assert.deepEqual(writes, []);
    const stop = await post("Stop", { hook_event_name: "Stop", stop_hook_active: false });
    assert.equal(stop.json.decision, "block");
    assert.match(stop.json.reason, /sent during/);
    await post("Stop", { hook_event_name: "Stop", stop_hook_active: true });
    const after = bridge.deliver(msg({ id: "after", text: "sent after" }));
    await waitFor(() => writes.length >= 2);
    assert.ok(writes[0].includes("sent after"));
    await post("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "sent after" });
    assert.equal(await after, "delivered");
  } finally {
    srv.close();
  }
});

test("a body too big to keep is noted by name only for a tool result; any other event is left out and logged (card f71a07ec)", async () => {
  const seen = [];
  const logs = [];
  const srv = await startHookServer({ secret: "sec", onEvent: (j) => { seen.push(j); return {}; }, log: (level, m, extra) => logs.push({ level, msg: m, extra }) });
  const post = (path, body) => fetch(`http://127.0.0.1:${srv.port}/sec/${path}`, { method: "POST", body: JSON.stringify(body) });
  try {
    assert.equal((await post("PostToolUse", pdfRead(12_000_832))).status, 200);
    assert.deepEqual(seen, [{ hook_event_name: "PostToolUse" }]);
    assert.deepEqual(logs, []);
    // Without its words a prompt can't be told from the person's own, so it must not be passed on half-empty.
    assert.equal((await post("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "p".repeat(12_000_000) })).status, 200);
    assert.equal(seen.length, 1);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].extra.event, "UserPromptSubmit");
  } finally {
    srv.close();
  }
});

test("Codex and Antigravity's own hook command gets a large tool result through whole (card f71a07ec)", { skip: process.platform === "win32" }, async () => {
  const seen = [];
  const srv = await startHookServer({ secret: "sec", onEvent: (j) => { seen.push(j); return {}; } });
  const dir = mkdtempSync(join(tmpdir(), "vc-hook-test-"));
  try {
    const cfg = join(dir, "peer-hook.curlrc");
    writeFileSync(cfg, codexHookCurlConfig(srv.port, "sec"), { mode: 0o600 });
    const run = (body) => new Promise((resolve, reject) => {
      const child = spawn("sh", ["-c", CODEX_HOOK_COMMAND], { env: { ...process.env, [CODEX_HOOK_ENV]: cfg }, stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("error", reject);
      child.on("close", () => resolve(out));
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(body));
    });
    for (const n of [664_292, 1_695_000]) {
      const body = pictureRead(n);
      assert.equal(await run(body), "{}");
      assert.deepEqual(seen.at(-1), body);
    }
  } finally {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Antigravity (card 1117)
import { antigravityHooksJson, AGY_TYPE_AFTER_STOP_MS } from "./peer-bridge.js";

const agy = (b, hookEventName, extra = {}) => b.handleHook({ hookEventName, ...extra });
const agyStop = (b) => agy(b, "Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits until a condition holds (up to 2 s) instead of a fixed pause: Windows timers are coarse, so a fixed
// 10-20 ms wait is not enough there. Tests that expect NOTHING to happen still use a fixed wait.
const waitFor = async (cond, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(5);
};
const makeAgy = (over = {}) => make({ agent: "antigravity", startNote: "THE NOTE", ...over });
// The test delay turns the 300 ms wait into 30 ms.
const AFTER_STOP = AGY_TYPE_AFTER_STOP_MS > 200 ? 30 : 1;

test("antigravity: a message waits through a reply, then goes in as ONE normal message after Stop answers {}", async () => {
  const { bridge, writes } = makeAgy();
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  const first = await bridge.deliver(msg({ id: "m1", text: "one" }));
  const second = await bridge.deliver(msg({ id: "m2", text: "two" }));
  assert.equal(first, "waiting");
  assert.equal(second, "waiting");
  assert.equal(writes.length, 0);
  assert.deepEqual(agyStop(bridge), {}); // never "continue"
  assert.equal(writes.length, 0); // nothing typed inside the hook
  await waitFor(() => writes.length >= 2);
  assert.equal(writes.length, 2);
  assert.ok(writes[0].startsWith("\x1b[200~[Message from session"));
  assert.ok(writes[0].indexOf("\none") < writes[0].indexOf("\ntwo"));
  assert.ok(writes[0].endsWith("\x1b[201~"));
  assert.equal(writes[1], "\r");
  agy(bridge, "PreInvocation", { invocationNum: 0 }); // the typed message started a turn
  await waitFor(() => bridge.state.phase === "busy");
  assert.equal(bridge.state.phase, "busy");
});

test("antigravity: a question open (no Stop) keeps messages held; an idle session takes one at once", async () => {
  const { bridge, writes } = makeAgy();
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  agy(bridge, "PostToolUse", { toolName: "run_command" });
  assert.equal(await bridge.deliver(msg()), "waiting");
  assert.equal(writes.length, 0);
  agyStop(bridge);
  await waitFor(() => writes.length >= 2);
  assert.equal(writes.length, 2);
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  // Let the first message finish being typed in (its submit wait ends on a later tick) before the next Stop.
  await new Promise((r) => setImmediate(r));
  agyStop(bridge);
  const p = bridge.deliver(msg({ id: "m3" }));
  await waitFor(() => writes.length >= 4);
  assert.equal(writes.length, 4);
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  assert.equal(await p, "delivered");
});

test("antigravity: a reopened session (no hook yet) holds messages; typed-ahead text blocks typing", async () => {
  const { bridge, writes } = makeAgy();
  assert.equal(await bridge.deliver(msg()), "waiting");
  agy(bridge, "SessionStart");
  assert.equal(bridge.state.phase, "unknown");
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  bridge.handleInput("abc"); // the person types ahead while the reply runs
  agyStop(bridge);
  await wait(AFTER_STOP + 40);
  assert.equal(writes.length, 0);
  assert.equal(bridge.state.inbox.length, 1);
});

test("antigravity: Stop with fullyIdle false is busy, so nothing is typed", async () => {
  const { bridge, writes } = makeAgy();
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  await bridge.deliver(msg());
  agy(bridge, "Stop", { fullyIdle: false });
  await wait(AFTER_STOP + 40);
  assert.equal(writes.length, 0);
});

test("antigravity: no Enter if the person starts typing inside the paste window", async () => {
  const { bridge, writes } = makeAgy({ delay: (ms) => new Promise((r) => setTimeout(r, ms === 150 ? 60 : 1)) });
  agy(bridge, "PreInvocation", { invocationNum: 0 });
  await bridge.deliver(msg());
  agyStop(bridge);
  await waitFor(() => writes.length >= 1);
  assert.equal(writes.length, 1);
  bridge.handleInput("x");
  await wait(100);
  assert.equal(writes.length, 1);
  assert.equal(bridge.state.draft, true);
});

test("antigravity: the launch note is given once, on the first SessionStart or PreInvocation", () => {
  const a = makeAgy().bridge;
  assert.deepEqual(agy(a, "SessionStart"), { injectSteps: [{ systemMessage: { systemMessage: "THE NOTE" } }] });
  assert.deepEqual(agy(a, "PreInvocation", { invocationNum: 0 }), {});
  assert.deepEqual(agy(a, "SessionStart"), {});
  // A resumed conversation sends no SessionStart: the first PreInvocation carries it.
  const b = makeAgy().bridge;
  assert.deepEqual(agy(b, "PostToolUse"), {});
  assert.deepEqual(agy(b, "PreInvocation", { invocationNum: 0 }), { injectSteps: [{ systemMessage: { systemMessage: "THE NOTE" } }] });
  assert.deepEqual(agy(b, "PreInvocation", { invocationNum: 1 }), {});
  assert.deepEqual(agy(makeAgy({ startNote: null }).bridge, "SessionStart"), {});
});

// Card e90cd22f: the reminder that a tab has no name yet rides on a submitted prompt.
const reminding = (over = {}) => {
  let asked = 0;
  const m = make({ nameReminder: () => { asked += 1; return "NAME IT"; }, ...over });
  return { ...m, asked: () => asked };
};

for (const agent of ["claude", "codex"]) {
  test(`${agent}: the name reminder goes in with the prompt, and only with a prompt`, () => {
    const { bridge, asked } = reminding({ agent });
    assert.deepEqual(hook(bridge, "PostToolUse"), {});
    assert.deepEqual(hook(bridge, "Stop"), {});
    assert.equal(asked(), 0);
    assert.deepEqual(hook(bridge, "UserPromptSubmit", { prompt: "fix the cart" }), {
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "NAME IT" },
    });
    // A helper agent is never asked to name the tab.
    assert.deepEqual(hook(bridge, "UserPromptSubmit", { prompt: "look", agent_id: "a1" }), {});
    assert.equal(asked(), 1);
  });
}

test("no reminder due, or one that fails: the hook answers exactly as before", () => {
  assert.deepEqual(hook(make({ nameReminder: () => null }).bridge, "UserPromptSubmit"), {});
  assert.deepEqual(hook(make({ nameReminder: () => { throw new Error("x"); } }).bridge, "UserPromptSubmit"), {});
});

test("the reminder doesn't disturb a message being typed in, or one that is waiting", async () => {
  const { bridge } = reminding();
  hook(bridge, "Stop");
  const p = bridge.deliver(msg());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hook(bridge, "UserPromptSubmit").hookSpecificOutput.additionalContext, "NAME IT");
  assert.equal(await p, "delivered");
  assert.equal(await bridge.deliver(msg({ id: "d2", text: "later" })), "waiting");
  const stop = hook(bridge, "Stop");
  assert.equal(stop.decision, "block");
  assert.match(stop.reason, /later/);
});

test("antigravity: the reminder goes in on the first call of a turn, after the launch note", () => {
  const { bridge, asked } = reminding({ agent: "antigravity", startNote: "THE NOTE" });
  const step = (text) => ({ systemMessage: { systemMessage: text } });
  const conv = { conversationId: "main" };
  assert.deepEqual(agy(bridge, "PreInvocation", { ...conv, invocationNum: 0 }), { injectSteps: [step("THE NOTE"), step("NAME IT")] });
  assert.deepEqual(agy(bridge, "PreInvocation", { ...conv, invocationNum: 1 }), {});
  assert.deepEqual(agyStop(bridge), {});
  assert.deepEqual(agy(bridge, "PreInvocation", { ...conv, invocationNum: 0 }), { injectSteps: [step("NAME IT")] });
  // A helper runs in its own conversation.
  assert.deepEqual(agy(bridge, "PreInvocation", { conversationId: "helper", invocationNum: 0 }), {});
  assert.equal(asked(), 2);
});

test("Claude may run the naming command without asking, and nothing else", () => {
  assert.deepEqual(buildHookSettings(4321, "sec", "/h/.vibecodes/bin/vibecodes-msg").permissions, {
    allow: ["Bash(/h/.vibecodes/bin/vibecodes-msg name:*)"],
  });
  assert.equal("permissions" in buildHookSettings(4321, "sec"), false);
  assert.equal("permissions" in buildHookSettings(4321, "sec", "'/h (x)/vibecodes-msg'"), false);
  assert.deepEqual(JSON.parse(hookSettingsText(4321, "sec", "/x/m")), buildHookSettings(4321, "sec", "/x/m"));
});

test("antigravity: can receive unless an explicit command; Claude and Codex still read hook_event_name", () => {
  assert.equal(makeAgy().bridge.canReceive, true);
  assert.equal(makeAgy({ explicitCmd: true }).bridge.canReceive, false);
  const { bridge } = make();
  hook(bridge, "UserPromptSubmit");
  assert.equal(bridge.state.phase, "busy");
});

test("antigravityHooksJson: the five events, no PreToolUse, no secret", () => {
  const j = JSON.parse(antigravityHooksJson());
  const group = j["vibecodes-messages"];
  assert.deepEqual(Object.keys(group).sort(), ["PostInvocation", "PostToolUse", "PreInvocation", "SessionStart", "Stop"]);
  assert.equal(group.PreToolUse, undefined);
  assert.equal(group.Stop[0].command, CODEX_HOOK_COMMAND);
  assert.equal(group.PostToolUse[0].matcher, "*");
  assert.equal(group.PostToolUse[0].hooks[0].command, CODEX_HOOK_COMMAND);
  assert.ok(!antigravityHooksJson().includes("127.0.0.1"));
});

// Card ea6519ad: the hand-off guard sits beside the message hooks, or alone when messaging is off.
test("antigravityHooksJson: the model guard is a PreToolUse hook on invoke_subagent only", () => {
  const guard = { matcher: "invoke_subagent", hooks: [{ type: "command", command: "guard-cmd", timeout: 10 }] };
  const both = JSON.parse(antigravityHooksJson({ guardCommand: "guard-cmd" }));
  assert.deepEqual(both["vibecodes-model"], { PreToolUse: [guard] });
  assert.equal(both["vibecodes-messages"].PreToolUse, undefined);
  assert.deepEqual(JSON.parse(antigravityHooksJson({ guardCommand: "guard-cmd", messages: false })), { "vibecodes-model": { PreToolUse: [guard] } });
});

// Card 1139: a Codex helper (spawned subagent) keeps running tools after the
// main turn ended. Its tool hooks must not flip the tab back to busy, or the
// tab stays "busy" until the next real turn and messages wait for ever.
test("card 1139: a helper's tool hooks (same session id) after the main Stop do not make an idle tab busy", async () => {
  const { bridge, writes } = make({ agent: "codex" });
  hook(bridge, "UserPromptSubmit");
  hook(bridge, "Stop");
  hook(bridge, "PreToolUse", { tool_name: "exec" });
  hook(bridge, "PostToolUse", { tool_name: "exec" });
  assert.equal(bridge.state.phase, "idle");
  assert.notEqual(await bridge.deliver(msg()), "waiting");
  assert.ok(writes.length > 0);
});

test("card 1139: tool hooks from the main session busy again only from a new prompt", async () => {
  const { bridge } = make({ agent: "codex" });
  hook(bridge, "Stop");
  hook(bridge, "UserPromptSubmit");
  hook(bridge, "PreToolUse", { tool_name: "exec" });
  assert.equal(bridge.state.phase, "busy");
  hook(bridge, "Stop");
  hook(bridge, "PostToolUse", { tool_name: "exec" });
  assert.equal(bridge.state.phase, "idle");
  hook(bridge, "UserPromptSubmit");
  assert.equal(bridge.state.phase, "busy");
});

test("codex: hooks as settings on one conversation name that session's own config file, pre-approved", () => {
  const file = "/Users/me/it's here/peer-hook.curlrc";
  const { hooks } = codexHookConfig(file);
  const command = hooks.Stop[0].hooks[0].command;
  assert.ok(command.startsWith("curl -K '"), command);
  assert.ok(!command.includes(`$${CODEX_HOOK_ENV}`), "the shared server has none of the session's environment");
  const quoted = command.slice("curl -K ".length, command.indexOf(" -s -m "));
  // Read back with a real shell. Windows has none, and no shared Codex server either.
  if (process.platform !== "win32") {
    assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${quoted}`], { encoding: "utf8" }), file);
  }
  for (const [event, label] of [
    ["UserPromptSubmit", "user_prompt_submit"],
    ["Stop", "stop"],
    ["PostToolUse", "post_tool_use"],
    ["PermissionRequest", "permission_request"],
    ["SessionStart", "session_start"],
    ["PreToolUse", "pre_tool_use"],
  ]) {
    const [entry] = hooks[event];
    assert.equal(entry.hooks[0].command, command);
    const matcher = event === "PreToolUse" ? CODEX_PRE_TOOL_MATCHER : null;
    assert.equal(entry.matcher ?? null, matcher);
    assert.equal(hooks.state[`/<session-flags>/config.toml:${label}:0:0`].trusted_hash, codexHookHash(label, matcher, command));
  }
  assert.equal(Object.keys(hooks.state).length, 6);
});

test("Codex conversations are reported with whether SessionStart resumed them (card 1187)", () => {
  const seen = [];
  const { bridge } = make({ agent: "codex", onConversation: (id, how) => seen.push([id, how]) });
  hook(bridge, "SessionStart", { session_id: "01999999-aaaa-7bbb-8ccc-000000000001", source: "resume" });
  hook(bridge, "UserPromptSubmit", { session_id: "01999999-aaaa-7bbb-8ccc-000000000001" });
  hook(bridge, "UserPromptSubmit", { session_id: "01999999-aaaa-7bbb-8ccc-000000000002", source: "resume" });
  assert.deepEqual(seen, [
    ["01999999-aaaa-7bbb-8ccc-000000000001", { source: "resume" }],
    ["01999999-aaaa-7bbb-8ccc-000000000002", { source: undefined }],
  ]);
});
