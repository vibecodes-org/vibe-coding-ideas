// Run: cd terminal/bridge && node --test src/helper-copies.test.js
// Removing the copies Claude made for a session's helpers once the session has
// ended (card 1187), against real throwaway git repositories and records laid
// out as Claude writes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCopyStore, createGitRunner, processStartedAt } from "./session-copy.js";
import { tidyCopies } from "./copy-tidy.js";
import { claudeConfigDir, claudeSessionIdOf, createSessionLog, helperCopiesSince } from "./helper-copies.js";

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
const skip = process.platform === "win32";
const DEAD = { pid: 999999999, started: "long ago" };
const SESSION = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A clone of a "GitHub" repo, and an in-app Claude session that has ended. */
function world(t, { live = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vc helpers é-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const seed = path.join(root, "seed");
  fs.mkdirSync(seed);
  sh(seed, "init", "-q", "-b", "main");
  write(path.join(seed, "README.md"), "one\n");
  sh(seed, "add", ".");
  sh(seed, "commit", "-qm", "first");
  const origin = path.join(root, "origin.git");
  sh(root, "clone", "-q", "--bare", seed, origin);
  const project = path.join(root, "project");
  sh(root, "clone", "-q", origin, project);
  write(path.join(project, ".git", "info", "exclude"), ".claude/worktrees/\n");

  const config = path.join(root, "claude");
  fs.mkdirSync(path.join(config, "sessions"), { recursive: true });
  const store = createCopyStore({ homedir: path.join(root, "home") });
  const git = createGitRunner({ env: ENV });
  const sessions = createSessionLog(store);
  const holder = live ? { pid: process.pid, started: processStartedAt(process.pid) } : DEAD;
  const startSession = (id = SESSION, who = holder) => sessions.note({ sessionId: id, project, configDir: config, holder: who });

  const record = (name, session, meta, sub = []) =>
    write(path.join(config, "projects", "-some-project", session, "subagents", ...sub, `${name}.meta.json`), JSON.stringify(meta));
  /** A helper copy and Claude's record of it, under the session's records. */
  const helper = (name, { session = SESSION, meta = {}, at, sub } = {}) => {
    const copy = at ?? path.join(project, ".claude", "worktrees", name);
    sh(project, "worktree", "add", "-q", "-b", `worktree-${name}`, copy, "main");
    record(name, session, { spawnedWithWorktree: true, worktreePath: copy, worktreeBranch: `worktree-${name}`, ...meta }, sub);
    return copy;
  };
  const listCwds = () => new Map([[process.pid, root]]);
  const tidy = (over = {}) => tidyCopies({ store, git, listCwds, ...over });
  return { root, project, config, store, git, sessions, startSession, record, helper, tidy };
}

const resultFor = (results, id) => results.find((r) => r.id === id);

test("an ended session's helper copy with nothing to lose is removed, with its merged branch", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  assert.equal(resultFor(await w.tidy(), "agent-a1")?.action, "removed");
  assert.ok(!fs.existsSync(copy));
  assert.equal(sh(w.project, "branch", "--list", "worktree-agent-a1"), "");
  assert.equal(w.store.read("agent-a1").helperOf, SESSION);
});

test("a helper copy stays while the app's session is still running", { skip }, async (t) => {
  const w = world(t, { live: true });
  w.startSession();
  const copy = w.helper("agent-a1");
  await w.tidy();
  assert.ok(fs.existsSync(copy));
});

test("a helper copy stays while the conversation is open again outside the app", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  write(path.join(w.config, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION }));
  assert.deepEqual(resultFor(await w.tidy(), "agent-a1"), { id: "agent-a1", action: "kept", reason: "in-use" });
  assert.ok(fs.existsSync(copy));
});

test("a session that restarts after the copy was noted keeps it", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  write(path.join(copy, "unsaved.txt"), "x");
  assert.deepEqual(resultFor(await w.tidy(), "agent-a1"), { id: "agent-a1", action: "kept", reason: "changes" });
  fs.rmSync(path.join(copy, "unsaved.txt"));
  w.startSession(SESSION, { pid: process.pid, started: processStartedAt(process.pid) });
  assert.deepEqual(resultFor(await w.tidy(), "agent-a1"), { id: "agent-a1", action: "kept", reason: "in-use" });
  assert.ok(fs.existsSync(copy));
});

test("a helper woken again by a conversation still going keeps its copy", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  w.startSession(OTHER, { pid: process.pid, started: processStartedAt(process.pid) });
  w.record("agent-a1", OTHER, { spawnedWithWorktree: true, worktreePath: copy });
  await w.tidy();
  assert.ok(fs.existsSync(copy));
});

test("nothing is removed when Claude's running sessions can't be read", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  fs.rmSync(path.join(w.config, "sessions"), { recursive: true });
  await w.tidy();
  assert.ok(fs.existsSync(copy));
});

test("copies made before the clean-up first ran are never touched, even if their session is reopened", { skip }, async (t) => {
  const w = world(t);
  const old = w.helper("agent-old");
  await new Promise((r) => setTimeout(r, 30));
  helperCopiesSince(w.store);
  w.startSession(); // the old session is opened again, then closed
  const fresh = w.helper("agent-new");
  const results = await w.tidy();
  assert.equal(resultFor(results, "agent-old"), undefined);
  assert.ok(fs.existsSync(old));
  assert.ok(!fs.existsSync(fresh));
});

test("only a copy named by an app session's own records is removed", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  // Another conversation's helper (not started by the app), and one with no record at all.
  const theirs = w.helper("agent-theirs", { session: OTHER });
  const loose = path.join(w.project, ".claude", "worktrees", "agent-loose");
  sh(w.project, "worktree", "add", "-q", "-b", "worktree-agent-loose", loose, "main");
  await w.tidy();
  assert.ok(fs.existsSync(theirs));
  assert.ok(fs.existsSync(loose));
});

test("a record that points anywhere but the helper's own copy is ignored", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const session = w.helper("cbfa-session-copy"); // a session copy: not a helper's name
  const outside = w.helper("agent-out", { at: path.join(w.root, "elsewhere", "agent-out") });
  const entered = w.helper("agent-entered", { meta: { spawnedWithWorktree: false } });
  w.record("agent-liar", SESSION, { spawnedWithWorktree: true, worktreePath: w.project });
  assert.deepEqual(await w.tidy(), []);
  for (const dir of [session, outside, entered, w.project]) assert.ok(fs.existsSync(dir), dir);
});

test("a helper copy with a commit that isn't on GitHub stays; pushed, it goes", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  write(path.join(copy, "work.txt"), "x\n");
  sh(copy, "add", "work.txt");
  sh(copy, "commit", "-qm", "work");
  assert.deepEqual(resultFor(await w.tidy(), "agent-a1"), { id: "agent-a1", action: "kept", reason: "not-pushed" });
  sh(copy, "push", "-q", "origin", "HEAD:refs/heads/helper-work");
  assert.equal(resultFor(await w.tidy(), "agent-a1")?.action, "removed");
});

test("a locked helper copy stays", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  sh(w.project, "worktree", "lock", copy);
  assert.deepEqual(resultFor(await w.tidy(), "agent-a1"), { id: "agent-a1", action: "kept", reason: "locked" });
});

/** A helper copy whose removal was cut off after deleting `gone`. */
async function cutOffHelper(t, gone) {
  const w = world(t);
  write(path.join(w.project, ".git", "info", "exclude"), ".claude/worktrees/\n.env\n");
  w.startSession();
  const copy = w.helper("agent-a1");
  const git = (args, opts) => {
    if (args[0] !== "worktree" || args[1] !== "remove") return w.git(args, opts);
    for (const rel of gone) fs.rmSync(path.join(copy, rel), { recursive: true, force: true });
    return Promise.resolve({ ok: false, stdout: "", stderr: "", timedOut: true });
  };
  assert.equal(resultFor(await w.tidy({ git }), "agent-a1")?.reason, "remove-failed");
  assert.equal(w.store.read("agent-a1").removing, true);
  return { w, copy };
}
const why = async (w) => resultFor(await w.tidy(), "agent-a1");

test("a helper copy's cut-off removal is finished", { skip }, async (t) => {
  const { w, copy } = await cutOffHelper(t, ["README.md"]);
  assert.equal((await why(w))?.action, "removed");
  assert.ok(!fs.existsSync(copy));
});

test("a helper copy cut off, then given a private ignored file, is kept", { skip }, async (t) => {
  for (const gone of [["README.md"], []]) {
    const { w, copy } = await cutOffHelper(t, gone);
    write(path.join(copy, ".env"), "SECRET=1\n");
    assert.deepEqual(await why(w), { id: "agent-a1", action: "kept", reason: "ignored-files" });
    assert.equal(fs.readFileSync(path.join(copy, ".env"), "utf8"), "SECRET=1\n");
    assert.ok(fs.existsSync(path.join(copy, "README.md")));
  }
});

test("a helper copy cut off, then given a commit on no branch, is kept", { skip }, async (t) => {
  const { w, copy } = await cutOffHelper(t, ["README.md"]);
  sh(copy, "checkout", "-q", "--detach");
  write(path.join(copy, "work.txt"), "x\n");
  sh(copy, "add", "work.txt");
  sh(copy, "commit", "-qm", "work");
  assert.deepEqual(await why(w), { id: "agent-a1", action: "kept", reason: "moved-since-cut-off" });
  assert.deepEqual(await why(w), { id: "agent-a1", action: "kept", reason: "not-pushed" });
  assert.ok(fs.existsSync(path.join(copy, "work.txt")));
});

test("helpers of helpers and workflow helpers are found in the session's records", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  w.helper("agent-deep", { sub: ["workflows", "wf-1"] });
  assert.equal(resultFor(await w.tidy(), "agent-deep")?.action, "removed");
});

test("Claude's records: where they are, and which conversation a process is in", (t) => {
  assert.equal(claudeConfigDir({}, "/Users/x"), path.join("/Users/x", ".claude"));
  assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: "  " }, "/Users/x"), path.join("/Users/x", ".claude"));
  assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/c" }, "/Users/x"), "/c");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  write(path.join(dir, "sessions", "42.json"), JSON.stringify({ pid: 42, sessionId: SESSION }));
  write(path.join(dir, "sessions", "43.json"), JSON.stringify({ sessionId: "../../etc" }));
  assert.equal(claudeSessionIdOf(dir, 42), SESSION);
  assert.equal(claudeSessionIdOf(dir, 43), null);
  assert.equal(claudeSessionIdOf(dir, 44), null);
});

// A session ended while a helper was working leaves Claude's lock on that
// helper's copy, naming the session's own (now gone) program.
const lockHelper = (w, copy, { name = path.basename(copy), pid = 999999999, start = "Sat Jan  2 12:56:35 2027" } = {}) =>
  sh(w.project, "worktree", "lock", "--reason", `claude agent ${name} (pid ${pid} start ${start})`, copy);

test("the lock a finished session left on a helper copy doesn't keep it", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const copy = w.helper("agent-a1");
  lockHelper(w, copy);
  assert.equal(resultFor(await w.tidy(), "agent-a1")?.action, "removed");
  assert.ok(!fs.existsSync(copy));
});

test("a helper copy locked by a running program stays, as does one with unsaved work", { skip }, async (t) => {
  const w = world(t);
  w.startSession();
  const live = w.helper("agent-a1");
  lockHelper(w, live, { pid: process.pid, start: processStartedAt(process.pid) });
  const dirty = w.helper("agent-a2");
  lockHelper(w, dirty);
  write(path.join(dirty, "note.txt"), "mine\n");
  const results = await w.tidy();
  assert.equal(resultFor(results, "agent-a1")?.reason, "locked");
  assert.equal(resultFor(results, "agent-a2")?.reason, "changes");
  assert.ok(fs.existsSync(live));
  assert.equal(fs.readFileSync(path.join(dirty, "note.txt"), "utf8"), "mine\n");
});
