// Run: cd terminal/bridge && node --test src/copy-tidy.test.js
// Removing a session's copy once the session has ended (card 1187), against
// real throwaway git repositories. Every reason to keep one has its own test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addHolder, createCopyStore, createGitRunner, createSessionCopy, processStartedAt, restoreSessionCopy } from "./session-copy.js";
import { createCwdScanner, tidyCopies } from "./copy-tidy.js";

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

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const commit = (dir, rel, text) => {
  write(dir, rel, text);
  sh(dir, "add", "-f", rel);
  sh(dir, "commit", "-qm", rel);
};

/** A clone of a "GitHub" repo with one session copy whose session has ended. */
async function ended(t, { remote = true, id = "copy-1", agent = "codex" } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vc tidy é-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const seed = path.join(root, "seed");
  fs.mkdirSync(seed);
  sh(seed, "init", "-q", "-b", "main");
  write(seed, ".gitignore", ".env\nnode_modules/\n.local/\n*.log\n.DS_Store\n");
  write(seed, "README.md", "one\n");
  sh(seed, "add", ".");
  sh(seed, "commit", "-qm", "first");
  const project = path.join(root, "project");
  let origin = null;
  if (remote) {
    origin = path.join(root, "origin.git");
    sh(root, "clone", "-q", "--bare", seed, origin);
    sh(root, "clone", "-q", origin, project);
  } else fs.renameSync(seed, project);
  const store = createCopyStore({ homedir: path.join(root, "home") });
  const git = createGitRunner({ env: ENV });
  const deps = { store, git, holderPid: process.pid };
  const made = await createSessionCopy({ project, id, agent }, deps);
  assert.equal(made.ok, true);
  const endSession = () => store.update(id, (r) => ({ ...r, holders: [DEAD] }));
  endSession();
  const listCwds = () => new Map([[process.pid, root]]);
  const tidy = async (over = {}) => (await tidyCopies({ ...deps, listCwds, ...over })).find((r) => r.id === id);
  return { root, project, origin, store, git, deps, id, copy: made.copyRoot, made, endSession, tidy };
}

const keeps = async (w, reason, over) => {
  const res = await w.tidy(over);
  assert.deepEqual({ action: res?.action, reason: res?.reason }, { action: "kept", reason });
  assert.ok(fs.existsSync(w.copy), "the copy must still be there");
};
const removes = async (w) => {
  const res = await w.tidy();
  assert.equal(res?.action, "removed", JSON.stringify(res));
  assert.ok(!fs.existsSync(w.copy), "the copy must be gone");
};

test("an ended session's untouched copy is removed at once, with its merged branch", { skip }, async (t) => {
  const w = await ended(t);
  await removes(w);
  assert.equal(sh(w.project, "branch", "--list", "worktree-copy-1"), "");
  assert.ok(w.store.read("copy-1").removedAt > 0);
  assert.equal(w.store.read("copy-1").lastCommit, w.made.base);
});

test("a copy whose bridge is still running is never touched", { skip }, async (t) => {
  const w = await ended(t);
  addHolder(w.store, w.id, { pid: process.pid, started: null });
  await keeps(w, "in-use");
});

test("a program still running inside the copy keeps it", { skip }, async (t) => {
  const w = await ended(t);
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: w.copy, stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((r) => setTimeout(r, 300));
  const listCwds = createCwdScanner();
  await keeps(w, "program-running", { listCwds });
  child.kill("SIGKILL");
  await new Promise((r) => child.on("exit", r));
  assert.equal((await w.tidy({ listCwds })).action, "removed");
});

test("the scan sees a program in an accented folder even with no language set", { skip }, async (t) => {
  const w = await ended(t);
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: w.copy, stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((r) => setTimeout(r, 300));
  const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE };
  for (const k of Object.keys(saved)) delete process.env[k];
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  });
  assert.equal(createCwdScanner()().get(child.pid), w.copy);
});

test("if the list of running programs can't be read, nothing is removed", { skip }, async (t) => {
  const w = await ended(t);
  await keeps(w, "scan-failed", { listCwds: () => null });
  // A list that doesn't even contain this process is not a real list.
  await keeps(w, "scan-failed", { listCwds: () => new Map() });
});

test("a program that starts between the checks and the removal keeps the copy", { skip }, async (t) => {
  const w = await ended(t);
  let calls = 0;
  const listCwds = () => new Map([[process.pid, w.root], ...(++calls > 1 ? [[1, w.copy]] : [])]);
  await keeps(w, "program-running", { listCwds });
  assert.equal(w.store.read(w.id).removing, false);
});

test("a session that reopens the copy between the checks and the removal keeps it", { skip }, async (t) => {
  const w = await ended(t);
  let calls = 0;
  const listCwds = () => {
    if (++calls > 1) addHolder(w.store, w.id, { pid: process.pid, started: null });
    return new Map([[process.pid, w.root]]);
  };
  await keeps(w, "in-use", { listCwds });
  assert.equal(w.store.read(w.id).removing, false);
  assert.ok(w.store.read(w.id).holders.some((h) => h.pid === process.pid), "the new user stays noted");
});

test("a copy holding a submodule keeps it", { skip }, async (t) => {
  const w = await ended(t);
  // A committed, pushed gitlink: nothing else about the copy says to keep it.
  sh(w.copy, "update-index", "--add", "--cacheinfo", `160000,${w.made.base},vendored`);
  fs.mkdirSync(path.join(w.copy, "vendored"));
  sh(w.copy, "commit", "-qm", "add a submodule");
  sh(w.copy, "push", "-q", "origin", "HEAD:main");
  sh(w.project, "fetch", "-q", "origin");
  await keeps(w, "submodules");
});

test("an uncommitted change keeps it", { skip }, async (t) => {
  const w = await ended(t);
  write(w.copy, "README.md", "two\n");
  await keeps(w, "changes");
});

test("a new file that isn't saved in git keeps it, even with status hiding new files", { skip }, async (t) => {
  const w = await ended(t);
  sh(w.project, "config", "status.showUntrackedFiles", "no");
  write(w.copy, "note.txt", "x\n");
  await keeps(w, "changes");
});

test("a change git was told to overlook keeps it", { skip }, async (t) => {
  const w = await ended(t);
  sh(w.copy, "update-index", "--assume-unchanged", "README.md");
  write(w.copy, "README.md", "hidden\n");
  await keeps(w, "hidden-changes");
});

test("an ignored .env that the main folder doesn't have keeps it", { skip }, async (t) => {
  const w = await ended(t);
  write(w.copy, ".env", "A=1\n");
  await keeps(w, "ignored-files");
});

test("an ignored .env that differs from the main folder's keeps it", { skip }, async (t) => {
  const w = await ended(t);
  write(w.project, ".env", "A=1\n");
  write(w.copy, ".env", "A=2\n");
  await keeps(w, "ignored-files");
});

test("ignored files that are the same as the main folder's, or can be rebuilt, don't block removal", { skip }, async (t) => {
  const w = await ended(t);
  write(w.project, ".env", "A=1\n");
  write(w.project, ".local/a/settings.json", "{}\n");
  write(w.copy, ".env", "A=1\n");
  write(w.copy, ".local/a/settings.json", "{}\n");
  write(w.copy, "node_modules/x/index.js", "x\n");
  write(w.copy, ".DS_Store", "x");
  // The bridge hides Antigravity's session folder this way (agy-session-folder.js).
  fs.appendFileSync(path.join(w.project, ".git", "info", "exclude"), ".vibecodes-agy-*\n");
  write(w.copy, ".vibecodes-agy-abc/note", "x");
  await removes(w);
});

test("one extra file deep in an ignored folder keeps it", { skip }, async (t) => {
  const w = await ended(t);
  write(w.copy, ".local/a/b/secret.txt", "s\n");
  await keeps(w, "ignored-files");
});

test("an ignored link is not followed to make it look the same", { skip }, async (t) => {
  const w = await ended(t);
  write(w.project, ".env", "A=1\n");
  fs.symlinkSync(path.join(w.project, ".env"), path.join(w.copy, ".env"));
  await keeps(w, "ignored-files");
});

test("a commit that isn't on GitHub keeps it", { skip }, async (t) => {
  const w = await ended(t);
  commit(w.copy, "work.txt", "w\n");
  await keeps(w, "not-pushed");
});

test("a commit left on the session's branch after switching to another keeps it", { skip }, async (t) => {
  const w = await ended(t);
  commit(w.copy, "work.txt", "w\n");
  sh(w.copy, "switch", "-q", "-c", "other", "origin/main");
  await keeps(w, "not-pushed");
});

test("a commit on no branch at all keeps it", { skip }, async (t) => {
  const w = await ended(t);
  sh(w.copy, "checkout", "-q", "--detach");
  commit(w.copy, "work.txt", "w\n");
  await keeps(w, "not-pushed");
});

test("work pushed to GitHub on a side branch is removed, and the branches not merged stay", { skip }, async (t) => {
  const w = await ended(t);
  commit(w.copy, "work.txt", "w\n");
  sh(w.copy, "push", "-q", "origin", "HEAD:feature");
  const tip = sh(w.copy, "rev-parse", "HEAD");
  await removes(w);
  assert.equal(sh(w.project, "rev-parse", "worktree-copy-1"), tip);
});

test("with no GitHub, a copy with new commits stays and one without goes", { skip }, async (t) => {
  const w = await ended(t, { remote: false });
  commit(w.copy, "work.txt", "w\n");
  await keeps(w, "not-pushed");
  const clean = await ended(t, { remote: false });
  await removes(clean);
});

test("a locked copy stays", { skip }, async (t) => {
  const w = await ended(t);
  sh(w.project, "worktree", "lock", w.copy);
  await keeps(w, "locked");
});

// Claude Code locks every copy it makes and leaves the lock behind when the
// program ends. These are its exact words, as read from a real lock.
const LOCKED_AT = "Sat Jan  2 12:56:35 2027";
const GONE_PID = 999999999;
const claudeText = ({ kind = "session", name = "copy-1", pid = GONE_PID, start = LOCKED_AT } = {}) =>
  `claude ${kind} ${name} (pid ${pid} start ${start})`;
const lockCopy = (w, reason) => sh(w.project, "worktree", "lock", "--reason", reason, w.copy);
const lockFile = (w) => path.join(w.project, ".git", "worktrees", w.id, "locked");
const lockOf = (w) => fs.readFileSync(lockFile(w), "utf8");
const claudeEnded = (t) => ended(t, { agent: "claude" });

test("the lock a finished Claude session left behind doesn't keep its copy", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  await removes(w);
  assert.equal(sh(w.project, "branch", "--list", "worktree-copy-1"), "");
  assert.ok(!sh(w.project, "worktree", "list", "--porcelain").includes(w.copy));
});

test("the lock of a Claude program that is still running keeps the copy", { skip }, async (t) => {
  const w = await claudeEnded(t);
  const text = claudeText({ pid: process.pid, start: processStartedAt(process.pid) });
  lockCopy(w, text);
  await keeps(w, "locked");
  assert.equal(lockOf(w), `${text}\n`);
});

test("a process number now held by a later program counts as gone", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText({ pid: process.pid, start: "Sat Jan  1 00:00:00 2022" }));
  await removes(w);
});

test("a start time that can't belong to an earlier program keeps the copy", { skip }, async (t) => {
  const w = await claudeEnded(t);
  // The program holding the number started before the lock says: not a reused number.
  lockCopy(w, claudeText({ pid: process.pid, start: "Fri Jan  1 00:00:00 2100" }));
  await keeps(w, "locked");
});

test("a running program whose lock was written in this Mac's own time zone keeps the copy", { skip }, async (t) => {
  const w = await claudeEnded(t);
  const saved = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  });
  const local = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { env: { ...process.env, LC_ALL: "C" }, encoding: "utf8" }).trim();
  assert.notEqual(local, processStartedAt(process.pid));
  lockCopy(w, claudeText({ pid: process.pid, start: local }));
  await keeps(w, "locked");
});

test("any lock that isn't exactly Claude's own for this copy stays", { skip }, async (t) => {
  const w = await claudeEnded(t);
  const others = [
    "mine, please leave it",
    `claude session copy-1 (pid ${GONE_PID})`,
    claudeText({ name: "another-copy" }),
    claudeText({ kind: "agent" }),
    claudeText({ pid: 0 }),
    claudeText({ start: "yesterday" }),
    claudeText({ start: "sam.  2 janv. 12:56:35 2027" }),
    `${claudeText()} keep`,
    `keep: ${claudeText()}`,
  ];
  for (const reason of others) {
    lockCopy(w, reason);
    await keeps(w, "locked");
    assert.equal(lockOf(w), `${reason}\n`);
    sh(w.project, "worktree", "unlock", w.copy);
  }
});

test("Claude's lock on a copy VibeCodes made for another program stays", { skip }, async (t) => {
  const w = await ended(t, { agent: "codex" });
  lockCopy(w, claudeText());
  await keeps(w, "locked");
});

test("a lock that can't be read keeps the copy", { skip: skip || process.getuid?.() === 0 }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  fs.chmodSync(lockFile(w), 0o000);
  t.after(() => fs.existsSync(lockFile(w)) && fs.chmodSync(lockFile(w), 0o600));
  await keeps(w, "unreadable");
});

test("a finished Claude session's lock doesn't let unsaved work go, and the lock stays", { skip }, async (t) => {
  const cases = [
    ["changes", (w) => write(w.copy, "note.txt", "mine\n")],
    ["ignored-files", (w) => write(w.copy, ".env", "A=1\n")],
    ["not-pushed", (w) => commit(w.copy, "work.txt", "w\n")],
  ];
  for (const [reason, dirty] of cases) {
    const w = await claudeEnded(t);
    lockCopy(w, claudeText());
    dirty(w);
    await keeps(w, reason);
    assert.equal(lockOf(w), `${claudeText()}\n`);
  }
});

test("a program inside the copy, or a session using it, keeps it whatever the old lock says", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  await keeps(w, "program-running", { listCwds: () => new Map([[process.pid, w.root], [1, w.copy]]) });
  assert.equal(lockOf(w), `${claudeText()}\n`);
  // A resumed Claude keeps the old lock, with the dead number still in it.
  addHolder(w.store, w.id, { pid: process.pid, started: null });
  await keeps(w, "in-use");
  assert.equal(lockOf(w), `${claudeText()}\n`);
});

test("a lock taken between the checks and the removal keeps the copy", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  let calls = 0;
  const listCwds = () => {
    if (++calls === 2) {
      sh(w.project, "worktree", "unlock", w.copy);
      lockCopy(w, "mine now");
    }
    return new Map([[process.pid, w.root]]);
  };
  await keeps(w, "locked", { listCwds });
  assert.equal(lockOf(w), "mine now\n");
  assert.equal(w.store.read(w.id).removing, false);
});

test("if the removal fails after unlocking, the lock is put back as it was", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  let wasUnlocked = false;
  const git = (args, opts) => {
    if (args[0] === "worktree" && args[1] === "remove") {
      wasUnlocked = !fs.existsSync(lockFile(w));
      write(w.copy, "late.txt", "late\n"); // git itself now refuses
    }
    return w.git(args, opts);
  };
  await keeps(w, "remove-failed", { git });
  assert.equal(wasUnlocked, true);
  assert.equal(inCopy(w, "late.txt"), "late\n");
  assert.equal(lockOf(w), `${claudeText()}\n`);
  assert.equal(w.store.read(w.id).removing, false);
});

test("a cut-off removal of a once-locked copy is locked again, and finishes later", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  await cutOff(w, [".git", "README.md"]);
  assert.equal(lockOf(w), `${claudeText()}\n`);
  await removes(w);
});

test("a cut-off removal that had already deleted the folder leaves no lock to block setting it up again", { skip }, async (t) => {
  const w = await claudeEnded(t);
  lockCopy(w, claudeText());
  await cutOff(w, ["."]);
  await w.tidy();
  const back = await restoreSessionCopy(w.id, w.deps);
  assert.equal(back.ok, true);
  assert.equal(sh(back.runDir, "status", "--porcelain"), "");
});

for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]) {
  test(`a half-finished ${marker} keeps it`, { skip }, async (t) => {
    const w = await ended(t);
    const gitDir = sh(w.copy, "rev-parse", "--absolute-git-dir");
    if (marker.startsWith("rebase")) fs.mkdirSync(path.join(gitDir, marker));
    else fs.writeFileSync(path.join(gitDir, marker), `${w.made.base}\n`);
    await keeps(w, "half-done");
  });
}

test("a copy of its own made inside this copy keeps it", { skip }, async (t) => {
  const w = await ended(t);
  sh(w.copy, "worktree", "add", "-q", "--detach", path.join(w.copy, ".claude", "worktrees", "inner"));
  await keeps(w, "nested-copy");
});

test("a folder that is no longer a git copy of its own is left alone", { skip }, async (t) => {
  const w = await ended(t);
  fs.rmSync(path.join(w.copy, ".git"));
  await keeps(w, "unreadable");
});

/**
 * A real tidy whose removal is cut off after deleting `gone`: what the helper
 * leaves behind when it quits half way.
 */
const cutOff = async (w, gone = []) => {
  const git = (args, opts) => {
    if (args[0] !== "worktree" || args[1] !== "remove") return w.git(args, opts);
    for (const rel of gone) fs.rmSync(path.join(w.copy, rel), { recursive: true, force: true });
    return Promise.resolve({ ok: false, stdout: "", stderr: "", timedOut: true });
  };
  assert.equal((await w.tidy({ git })).reason, "remove-failed");
  assert.equal(w.store.read(w.id).removing, true);
};
const inCopy = (w, rel) => fs.readFileSync(path.join(w.copy, rel), "utf8");
const headOf = (w) => sh(w.copy, "rev-parse", "HEAD");

test("a removal that was cut off is finished when only deletions are left, without forcing", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  const ran = [];
  const git = (args, opts) => (ran.push(args), w.git(args, opts));
  assert.equal((await w.tidy({ git })).action, "removed");
  assert.ok(!fs.existsSync(w.copy));
  const removal = ran.filter((a) => a[0] === "worktree" && a[1] === "remove");
  assert.equal(removal.length, 1);
  assert.ok(!removal[0].includes("--force") && !removal[0].includes("-f"), removal[0].join(" "));
});

test("cut off with files deleted, then a private ignored file added: the copy is kept whole", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  write(w.copy, ".env", "SECRET=1\n");
  await keeps(w, "ignored-files");
  assert.equal(inCopy(w, ".env"), "SECRET=1\n");
  assert.equal(inCopy(w, "README.md"), "one\n", "what the removal deleted is put back");
  assert.equal(w.store.read(w.id).removing, false);
  await keeps(w, "ignored-files");
});

test("cut off before anything was deleted, then a private ignored file added: kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w);
  write(w.copy, ".env", "SECRET=1\n");
  await keeps(w, "ignored-files");
  assert.equal(inCopy(w, ".env"), "SECRET=1\n");
});

test("cut off, then a private file inside an ignored folder git names only once: kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  write(w.copy, ".local/notes/keys.txt", "mine\n");
  await keeps(w, "ignored-files");
  assert.equal(inCopy(w, ".local/notes/keys.txt"), "mine\n");
});

test("cut off, then a commit on no branch: the copy and the commit are kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  sh(w.copy, "checkout", "-q", "--detach");
  commit(w.copy, "work.txt", "w\n");
  const made = headOf(w);
  await keeps(w, "moved-since-cut-off");
  assert.equal(headOf(w), made);
  await keeps(w, "not-pushed");
});

test("cut off, then a commit on the copy's branch: the folder stays", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w);
  commit(w.copy, "work.txt", "w\n");
  await keeps(w, "moved-since-cut-off");
  await keeps(w, "not-pushed");
});

test("cut off, and the saved commit is missing or wrong: kept", { skip }, async (t) => {
  for (const lastCommit of [null, undefined, "", "not-a-commit"]) {
    const w = await ended(t);
    await cutOff(w, ["README.md"]);
    w.store.update(w.id, (r) => ({ ...r, lastCommit }));
    await keeps(w, "moved-since-cut-off");
  }
});

test("cut off, and the commit is no longer on GitHub: kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  sh(w.project, "update-ref", "-d", "refs/remotes/origin/main");
  sh(w.project, "update-ref", "refs/remotes/origin/other", sh(w.project, "commit-tree", "HEAD^{tree}", "-m", "unrelated"));
  await keeps(w, "not-pushed");
});

test("cut off, then a merge left half done: kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  fs.writeFileSync(path.join(sh(w.copy, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"), `${headOf(w)}\n`);
  await keeps(w, "half-done");
});

test("cut off, then a change in a file git was told to overlook: kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w);
  sh(w.copy, "update-index", "--assume-unchanged", "README.md");
  write(w.copy, "README.md", "changed\n");
  await keeps(w, "hidden-changes");
  assert.equal(inCopy(w, "README.md"), "changed\n");
});

test("cut off in a copy that holds a submodule: kept", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w);
  sh(w.copy, "update-index", "--add", "--cacheinfo", `160000,${headOf(w)},sub`);
  sh(w.copy, "commit", "-qm", "sub");
  fs.mkdirSync(path.join(w.copy, "sub"));
  sh(w.copy, "push", "-q", "origin", "HEAD:refs/heads/with-sub");
  w.store.update(w.id, (r) => ({ ...r, lastCommit: headOf(w) }));
  await keeps(w, "submodules");
});

test("cut off with other changes beside the deletions: kept, the changes untouched", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, [".gitignore"]);
  write(w.copy, "README.md", "edited\n");
  write(w.copy, "new.txt", "n\n");
  await keeps(w, "changes");
  assert.equal(inCopy(w, "README.md"), "edited\n");
  assert.equal(inCopy(w, "new.txt"), "n\n");
  assert.ok(fs.existsSync(path.join(w.copy, ".gitignore")), "the deleted file is put back");
  assert.equal(w.store.read(w.id).removing, false);
});

test("a half-deleted node_modules still finishes", { skip }, async (t) => {
  const w = await ended(t);
  write(w.copy, "node_modules/a/index.js", "a\n");
  write(w.copy, "node_modules/b/index.js", "b\n");
  await cutOff(w, ["node_modules/a", "README.md"]);
  await removes(w);
});

test("a removal that had already deleted the ignore list still finishes", { skip }, async (t) => {
  const w = await ended(t);
  write(w.copy, "node_modules/b/index.js", "b\n");
  await cutOff(w, [".gitignore", "README.md"]);
  await removes(w);
});

test("a removal that had already deleted the copy's link to the project still finishes", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, [".git", "README.md"]);
  await removes(w);
});

test("reopening after such a cut-off gives back a whole, working copy", { skip }, async (t) => {
  for (const gone of [[".git", "README.md"], [".gitignore", "README.md"]]) {
    const w = await ended(t);
    write(w.copy, "node_modules/b/index.js", "b\n");
    await cutOff(w, gone);
    const back = await restoreSessionCopy(w.id, w.deps);
    assert.equal(back.ok, true);
    assert.equal(sh(back.runDir, "rev-parse", "--show-toplevel"), w.copy);
    assert.equal(sh(back.runDir, "status", "--porcelain"), "", gone.join(" "));
  }
});

test("a change made between the last check and finishing a cut-off removal is not deleted", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  const git = (args, opts) => {
    if (args[0] === "worktree" && args[1] === "remove") write(w.copy, "late.txt", "late\n");
    return w.git(args, opts);
  };
  await keeps(w, "remove-failed", { git });
  assert.equal(inCopy(w, "late.txt"), "late\n");
});

test("a program that starts while a cut-off removal is being finished keeps the copy", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  let calls = 0;
  const listCwds = () => new Map([[process.pid, w.root], ...(++calls > 1 ? [[1, w.copy]] : [])]);
  await keeps(w, "program-running", { listCwds });
});

test("if deleted files can't be put back, nothing is removed and it is tried again", { skip }, async (t) => {
  const w = await ended(t);
  await cutOff(w, ["README.md"]);
  const git = (args, opts) =>
    args[0] === "checkout-index" ? Promise.resolve({ ok: false, stdout: "", stderr: "", timedOut: false }) : w.git(args, opts);
  await keeps(w, "remove-failed", { git });
  assert.equal(w.store.read(w.id).removing, true);
  await removes(w);
});

test("a copy being set up again is left alone, and comes back after removal", { skip }, async (t) => {
  const w = await ended(t);
  const release = await w.store.lock(w.id);
  const res = await w.tidy();
  assert.equal(res.action, "kept");
  assert.equal(res.reason, "busy");
  release();
  await removes(w);
  const back = await restoreSessionCopy(w.id, w.deps);
  assert.equal(back.ok, true);
  assert.equal(back.runDir, w.made.runDir);
  assert.equal(sh(back.runDir, "rev-parse", "HEAD"), w.made.base);
  assert.equal(sh(back.runDir, "branch", "--show-current"), "worktree-copy-1");
  // The reopened session is using it again.
  await keeps(w, "in-use");
});

test("copies with no record, Claude's helper copies included, are never touched", { skip }, async (t) => {
  const w = await ended(t);
  const helper = path.join(w.project, ".claude", "worktrees", "agent-a1b2");
  const old = path.join(w.project, ".claude", "worktrees", "1111-2222");
  sh(w.project, "worktree", "add", "-q", "-b", "worktree-agent-a1b2", helper);
  sh(w.project, "worktree", "add", "-q", "-b", "worktree-1111-2222", old);
  await removes(w);
  assert.ok(fs.existsSync(helper));
  assert.ok(fs.existsSync(old));
});

test("a record is forgotten 90 days after its copy went", { skip }, async (t) => {
  const w = await ended(t);
  await removes(w);
  w.store.update(w.id, (r) => ({ ...r, removedAt: Date.now() - 89 * 86400_000 }));
  await w.tidy();
  assert.ok(w.store.read(w.id));
  w.store.update(w.id, (r) => ({ ...r, removedAt: Date.now() - 91 * 86400_000 }));
  assert.equal((await w.tidy()).action, "forgot");
  assert.equal(w.store.read(w.id), null);
});

test("only one tidy runs at a time", { skip }, async (t) => {
  const w = await ended(t);
  const release = await w.store.lock("tidy");
  assert.deepEqual(await tidyCopies({ ...w.deps, listCwds: () => new Map([[process.pid, w.root]]) }), []);
  assert.ok(fs.existsSync(w.copy));
  release();
});

test("the real scan of running programs includes this one", { skip }, () => {
  assert.equal(spawnSync("lsof", ["-v"]).error, undefined);
  const cwds = createCwdScanner()();
  assert.equal(cwds.get(process.pid), fs.realpathSync(process.cwd()));
});
