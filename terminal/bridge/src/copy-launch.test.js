// Run: cd terminal/bridge && node --test src/copy-launch.test.js
// What a session's bridge does about its copy (card 1187), against real
// throwaway git repositories.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { antigravityTrusts, createSessionCopies, findCodexConversationIn } from "./copy-launch.js";
import { createSessionLog } from "./helper-copies.js";
import { createCopyStore } from "./session-copy.js";

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
delete ENV.CLAUDE_CONFIG_DIR;
const skip = process.platform === "win32";
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function world(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vc-launch-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  sh(project, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(project, "a.txt"), "a\n");
  sh(project, "add", ".");
  sh(project, "commit", "-qm", "first");
  const copies = (agent, id, extra = {}) => createSessionCopies({ agent, id, env: ENV, homedir: home, ...extra });
  return { root, home, project, copies, store: createCopyStore({ homedir: home }) };
}

test("a conversation reopens in the copy it ran in, put back if it had gone", { skip }, async (t) => {
  const w = world(t);
  const first = w.copies("codex", "one");
  const made = await first.make(w.project);
  assert.equal(made.ok, true);
  first.seen("conv-1");
  await first.ended();

  const again = await w.copies("codex", "two").reopen({ conversationId: "conv-1", project: w.project });
  assert.equal(again.kind, "ready");
  assert.equal(again.runDir, made.copyRoot);
  assert.equal(again.restored, false);

  sh(w.project, "worktree", "remove", made.copyRoot);
  const rebuilt = await w.copies("codex", "three").reopen({ conversationId: "conv-1", project: w.project });
  assert.deepEqual([rebuilt.kind, rebuilt.runDir, rebuilt.restored], ["ready", made.copyRoot, true]);
});

test("a conversation named before the copy exists is still put on its record", { skip }, async (t) => {
  const w = world(t);
  const c = w.copies("antigravity", "early");
  c.seen("conv-early");
  await c.make(w.project);
  assert.deepEqual(w.store.read("early").conversationIds, ["conv-early"]);
});

test("a conversation with no copy says none, and one that can't be put back says gone", { skip }, async (t) => {
  const w = world(t);
  assert.deepEqual(await w.copies("codex", "x").reopen({ conversationId: "never", project: w.project }), { kind: "none" });

  const c = w.copies("codex", "stuck");
  const made = await c.make(w.project);
  c.seen("conv-stuck");
  sh(w.project, "worktree", "remove", made.copyRoot);
  sh(w.project, "switch", "-q", made.branch);
  assert.deepEqual(await w.copies("codex", "y").reopen({ conversationId: "conv-stuck", project: w.project }), { kind: "gone" });
});

test("the folder Claude makes is recorded once it appears", { skip }, async (t) => {
  const w = world(t);
  const c = w.copies("claude", "sid-1", { lookMs: 20 });
  c.watchClaudeCopy(w.project, "sid-1");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(w.store.read("sid-1"), null);
  sh(w.project, "worktree", "add", "-q", "-b", "worktree-sid-1", path.join(w.project, ".claude", "worktrees", "sid-1"));
  for (let i = 0; i < 100 && !c.copyId; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(c.copyId, "sid-1");
  assert.equal(w.store.read("sid-1").agent, "claude");
  await c.ended();
});

test("a Claude session that ends before the first look still records its copy", { skip }, async (t) => {
  const w = world(t);
  const c = w.copies("claude", "sid-2", { lookMs: 60_000 });
  c.watchClaudeCopy(w.project, "sid-2");
  sh(w.project, "worktree", "add", "-q", "-b", "worktree-sid-2", path.join(w.project, ".claude", "worktrees", "sid-2"));
  await c.ended();
  assert.ok(w.store.read("sid-2"));
});

test("every in-app Claude conversation is noted for the helper-copy tidy", { skip }, (t) => {
  const w = world(t);
  w.copies("claude", "sid-3").noteClaude({ sessionId: "sid-3", project: w.project });
  const note = createSessionLog(w.store).read("sid-3");
  assert.equal(note.project, w.project);
  assert.equal(note.configDir, path.join(w.home, ".claude"));
  assert.equal(note.holders[0].pid, process.pid);
});

const rollout = (codexHome, name, payload, at = new Date()) => {
  const two = (n) => String(n).padStart(2, "0");
  const dir = path.join(codexHome, "sessions", String(at.getFullYear()), two(at.getMonth() + 1), two(at.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-${name}.jsonl`), `${JSON.stringify({ type: "session_meta", payload })}\n{"type":"event"}\n`);
};

test("the Codex conversation of a copy is found only when exactly one ran in that folder", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vc-rollout-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // Longer than one read, as real first lines are.
  rollout(home, "a", { id: "conv-a", cwd: "/p/copy", source: "cli", base_instructions: "x".repeat(200_000) });
  rollout(home, "other", { id: "conv-b", cwd: "/p", source: "cli" });
  rollout(home, "helper", { id: "conv-h", cwd: "/p/copy", source: { subagent: {} } });
  assert.equal(findCodexConversationIn("/p/copy", home), "conv-a");
  rollout(home, "second", { id: "conv-c", cwd: "/p/copy", source: "cli" });
  assert.equal(findCodexConversationIn("/p/copy", home), null);
});

test("a Codex copy whose hooks never named its conversation gets it at the end", { skip }, async (t) => {
  const w = world(t);
  const c = w.copies("codex", "quiet");
  const made = await c.make(w.project);
  const codexHome = path.join(w.home, ".codex");
  rollout(codexHome, "q", { id: "conv-q", cwd: made.runDir, source: "cli" });
  await c.ended({ codexHome });
  assert.deepEqual(w.store.read("quiet").conversationIds, ["conv-q"]);
});

test("Antigravity is only told about a copy when it already trusts the main folder", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vc-trust-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(antigravityTrusts("/p/project", home), false);
  fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  const file = path.join(home, ".gemini", "antigravity-cli", "settings.json");
  fs.writeFileSync(file, JSON.stringify({ trustedWorkspaces: ["/p/project"] }));
  assert.equal(antigravityTrusts("/p/project", home), true);
  assert.equal(antigravityTrusts("/p/project/sub", home), false);
  fs.writeFileSync(file, "not json");
  assert.equal(antigravityTrusts("/p/project", home), false);
});
