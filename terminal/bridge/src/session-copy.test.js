// Run: cd terminal/bridge && node --test src/session-copy.test.js
// A session's own copy of the project (card 1187), tried against real throwaway
// git repositories: what gets made, what git sees, and what is put back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  addConversationId,
  addHolder,
  createCopyStore,
  createGitRunner,
  createSessionCopy,
  findCopyForConversation,
  isHolderAlive,
  recordExistingCopy,
  restoreSessionCopy,
} from "./session-copy.js";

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

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A scratch world: a "GitHub" repo, a clone of it, and a home folder for records. */
function world(t, { remote = true, subfolder = "" } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vc copy é-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const seed = path.join(root, "seed");
  fs.mkdirSync(seed);
  sh(seed, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(seed, "README.md"), "one\n");
  if (subfolder) {
    fs.mkdirSync(path.join(seed, subfolder), { recursive: true });
    fs.writeFileSync(path.join(seed, subfolder, "app.txt"), "app\n");
  }
  sh(seed, "add", ".");
  sh(seed, "commit", "-qm", "first");
  const project = path.join(root, "my project");
  let origin = null;
  if (remote) {
    origin = path.join(root, "origin.git");
    sh(root, "clone", "-q", "--bare", seed, origin);
    sh(root, "clone", "-q", origin, project);
  } else {
    fs.renameSync(seed, project);
  }
  const store = createCopyStore({ homedir: home });
  const deps = { store, git: createGitRunner({ env: ENV }), holderPid: process.pid };
  return { root, home, project, origin, seed, store, deps, folder: subfolder ? path.join(project, subfolder) : project };
}

test("a copy is made where Claude's would be, on its own branch, and the main folder doesn't see it", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.folder, id: "abc-1", agent: "codex" }, w.deps);
  assert.equal(res.ok, true);
  assert.equal(res.copyRoot, path.join(w.project, ".claude", "worktrees", "abc-1"));
  assert.equal(res.runDir, res.copyRoot);
  assert.equal(res.branch, "worktree-abc-1");
  assert.equal(sh(res.copyRoot, "branch", "--show-current"), "worktree-abc-1");
  assert.equal(sh(w.project, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(sh(w.project, "branch", "--show-current"), "main");
});

test("the record says whose copy it is and that this bridge is using it, readable by the user only", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "abc-2", agent: "antigravity" }, w.deps);
  const rec = w.store.read("abc-2");
  assert.equal(rec.agent, "antigravity");
  assert.equal(rec.project, w.project);
  assert.equal(rec.copyRoot, res.copyRoot);
  assert.equal(rec.ownBranch, "worktree-abc-2");
  assert.equal(rec.base, sh(w.project, "rev-parse", "origin/main"));
  assert.deepEqual(rec.holders.map((h) => h.pid), [process.pid]);
  assert.equal(fs.statSync(path.join(w.store.dir, "abc-2.json")).mode & 0o777, 0o600);
});

test("a project in a subfolder starts in the same subfolder of its copy", { skip }, async (t) => {
  const w = world(t, { subfolder: "packages/app" });
  const res = await createSessionCopy({ project: w.folder, id: "sub-1", agent: "codex" }, w.deps);
  assert.equal(res.ok, true);
  assert.equal(res.copyRoot, path.join(w.project, ".claude", "worktrees", "sub-1"));
  assert.equal(res.runDir, path.join(res.copyRoot, "packages", "app"));
  assert.ok(fs.existsSync(path.join(res.runDir, "app.txt")));
});

test("the copy starts from the remote's default branch, freshly fetched, not from local work", { skip }, async (t) => {
  const w = world(t);
  // Someone else pushes to GitHub after the clone; locally there is an unpushed commit.
  const other = path.join(w.root, "other");
  sh(w.root, "clone", "-q", w.origin, other);
  fs.writeFileSync(path.join(other, "theirs.txt"), "x\n");
  sh(other, "add", ".");
  sh(other, "commit", "-qm", "theirs");
  sh(other, "push", "-q", "origin", "main");
  fs.writeFileSync(path.join(w.project, "mine.txt"), "y\n");
  sh(w.project, "add", ".");
  sh(w.project, "commit", "-qm", "local only");
  const res = await createSessionCopy({ project: w.project, id: "fresh-1", agent: "codex" }, w.deps);
  assert.ok(fs.existsSync(path.join(res.copyRoot, "theirs.txt")));
  assert.ok(!fs.existsSync(path.join(res.copyRoot, "mine.txt")));
});

test("with no remote the copy starts from the local commit", { skip }, async (t) => {
  const w = world(t, { remote: false });
  const res = await createSessionCopy({ project: w.project, id: "local-1", agent: "codex" }, w.deps);
  assert.equal(res.ok, true);
  assert.equal(res.base, sh(w.project, "rev-parse", "HEAD"));
});

test("a remote that never answers only costs the fetch limit, and the copy is still made", { skip }, async (t) => {
  const w = world(t);
  const held = [];
  const server = net.createServer((s) => held.push(s));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    for (const s of held) s.destroy();
    server.close();
  });
  sh(w.project, "remote", "set-url", "origin", `http://127.0.0.1:${server.address().port}/x.git`);
  const t0 = Date.now();
  const res = await createSessionCopy({ project: w.project, id: "slow-1", agent: "codex" }, { ...w.deps, fetchTimeoutMs: 700 });
  assert.equal(res.ok, true);
  assert.ok(Date.now() - t0 < 6000, `took ${Date.now() - t0} ms`);
});

for (const link of [".claude", ".claude/worktrees"]) {
  test(`a symlinked ${link} is refused and nothing is written through it`, { skip }, async (t) => {
    const w = world(t);
    const elsewhere = path.join(w.root, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.mkdirSync(path.dirname(path.join(w.project, link)), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(w.project, link));
    const res = await createSessionCopy({ project: w.project, id: "sym-1", agent: "codex" }, w.deps);
    assert.deepEqual(res, { ok: false, reason: "symlinked" });
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    assert.equal(w.store.read("sym-1"), null);
  });
}

test("a failed copy says so and deletes nothing that was already there", { skip }, async (t) => {
  const w = world(t);
  const there = path.join(w.project, ".claude", "worktrees", "busy-1");
  fs.mkdirSync(there, { recursive: true });
  fs.writeFileSync(path.join(there, "keep.txt"), "keep\n");
  const res = await createSessionCopy({ project: w.project, id: "busy-1", agent: "codex" }, w.deps);
  assert.deepEqual(res, { ok: false, reason: "copy-failed" });
  assert.equal(fs.readFileSync(path.join(there, "keep.txt"), "utf8"), "keep\n");
  assert.equal(w.store.read("busy-1"), null);
});

test("an id that could climb out of the folder is refused", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "../../x", agent: "codex" }, w.deps);
  assert.equal(res.ok, false);
  assert.ok(!fs.existsSync(path.join(w.project, "..", "x")));
});

test("a removed copy is put back at the same path, on its branch, with its saved work", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "back-1", agent: "codex" }, w.deps);
  fs.writeFileSync(path.join(res.copyRoot, "work.txt"), "done\n");
  sh(res.copyRoot, "add", ".");
  sh(res.copyRoot, "commit", "-qm", "work");
  sh(w.project, "worktree", "remove", res.copyRoot);
  w.store.update("back-1", (r) => ({ ...r, removedAt: Date.now() }));
  const back = await restoreSessionCopy("back-1", w.deps);
  assert.deepEqual({ ok: back.ok, restored: back.restored, lost: back.lost }, { ok: true, restored: true, lost: false });
  assert.equal(back.runDir, res.runDir);
  assert.equal(sh(back.runDir, "branch", "--show-current"), "worktree-back-1");
  assert.ok(fs.existsSync(path.join(back.runDir, "work.txt")));
  assert.equal(w.store.read("back-1").removedAt, null);
});

test("a copy deleted by hand, still registered with git, is put back", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "hand-1", agent: "codex" }, w.deps);
  fs.rmSync(res.copyRoot, { recursive: true, force: true });
  const back = await restoreSessionCopy("hand-1", w.deps);
  assert.equal(back.ok, true);
  assert.equal(back.restored, true);
  assert.ok(fs.existsSync(path.join(res.copyRoot, "README.md")));
});

test("with the folder and the branch both gone it is rebuilt at its last commit", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "gone-1", agent: "codex" }, w.deps);
  fs.writeFileSync(path.join(res.copyRoot, "work.txt"), "done\n");
  sh(res.copyRoot, "add", ".");
  sh(res.copyRoot, "commit", "-qm", "work");
  const last = sh(res.copyRoot, "rev-parse", "HEAD");
  sh(w.project, "worktree", "remove", res.copyRoot);
  sh(w.project, "branch", "-D", "worktree-gone-1");
  w.store.update("gone-1", (r) => ({ ...r, lastCommit: last, removedAt: Date.now() }));
  const back = await restoreSessionCopy("gone-1", w.deps);
  assert.equal(back.ok, true);
  assert.equal(back.lost, false);
  assert.equal(sh(back.runDir, "rev-parse", "HEAD"), last);
});

test("when the last commit can't be had any more it starts from the base and says so", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "lost-1", agent: "codex" }, w.deps);
  sh(w.project, "worktree", "remove", res.copyRoot);
  sh(w.project, "branch", "-D", "worktree-lost-1");
  w.store.update("lost-1", (r) => ({ ...r, lastCommit: "0".repeat(40), removedAt: Date.now() }));
  const back = await restoreSessionCopy("lost-1", w.deps);
  assert.equal(back.ok, true);
  assert.equal(back.lost, true);
  assert.equal(sh(back.runDir, "rev-parse", "HEAD"), res.base);
});

test("it can't be put back when its branch is now checked out in the main folder", { skip }, async (t) => {
  const w = world(t);
  const res = await createSessionCopy({ project: w.project, id: "taken-1", agent: "codex" }, w.deps);
  sh(w.project, "worktree", "remove", res.copyRoot);
  sh(w.project, "switch", "-q", "worktree-taken-1");
  const back = await restoreSessionCopy("taken-1", w.deps);
  assert.equal(back.ok, false);
});

test("a reopened conversation finds its copy only for the same program and the same project", { skip }, async (t) => {
  const w = world(t);
  await createSessionCopy({ project: w.project, id: "find-1", agent: "codex" }, w.deps);
  addConversationId(w.store, "find-1", "thread-9");
  const find = (over) => findCopyForConversation({ agent: "codex", conversationId: "thread-9", project: w.project, ...over }, w.deps);
  assert.equal((await find({})).id, "find-1");
  assert.equal(await find({ agent: "antigravity" }), null);
  assert.equal(await find({ conversationId: "other" }), null);
  assert.equal(await find({ project: w.root }), null);
});

test("a record pointing outside the project's own copies folder is never used", { skip }, async (t) => {
  const w = world(t);
  await createSessionCopy({ project: w.project, id: "out-1", agent: "codex" }, w.deps);
  addConversationId(w.store, "out-1", "thread-1");
  const outside = path.join(w.root, "somewhere");
  fs.mkdirSync(outside);
  w.store.update("out-1", (r) => ({ ...r, copyRoot: outside, runDir: outside }));
  assert.equal(await findCopyForConversation({ agent: "codex", conversationId: "thread-1", project: w.project }, w.deps), null);
  assert.equal((await restoreSessionCopy("out-1", w.deps)).ok, false);
});

test("a copy Claude made itself is recorded once it exists", { skip }, async (t) => {
  const w = world(t);
  const copyRoot = path.join(w.project, ".claude", "worktrees", "conv-claude");
  assert.equal(await recordExistingCopy({ project: w.project, id: "conv-claude", agent: "claude" }, w.deps), false);
  sh(w.project, "worktree", "add", "-q", "-b", "worktree-conv-claude", copyRoot);
  assert.equal(await recordExistingCopy({ project: w.project, id: "conv-claude", agent: "claude" }, w.deps), true);
  const rec = w.store.read("conv-claude");
  assert.equal(rec.copyRoot, copyRoot);
  assert.deepEqual(rec.conversationIds, ["conv-claude"]);
  assert.equal(rec.ownBranch, "worktree-conv-claude");
});

test("a plain folder where Claude's copy would be is not recorded", { skip }, async (t) => {
  const w = world(t);
  fs.mkdirSync(path.join(w.project, ".claude", "worktrees", "conv-x"), { recursive: true });
  assert.equal(await recordExistingCopy({ project: w.project, id: "conv-x", agent: "claude" }, w.deps), false);
});

test("a second session in the same copy is remembered as well as the first", { skip }, async (t) => {
  const w = world(t);
  await createSessionCopy({ project: w.project, id: "two-1", agent: "codex" }, w.deps);
  addHolder(w.store, "two-1", { pid: process.ppid, started: null });
  assert.deepEqual(w.store.read("two-1").holders.map((h) => h.pid).sort(), [process.pid, process.ppid].sort());
});

test("a holder counts as alive only while that same process is running", () => {
  assert.equal(isHolderAlive({ pid: process.pid, started: "a" }, { startedAt: () => "a" }), true);
  // The number was reused by another program.
  assert.equal(isHolderAlive({ pid: process.pid, started: "a" }, { startedAt: () => "b" }), false);
  // Its start time can't be read: assume it is still ours.
  assert.equal(isHolderAlive({ pid: process.pid, started: "a" }, { startedAt: () => null }), true);
  assert.equal(isHolderAlive({ pid: 999999999, started: "a" }, { startedAt: () => "a" }), false);
});

test("a copy left half removed gets its deleted files back when it is reopened, and nothing else is touched", { skip }, async (t) => {
  const w = world(t);
  const made = await createSessionCopy({ project: w.project, id: "half", agent: "codex" }, w.deps);
  fs.rmSync(path.join(made.copyRoot, "README.md"));
  w.deps.store.update("half", (rec) => ({ ...rec, removing: true }));

  const back = await restoreSessionCopy("half", w.deps);
  assert.equal(back.ok, true);
  assert.equal(fs.readFileSync(path.join(made.copyRoot, "README.md"), "utf8"), "one\n");
  assert.equal(w.deps.store.read("half").removing, false);
});

test("a file deleted by the session itself stays deleted on reopening", { skip }, async (t) => {
  const w = world(t);
  const made = await createSessionCopy({ project: w.project, id: "kept", agent: "codex" }, w.deps);
  fs.rmSync(path.join(made.copyRoot, "README.md"));
  assert.equal((await restoreSessionCopy("kept", w.deps)).ok, true);
  assert.equal(fs.existsSync(path.join(made.copyRoot, "README.md")), false);
});
