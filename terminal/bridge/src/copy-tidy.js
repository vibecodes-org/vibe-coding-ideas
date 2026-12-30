// Removes a session's copy of the project once the session has ended and
// nothing could be lost (card 1187). It runs outside the bridge: a dying bridge
// has five seconds, and a killed one has none. The helper starts it
// (copy-tidy-run.js) at start-up, after each session ends and every few hours.
//
// Only copies with a record are ever looked at: a session's own
// (session-copy.js) and those of its Claude helpers (helper-copies.js). Copies
// made some other way are never touched. Every doubt keeps the copy: in use, a
// program running inside it, anything unsaved, or anything that can't be read.
// `git worktree remove` is never forced. A removal of our own that was cut off
// is repaired first and then judged like any other.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { isHolderAlive, isRecordPlaceValid, registeredCopies, repairCutOffCopy, repositoryOf } from "./session-copy.js";
import { createSessionLog, discoverHelperCopies, isHelperCopyReleased } from "./helper-copies.js";
import { lsofEnv, parseLsofCwds } from "./folder-peers.js";

export const RECORD_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const COMPARE_MAX_BYTES = 1024 * 1024;
const COMPARE_MAX_FILES = 500;
const REMOVE_TIMEOUT_MS = 120_000;

// Folders and files a build or an install makes again.
const REBUILDABLE_DIRS = new Set(["node_modules", ".next", "dist", "build", "out", "coverage", ".turbo", ".cache", "__pycache__", "playwright-report", "test-results"]);
const REBUILDABLE_FILES = new Set(["next-env.d.ts", ".DS_Store"]);
const HALF_DONE = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "BISECT_LOG"];

const realpathOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const within = (child, parent) => child === parent || child.startsWith(parent + path.sep);

/**
 * Every running program's working folder, as Map<pid, folder>; null when the
 * scan couldn't run. Read-only (`lsof`).
 */
export function createCwdScanner() {
  return () => {
    const uid = process.getuid?.();
    if (uid === undefined) return null;
    const r = spawnSync("lsof", ["-a", "-u", String(uid), "-d", "cwd", "-Fpn"], {
      env: lsofEnv(),
      timeout: 15_000,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    // lsof exits 1 when a process vanished mid-scan; no output is the failure.
    if (r.error || !r.stdout) return null;
    return parseLsofCwds(r.stdout);
  };
}

/** "in" a program is running there, "out" none is, null if that can't be known. */
function programsIn(copyRoot, listCwds) {
  const cwds = listCwds();
  // A real scan always contains the process doing the scanning.
  if (!cwds || !cwds.has(process.pid)) return null;
  const root = realpathOr(copyRoot);
  for (const cwd of cwds.values()) {
    if (within(realpathOr(cwd), root)) return "in";
  }
  return "out";
}

/** Same kind and same contents as the file at the same place in the main folder. */
function sameAsMain(copyPath, mainPath, budget) {
  let a, b;
  try {
    a = fs.lstatSync(copyPath);
    b = fs.lstatSync(mainPath);
  } catch {
    return false;
  }
  if (a.isSymbolicLink()) return b.isSymbolicLink() && fs.readlinkSync(copyPath) === fs.readlinkSync(mainPath);
  if (!a.isFile() || !b.isFile() || a.size !== b.size || a.size > COMPARE_MAX_BYTES) return false;
  if (--budget.files < 0) return false;
  return fs.readFileSync(copyPath).equals(fs.readFileSync(mainPath));
}

/** Would anything ignored by git under `rel` be lost with the copy? */
function canGo(copyRoot, mainRoot, rel, budget) {
  const name = path.basename(rel);
  if (name.startsWith(".vibecodes-agy-")) return true;
  const copyPath = path.join(copyRoot, rel);
  let stat;
  try {
    stat = fs.lstatSync(copyPath);
  } catch {
    return false;
  }
  if (stat.isDirectory()) {
    if (REBUILDABLE_DIRS.has(name)) return true;
    let entries;
    try {
      entries = fs.readdirSync(copyPath);
    } catch {
      return false;
    }
    return entries.every((entry) => canGo(copyRoot, mainRoot, path.join(rel, entry), budget));
  }
  // A link named like a rebuildable folder (a shared node_modules) is just a link.
  if (stat.isSymbolicLink() && REBUILDABLE_DIRS.has(name)) return true;
  if (REBUILDABLE_FILES.has(name) || name.endsWith(".tsbuildinfo")) return true;
  return sameAsMain(copyPath, path.join(mainRoot, rel), budget);
}

/** `git status -z` entries as `{ code, file }` (a rename's second name is skipped). */
function parseStatus(stdout) {
  const fields = stdout.split("\0").filter(Boolean);
  const out = [];
  for (let i = 0; i < fields.length; i++) {
    const code = fields[i].slice(0, 2);
    out.push({ code, file: fields[i].slice(3) });
    if (code[0] === "R" || code[0] === "C") i++;
  }
  return out;
}

const status = (git, cwd) =>
  git(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=normal"], { cwd, timeoutMs: 60_000 });

/**
 * Why the copy's files or history mean it must stay, or null when nothing in it
 * could be lost.
 */
async function reasonToKeep(record, repoRoot, git) {
  const cwd = record.copyRoot;

  const gitDir = await git(["rev-parse", "--absolute-git-dir"], { cwd });
  if (!gitDir.ok) return "unreadable";
  if (HALF_DONE.some((m) => fs.existsSync(path.join(gitDir.stdout.trim(), m)))) return "half-done";

  const staged = await git(["ls-files", "--stage", "-z"], { cwd, timeoutMs: 60_000 });
  if (!staged.ok) return "unreadable";
  if (staged.stdout.split("\0").some((l) => l.startsWith("160000 "))) return "submodules";

  // Files git was told to overlook ("assume unchanged", "skip worktree") are
  // left out of status, so a change in one would go unseen.
  const tags = await git(["ls-files", "-v", "-z"], { cwd, timeoutMs: 60_000 });
  if (!tags.ok) return "unreadable";
  if (tags.stdout.split("\0").some((l) => /^[a-zS] /.test(l))) return "hidden-changes";

  const st = await status(git, cwd);
  if (!st.ok) return "unreadable";
  const entries = parseStatus(st.stdout);
  if (entries.some((e) => e.code !== "!!")) return "changes";
  const budget = { files: COMPARE_MAX_FILES };
  if (!entries.every((e) => canGo(cwd, repoRoot, e.file.replace(/\/$/, ""), budget))) return "ignored-files";

  const remotes = await git(["remote"], { cwd });
  if (!remotes.ok) return "unreadable";
  const tips = ["HEAD"];
  if (record.ownBranch) {
    const own = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${record.ownBranch}`], { cwd });
    if (own.ok) tips.push(`refs/heads/${record.ownBranch}`);
  }
  for (const tip of tips) {
    if (remotes.stdout.trim()) {
      const ahead = await git(["rev-list", "--max-count=1", tip, "--not", "--remotes"], { cwd });
      if (!ahead.ok) return "unreadable";
      if (ahead.stdout.trim()) return "not-pushed";
    } else {
      // Nowhere to push to: only a copy with no commits of its own can go.
      const at = await git(["rev-parse", "--verify", tip], { cwd });
      if (!at.ok) return "unreadable";
      if (at.stdout.trim() !== record.base) return "not-pushed";
    }
  }
  return null;
}

/** Delete the session's own branch only once GitHub's default branch has it all. */
async function deleteMergedBranch(record, repoRoot, git) {
  if (!record.ownBranch) return;
  const head = await git(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], { cwd: repoRoot });
  if (!head.ok) return;
  const merged = await git(["merge-base", "--is-ancestor", `refs/heads/${record.ownBranch}`, head.stdout.trim()], { cwd: repoRoot });
  if (merged.ok) await git(["branch", "-D", record.ownBranch], { cwd: repoRoot });
}

const kept = (reason) => ({ action: "kept", reason });

/** Look at one copy and remove it if nothing could be lost. */
async function tidyOne(id, { store, git, listCwds, sessions }) {
  const release = await store.lock(id);
  if (!release) return kept("busy");
  try {
    let record = store.read(id);
    if (!record) return kept("unreadable");
    if (record.removedAt) {
      if (store.now() - record.removedAt <= RECORD_KEEP_MS) return { action: "none", reason: "already-removed" };
      store.forget(id);
      return { action: "forgot", reason: "old" };
    }
    if ((record.holders ?? []).some((h) => isHolderAlive(h))) return kept("in-use");
    // A helper's copy waits for the whole session: Claude can resume a helper.
    const sessionGoing = () => !!record.helperOf && !isHelperCopyReleased(record, { sessions });
    if (sessionGoing()) return kept("in-use");
    if (!fs.existsSync(record.copyRoot)) {
      // Removed by the program itself or by hand; the record lets it come back.
      store.write({ ...record, removing: false, removedAt: store.now() });
      return { action: "none", reason: "already-gone" };
    }
    // lsof would print such a path differently, and never match it.
    if (/[\\\x00-\x1f]/.test(record.copyRoot)) return kept("unreadable");
    if (!(await isRecordPlaceValid(record, git))) return kept("unreadable");
    const running = programsIn(record.copyRoot, listCwds);
    if (running === null) return kept("scan-failed");
    if (running === "in") {
      store.write({ ...record, lastUsedAt: store.now() });
      return kept("program-running");
    }

    const repo = await repositoryOf(record.project, git);
    const list = repo && (await registeredCopies(repo.root, git));
    if (!list) return kept("unreadable");
    const copyReal = realpathOr(record.copyRoot);
    const entry = list.get(copyReal);
    if (!entry) return kept("unreadable");
    if (entry.locked) return kept("locked");
    if ([...list.keys()].some((p) => p !== copyReal && within(p, copyReal))) return kept("nested-copy");
    // Our removal was cut off: put back what it deleted before looking. If that
    // fails the note stays, so it is tried again.
    if (record.removing && !(await repairCutOffCopy(record.copyRoot, repo.root, git))) return kept("remove-failed");
    // Without its own `.git`, git commands in the folder would read the main one.
    const top = fs.existsSync(path.join(record.copyRoot, ".git"))
      ? await git(["rev-parse", "--show-toplevel"], { cwd: record.copyRoot })
      : null;
    if (!top?.ok || realpathOr(top.stdout.trim()) !== copyReal) return kept("unreadable");

    if (record.removing) {
      const at = await git(["rev-parse", "--verify", "HEAD"], { cwd: record.copyRoot });
      record = store.update(id, (r) => ({ ...r, removing: false }));
      // Someone has committed here since: leave it for a later, ordinary look.
      if (!at.ok || at.stdout.trim() !== record.lastCommit) return kept("moved-since-cut-off");
    }

    const why = await reasonToKeep(record, repo.root, git);
    if (why) return kept(why);

    const head = await git(["rev-parse", "--verify", "HEAD"], { cwd: record.copyRoot });
    if (!head.ok) return kept("unreadable");
    const branch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: record.copyRoot });
    record = store.update(id, (r) => ({ ...r, lastCommit: head.stdout.trim(), branch: branch.ok ? branch.stdout.trim() : null, removing: true }));

    // Last look: something may have started while the checks ran.
    const again = programsIn(record.copyRoot, listCwds);
    const held = sessionGoing() || (store.read(id)?.holders ?? []).some((h) => isHolderAlive(h));
    // `update`, not `write`: whoever has just started using it must stay noted.
    if (again !== "out" || held) {
      store.update(id, (r) => ({ ...r, removing: false }));
      return kept(held ? "in-use" : again === "in" ? "program-running" : "scan-failed");
    }
    const removed = await git(["worktree", "remove", record.copyRoot], { cwd: repo.root, timeoutMs: REMOVE_TIMEOUT_MS });
    if (removed.ok) {
      store.update(id, (r) => ({ ...r, removing: false, removedAt: store.now() }));
      await deleteMergedBranch(record, repo.root, git);
      return { action: "removed", reason: "nothing-to-lose" };
    }
    // A timeout may have left it half gone: `removing` stays so it is finished later.
    if (!removed.timedOut) store.update(id, (r) => ({ ...r, removing: false }));
    return kept("remove-failed");
  } finally {
    release();
  }
}

/**
 * Look at every recorded copy. One run at a time. Returns what happened to each,
 * `[{ id, action: "removed" | "kept" | "forgot" | "none", reason }]`.
 * @param {{ store: ReturnType<typeof import("./session-copy.js").createCopyStore>,
 *   git: ReturnType<typeof import("./session-copy.js").createGitRunner>,
 *   listCwds?: () => Map<number, string> | null, log?: (message: string, data?: object) => void }} deps
 */
export async function tidyCopies({ store, git, listCwds = createCwdScanner(), log = () => {} }) {
  const sessions = createSessionLog(store);
  if (process.platform === "win32" || (store.list().length === 0 && sessions.list().length === 0)) return [];
  const release = await store.lock("tidy");
  if (!release) return [];
  try {
    try {
      await discoverHelperCopies({ store, sessions, git });
    } catch (e) {
      log("looking for helper copies failed", { err: String(e?.message || e) });
    }
    const results = [];
    for (const { id } of store.list()) {
      let result;
      try {
        result = await tidyOne(id, { store, git, listCwds, sessions });
      } catch (e) {
        result = kept("error");
        log("tidying a copy failed, so it was kept", { id, err: String(e?.message || e) });
      }
      if (result.action !== "none") log(`copy ${result.action}`, { id, reason: result.reason });
      results.push({ id, ...result });
    }
    return results;
  } finally {
    release();
  }
}
