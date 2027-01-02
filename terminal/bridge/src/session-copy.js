// A session's own copy of the project (card 1187): a git worktree at
// `<repo>/.claude/worktrees/<id>` on branch `worktree-<id>`, the same place
// Claude Code puts its own. Claude makes its copy itself (`--worktree`); the
// bridge makes one for Codex and Antigravity.
//
// Each copy has a small record on this Mac (~/.vibecodes/copies/<id>.json):
// which conversation ran in it, so a reopened session can go back to it, and
// which bridge is using it, so copy-tidy.js never removes one that is in use.
// Nothing here ever deletes a folder or a branch.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ensureExcludeEntry } from "./agy-session-folder.js";

export const COPIES_EXCLUDE_LINE = ".claude/worktrees/";
/** Fetch the default branch only when the last fetch is older than this. */
export const FETCH_STALE_MS = 24 * 60 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 5000;
const ADD_TIMEOUT_MS = 60_000;
const LOCK_STALE_MS = 15 * 60 * 1000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

/**
 * Run git without ever prompting. Resolves (never rejects) with
 * `{ ok, stdout, stderr, timedOut }`; on a timeout the whole process group is
 * killed, so a hanging `ssh` can't hold the launch.
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 */
export function createGitRunner({ env = process.env } = {}) {
  return (args, { cwd, timeoutMs = 15_000, extraEnv = {} } = {}) =>
    new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, timedOut: false, ...result });
      };
      let child;
      const group = process.platform !== "win32";
      try {
        child = spawn("git", args, {
          cwd,
          env: { ...env, GIT_TERMINAL_PROMPT: "0", ...extraEnv },
          stdio: ["ignore", "pipe", "pipe"],
          detached: group,
        });
      } catch (e) {
        resolve({ ok: false, stdout, stderr: String(e?.message || e), timedOut: false });
        return;
      }
      const timer = setTimeout(() => {
        try {
          if (group) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        child.stdout.destroy();
        child.stderr.destroy();
        finish({ ok: false, timedOut: true });
      }, timeoutMs);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", (e) => finish({ ok: false, stderr: String(e?.message || e) }));
      child.on("close", (code) => finish({ ok: code === 0 }));
    });
}

/**
 * When a process started, as `ps` prints it; null when it can't be read.
 * `local` gives it in this Mac's own time zone instead of UTC.
 */
export function processStartedAt(pid, { local = false } = {}) {
  if (process.platform === "win32") return null;
  try {
    // Fixed language and zone: the text is compared between processes that may not share either.
    const env = { ...process.env, LC_ALL: "C", ...(local ? {} : { TZ: "UTC0" }) };
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { env, timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Is the process that was using a copy still running? Anything that can't be
 * read counts as running.
 * @param {{ pid: number, started: string | null }} holder
 */
export function isHolderAlive(holder, { startedAt = processStartedAt } = {}) {
  if (!Number.isInteger(holder?.pid) || holder.pid <= 0) return false;
  try {
    process.kill(holder.pid, 0);
  } catch (e) {
    if (e?.code === "ESRCH") return false;
  }
  const now = startedAt(holder.pid);
  return !(now && holder.started && now !== holder.started);
}

/**
 * A lock file two processes can't both hold. A dead or very old holder's lock is
 * taken over. Returns the release function, or null when it is still held after
 * `waitMs`.
 */
export async function takeFileLock(lockFile, { waitMs = 0 } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx", mode: 0o600 });
      return () => fs.rmSync(lockFile, { force: true });
    } catch (e) {
      if (e?.code !== "EEXIST") return null;
    }
    let stale = false;
    try {
      const held = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      stale = Date.now() - held.at > LOCK_STALE_MS || !isHolderAlive({ pid: held.pid, started: null });
    } catch {
      // Being written this instant, or unreadable: old only by its file time.
      try {
        stale = Date.now() - fs.statSync(lockFile).mtimeMs > LOCK_STALE_MS;
      } catch {
        stale = false;
      }
    }
    if (stale) {
      fs.rmSync(lockFile, { force: true });
      continue;
    }
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The records on this Mac. One JSON file per copy, written whole then renamed. */
export function createCopyStore({ homedir = os.homedir(), now = Date.now } = {}) {
  const dir = path.join(homedir, ".vibecodes", "copies");
  const file = (id) => path.join(dir, `${id}.json`);
  const ensureDir = () => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const read = (id) => {
    if (!SAFE_ID.test(String(id))) return null;
    try {
      const rec = JSON.parse(fs.readFileSync(file(id), "utf8"));
      return rec && rec.id === id ? rec : null;
    } catch {
      return null;
    }
  };

  const write = (rec) => {
    if (!SAFE_ID.test(String(rec?.id))) throw new Error("bad copy id");
    ensureDir();
    const tmp = `${file(rec.id)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file(rec.id));
  };

  return {
    dir,
    now,
    read,
    write,
    /** Change a record that exists; returns the new one, or null when there is none. */
    update(id, change) {
      const rec = read(id);
      if (!rec) return null;
      const next = change(rec);
      write(next);
      return next;
    },
    list() {
      try {
        return fs
          .readdirSync(dir)
          .filter((n) => n.endsWith(".json"))
          .map((n) => read(n.slice(0, -5)))
          .filter(Boolean);
      } catch {
        return [];
      }
    },
    forget(id) {
      if (!SAFE_ID.test(String(id))) return;
      fs.rmSync(file(id), { force: true });
    },
    /**
     * Take the copy's lock, so a removal and a reopening never run at once.
     * Returns the release function, or null when it is still held after `waitMs`.
     */
    async lock(id, { waitMs = 0 } = {}) {
      if (!SAFE_ID.test(String(id))) return null;
      ensureDir();
      return takeFileLock(path.join(dir, `${id}.lock`), { waitMs });
    },
  };
}

/** Note that `holder` is using this copy (dead holders are dropped on the way). */
export function addHolder(store, id, holder) {
  return store.update(id, (rec) => ({
    ...rec,
    holders: [...(rec.holders ?? []).filter((h) => h.pid !== holder.pid && isHolderAlive(h)), holder],
    lastUsedAt: store.now(),
  }));
}

/** Remember a conversation that ran in this copy. */
export function addConversationId(store, id, conversationId) {
  if (!conversationId) return null;
  return store.update(id, (rec) =>
    rec.conversationIds?.includes(conversationId) ? rec : { ...rec, conversationIds: [...(rec.conversationIds ?? []), conversationId] },
  );
}

const realpathOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** The repository root of `folder` and the folder's place inside it, or null. */
export async function repositoryOf(folder, git) {
  const top = await git(["rev-parse", "--show-toplevel"], { cwd: folder });
  if (!top.ok || !top.stdout.trim()) return null;
  const prefix = await git(["rev-parse", "--show-prefix"], { cwd: folder });
  if (!prefix.ok) return null;
  return { root: realpathOr(top.stdout.trim()), prefix: prefix.stdout.trim().replace(/\/$/, "") };
}

const isSymlink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Is `record.copyRoot` exactly `<repo root>/.claude/worktrees/<id>` for its project? */
export async function isRecordPlaceValid(record, git) {
  if (!record || !SAFE_ID.test(String(record.id))) return false;
  const repo = await repositoryOf(record.project, git);
  if (!repo) return false;
  const holding = path.join(repo.root, ".claude", "worktrees");
  if (isSymlink(path.join(repo.root, ".claude")) || isSymlink(holding)) return false;
  return path.resolve(record.copyRoot) === path.join(holding, record.id);
}

/**
 * Make a copy whose removal was cut off whole again: its link to the project,
 * then every tracked file that went missing. Nothing already there is written
 * over. False when that can't be done.
 */
export async function repairCutOffCopy(copyRoot, repoRoot, git) {
  const link = path.join(copyRoot, ".git");
  // git reports a failure even when it has put the link back, so look.
  if (!fs.existsSync(link)) await git(["worktree", "repair", copyRoot], { cwd: repoRoot });
  if (!fs.existsSync(link)) return false;
  const gone = await git(["ls-files", "--deleted", "-z"], { cwd: copyRoot, timeoutMs: 60_000 });
  if (!gone.ok) return false;
  const files = gone.stdout.split("\0").filter(Boolean);
  for (let i = 0; i < files.length; i += 100) {
    const back = await git(["checkout-index", "--quiet", "--", ...files.slice(i, i + 100)], { cwd: copyRoot, timeoutMs: ADD_TIMEOUT_MS });
    if (!back.ok) return false;
  }
  return true;
}

/**
 * git's own list of copies: path -> { locked, lockReason, branch, prunable }.
 * Null when it can't be read.
 */
export async function registeredCopies(root, git) {
  const res = await git(["worktree", "list", "--porcelain", "-z"], { cwd: root });
  if (!res.ok) return null;
  const map = new Map();
  let current = null;
  for (const field of res.stdout.split("\0")) {
    const space = field.indexOf(" ");
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? "" : field.slice(space + 1);
    if (key === "worktree") {
      current = { locked: false, lockReason: "", branch: null, prunable: false };
      map.set(realpathOr(value), current);
    } else if (current && key === "locked") Object.assign(current, { locked: true, lockReason: value });
    else if (current && key === "prunable") current.prunable = true;
    else if (current && key === "branch") current.branch = value.replace(/^refs\/heads\//, "");
  }
  return map;
}

const commitOf = async (git, root, ref) => {
  const res = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: root });
  return res.ok ? res.stdout.trim() : null;
};

/** The remote's default branch name, or null when there is none to follow. */
async function remoteDefaultBranch(git, root) {
  const res = await git(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], { cwd: root });
  if (!res.ok) return null;
  return res.stdout.trim().replace(/^refs\/remotes\/origin\//, "") || null;
}

/**
 * The commit a new copy starts from, as Claude Code picks it: the remote's
 * default branch (fetched first when the last fetch is old), else the local commit.
 */
async function startingPoint(git, root, { env = process.env, fetchTimeoutMs = FETCH_TIMEOUT_MS, now = Date.now } = {}) {
  const branch = await remoteDefaultBranch(git, root);
  if (branch) {
    let fetchedAt = 0;
    const head = await git(["rev-parse", "--git-path", "FETCH_HEAD"], { cwd: root });
    try {
      fetchedAt = fs.statSync(path.resolve(root, head.stdout.trim())).mtimeMs;
    } catch {
      /* never fetched */
    }
    if (now() - fetchedAt > FETCH_STALE_MS) {
      const own = await git(["config", "--get", "core.sshCommand"], { cwd: root });
      const extraEnv = env.GIT_SSH_COMMAND || env.GIT_SSH || own.stdout.trim() ? {} : { GIT_SSH_COMMAND: "ssh -oBatchMode=yes" };
      // A failure (offline, no access) is not an error: the last known state is used.
      await git(["fetch", "--quiet", "--no-tags", "origin", branch], { cwd: root, timeoutMs: fetchTimeoutMs, extraEnv });
    }
    const remote = await commitOf(git, root, `refs/remotes/origin/${branch}`);
    if (remote) return remote;
  }
  return commitOf(git, root, "HEAD");
}

const runDirIn = (copyRoot, prefix) => {
  if (!prefix) return copyRoot;
  const dir = path.join(copyRoot, prefix);
  try {
    return fs.statSync(dir).isDirectory() ? dir : copyRoot;
  } catch {
    return copyRoot;
  }
};

const holderFor = (pid) => ({ pid, started: processStartedAt(pid) });

/**
 * Make a copy of the project for one session.
 * @param {{ project: string, id: string, agent: string }} args
 * @param {{ git: ReturnType<typeof createGitRunner>, store: ReturnType<typeof createCopyStore>,
 *   holderPid: number, env?: NodeJS.ProcessEnv, fetchTimeoutMs?: number }} deps
 * @returns {Promise<{ ok: true, copyRoot: string, runDir: string, branch: string, base: string }
 *   | { ok: false, reason: "symlinked" | "copy-failed" }>}
 */
export async function createSessionCopy({ project, id, agent }, deps) {
  const failed = { ok: false, reason: "copy-failed" };
  if (!SAFE_ID.test(String(id))) return failed;
  const { git, store } = deps;
  const repo = await repositoryOf(project, git);
  if (!repo) return failed;
  const holding = path.join(repo.root, ".claude", "worktrees");
  if (isSymlink(path.join(repo.root, ".claude")) || isSymlink(holding)) return { ok: false, reason: "symlinked" };
  const copyRoot = path.join(holding, id);
  if (fs.existsSync(copyRoot)) return failed;
  const base = await startingPoint(git, repo.root, deps);
  if (!base) return failed;
  const exclude = await git(["rev-parse", "--git-path", "info/exclude"], { cwd: repo.root });
  if (!exclude.ok || !ensureExcludeEntry(path.resolve(repo.root, exclude.stdout.trim()), {}, COPIES_EXCLUDE_LINE)) return failed;
  const branch = `worktree-${id}`;
  const added = await git(["worktree", "add", "--quiet", "--no-track", "-b", branch, copyRoot, base], {
    cwd: repo.root,
    timeoutMs: ADD_TIMEOUT_MS,
  });
  if (!added.ok) return failed;
  const runDir = runDirIn(copyRoot, repo.prefix);
  const at = store.now();
  store.write({
    id,
    agent,
    project: realpathOr(project),
    copyRoot,
    runDir,
    branch,
    ownBranch: branch,
    base,
    lastCommit: null,
    conversationIds: [],
    holders: [holderFor(deps.holderPid)],
    createdAt: at,
    lastUsedAt: at,
    removing: false,
    removedAt: null,
  });
  return { ok: true, copyRoot, runDir, branch, base };
}

/**
 * Record a copy that already exists and that VibeCodes asked for (Claude's
 * `--worktree <id>`). False until the folder is a real copy of the project.
 * @param {{ project: string, id: string, agent: string }} args
 */
export async function recordExistingCopy({ project, id, agent }, deps) {
  if (!SAFE_ID.test(String(id))) return false;
  const { git, store } = deps;
  if (store.read(id)) return !!addHolder(store, id, holderFor(deps.holderPid));
  const repo = await repositoryOf(project, git);
  if (!repo) return false;
  const copyRoot = path.join(repo.root, ".claude", "worktrees", id);
  const list = await registeredCopies(repo.root, git);
  const entry = list?.get(realpathOr(copyRoot));
  if (!entry || !fs.existsSync(copyRoot)) return false;
  const base = await commitOf(git, copyRoot, "HEAD");
  if (!base) return false;
  const at = store.now();
  store.write({
    id,
    agent,
    project: realpathOr(project),
    copyRoot,
    runDir: runDirIn(copyRoot, repo.prefix),
    branch: entry.branch,
    ownBranch: entry.branch,
    base,
    lastCommit: null,
    conversationIds: [id],
    holders: [holderFor(deps.holderPid)],
    createdAt: at,
    lastUsedAt: at,
    removing: false,
    removedAt: null,
  });
  return true;
}

/**
 * The copy a conversation ran in, only when it belongs to this project and sits
 * in that project's own copies folder. No path ever comes from the launch link.
 * @param {{ agent: string, conversationId: string, project: string }} args
 */
export async function findCopyForConversation({ agent, conversationId, project }, deps) {
  if (!conversationId || !project) return null;
  const wanted = realpathOr(project);
  const matches = deps.store
    .list()
    .filter((r) => r.agent === agent && r.project === wanted && r.conversationIds?.includes(conversationId))
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  for (const record of matches) {
    if (await isRecordPlaceValid(record, deps.git)) return record;
  }
  return null;
}

/**
 * Get a recorded copy ready for a reopened session, setting it up again if it
 * has gone. `lost` is true when its last commit couldn't be brought back.
 * @param {string} id
 * @returns {Promise<{ ok: true, runDir: string, copyRoot: string, restored: boolean, lost: boolean } | { ok: false }>}
 */
export async function restoreSessionCopy(id, deps) {
  const { git, store } = deps;
  const release = await store.lock(id, { waitMs: deps.lockWaitMs ?? 10_000 });
  if (!release) return { ok: false };
  try {
    const record = store.read(id);
    if (!(await isRecordPlaceValid(record, git))) return { ok: false };
    const repo = await repositoryOf(record.project, git);
    const list = await registeredCopies(repo.root, git);
    if (!list) return { ok: false };
    const entry = list.get(realpathOr(record.copyRoot));
    const here = fs.existsSync(record.copyRoot);
    let restored = false;
    let lost = false;
    if (here && !entry) return { ok: false };
    if (!here) {
      // `-f` only for a copy git still lists although its folder has gone.
      const force = entry ? ["-f"] : [];
      const add = (rest) => git(["worktree", "add", "--quiet", ...force, ...rest], { cwd: repo.root, timeoutMs: ADD_TIMEOUT_MS });
      if (record.branch && (await commitOf(git, repo.root, `refs/heads/${record.branch}`))) {
        if (!(await add([record.copyRoot, record.branch])).ok) return { ok: false };
      } else {
        let commit = record.lastCommit ? await commitOf(git, repo.root, record.lastCommit) : null;
        if (!commit) {
          lost = !!record.lastCommit;
          commit = (await commitOf(git, repo.root, record.base)) ?? (await startingPoint(git, repo.root, deps));
        }
        if (!commit) return { ok: false };
        const how = record.branch ? ["-b", record.branch, record.copyRoot, commit] : ["--detach", record.copyRoot, commit];
        if (!(await add(how)).ok) return { ok: false };
      }
      restored = true;
    } else if (record.removing) {
      // A removal stopped half way: make the copy whole again.
      if (!(await repairCutOffCopy(record.copyRoot, repo.root, git))) return { ok: false };
    }
    store.write({ ...record, removing: false, removedAt: null });
    addHolder(store, id, holderFor(deps.holderPid));
    const runDir = runDirIn(record.copyRoot, repo.prefix);
    return { ok: true, runDir, copyRoot: record.copyRoot, restored, lost };
  } finally {
    release();
  }
}
