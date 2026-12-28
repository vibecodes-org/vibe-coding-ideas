// The copies Claude makes for its helpers, `<repo>/.claude/worktrees/agent-<id>`
// (card 1187). Claude keeps one whenever the helper changed something, and only
// sweeps them after 30 days. Once a session has ended they are removed here, by
// the same rules as the session's own copy (copy-tidy.js).
//
// A helper copy is tied to a session only by Claude's own record of that
// session's helpers (`<config>/projects/*/<session>/subagents/*.meta.json`,
// which names the copy), and only for sessions this app started. Copies made
// before this clean-up first ran on the Mac are never touched: they belong to a
// one-off clear-out the owner sees first. Every doubt keeps the copy.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isHolderAlive, repositoryOf } from "./session-copy.js";

const SINCE_FILE = "helper-copies-since";
const FORGET_SESSION_MS = 90 * 24 * 60 * 60 * 1000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const HELPER_META = /^(agent-[A-Za-z0-9-]{1,58})\.meta\.json$/;

const realpathOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const entriesOf = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Where Claude keeps its records on this Mac. */
export function claudeConfigDir(env = process.env, homedir = os.homedir()) {
  return env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir, ".claude");
}

/** The conversation the Claude process `pid` is in now (`/clear` changes it), or null. */
export function claudeSessionIdOf(configDir, pid) {
  const id = readJson(path.join(configDir, "sessions", `${pid}.json`))?.sessionId;
  return typeof id === "string" && SAFE_ID.test(id) ? id : null;
}

/**
 * The conversations some Claude process on this Mac is in right now, including
 * ones resumed outside the app. Null when that can't be known.
 */
function runningSessionIds(configDir) {
  const dir = path.join(configDir, "sessions");
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const ids = new Set();
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name);
    if (!m) continue;
    try {
      process.kill(Number(m[1]), 0);
    } catch (e) {
      if (e?.code === "ESRCH") continue;
    }
    const data = readJson(path.join(dir, name));
    if (!data?.sessionId) return null;
    ids.add(data.sessionId);
  }
  return ids;
}

/** The copies Claude's records say this conversation's helpers were given. */
function helpersOf(configDir, sessionId) {
  const found = [];
  const walk = (dir, depth) => {
    for (const entry of entriesOf(dir)) {
      if (entry.isDirectory() && depth < 3) walk(path.join(dir, entry.name), depth + 1);
      const m = entry.isFile() && HELPER_META.exec(entry.name);
      if (!m) continue;
      const meta = readJson(path.join(dir, entry.name));
      // Only a copy made for this helper and named after it.
      if (meta?.spawnedWithWorktree !== true || typeof meta.worktreePath !== "string") continue;
      if (path.basename(meta.worktreePath) !== m[1]) continue;
      found.push({ id: m[1], copyRoot: path.resolve(meta.worktreePath), branch: meta.worktreeBranch ?? null });
    }
  };
  const projects = path.join(configDir, "projects");
  for (const entry of entriesOf(projects)) {
    if (entry.isDirectory()) walk(path.join(projects, entry.name, sessionId, "subagents"), 0);
  }
  return found;
}

/** The Claude conversations this app has started on this Mac. */
export function createSessionLog(store) {
  const dir = path.join(store.dir, "sessions");
  const file = (id) => path.join(dir, `${id}.json`);
  const read = (id) => {
    if (!SAFE_ID.test(String(id))) return null;
    const rec = readJson(file(id));
    return rec && rec.id === id ? rec : null;
  };
  const write = (rec) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file(rec.id)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file(rec.id));
  };
  return {
    read,
    /** Note that the bridge `holder` is running conversation `sessionId`. */
    note({ sessionId, project, configDir, holder }) {
      if (!SAFE_ID.test(String(sessionId)) || !project) return false;
      // Before this session makes any copy, so its copies are newer than the line.
      helperCopiesSince(store);
      const others = (read(sessionId)?.holders ?? []).filter((h) => h.pid !== holder.pid && isHolderAlive(h));
      write({ id: sessionId, project: realpathOr(project), configDir, holders: [...others, holder], lastUsedAt: store.now() });
      return true;
    },
    list: () =>
      entriesOf(dir)
        .filter((e) => e.name.endsWith(".json"))
        .map((e) => read(e.name.slice(0, -5)))
        .filter(Boolean),
    forget(id) {
      if (SAFE_ID.test(String(id))) fs.rmSync(file(id), { force: true });
    },
  };
}

/**
 * When this clean-up first ran on this Mac, written once. Helper copies older
 * than this are left alone. Null when it can't be read or written.
 */
export function helperCopiesSince(store) {
  const file = path.join(store.dir, SINCE_FILE);
  try {
    fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(file, `${store.now()}\n`, { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (e?.code !== "EEXIST") return null;
    }
    const at = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isFinite(at) && at > 0 ? at : null;
  } catch {
    return null;
  }
}

/** Was the copy (its folder and git's own note of it) made after `since`? */
function madeAfter(copyRoot, since) {
  try {
    const pointer = /^gitdir: (.+)$/m.exec(fs.readFileSync(path.join(copyRoot, ".git"), "utf8"));
    if (!pointer) return false;
    return [copyRoot, path.resolve(copyRoot, pointer[1].trim())].every((dir) => {
      const born = fs.statSync(dir).birthtimeMs;
      return born > 0 && born >= since;
    });
  } catch {
    return false;
  }
}

const hasLiveHolder = (session) => (session.holders ?? []).some((h) => isHolderAlive(h));

/** May a helper copy go? False while its session may still be going, or that can't be known. */
export function isHelperCopyReleased(record, { sessions }) {
  const session = sessions.read(record.helperOf);
  if (!session) return false;
  const running = runningSessionIds(session.configDir);
  if (!running) return false;
  const going = new Set(running);
  for (const other of sessions.list()) if (hasLiveHolder(other)) going.add(other.id);
  if (going.has(session.id)) return false;
  // A conversation continued from this one can have woken the same helper.
  const wanted = realpathOr(record.copyRoot);
  return ![...going].some((id) => helpersOf(session.configDir, id).some((h) => realpathOr(h.copyRoot) === wanted));
}

/**
 * Give every helper copy of an ended session a copy record, so the tidy looks
 * at it. Nothing is removed here.
 * @param {{ store: ReturnType<typeof import("./session-copy.js").createCopyStore>,
 *   sessions: ReturnType<typeof createSessionLog>, git: ReturnType<typeof import("./session-copy.js").createGitRunner> }} deps
 */
export async function discoverHelperCopies({ store, sessions, git }) {
  const all = sessions.list();
  if (all.length === 0) return;
  const since = helperCopiesSince(store);
  if (since === null) return;
  for (const session of all) {
    if (hasLiveHolder(session)) continue;
    const helpers = helpersOf(session.configDir, session.id).filter((h) => fs.existsSync(h.copyRoot));
    if (helpers.length === 0) {
      if (store.now() - session.lastUsedAt > FORGET_SESSION_MS) sessions.forget(session.id);
      continue;
    }
    const repo = await repositoryOf(session.project, git);
    if (!repo) continue;
    const holding = path.join(repo.root, ".claude", "worktrees");
    for (const { id, copyRoot, branch } of helpers) {
      // Only a folder directly in this project's own copies folder.
      if (realpathOr(path.dirname(copyRoot)) !== holding) continue;
      const known = store.read(id);
      if (known && !known.removedAt) continue;
      if (!madeAfter(copyRoot, since)) continue;
      const at = store.now();
      store.write({
        id,
        agent: "claude",
        helperOf: session.id,
        project: session.project,
        copyRoot: path.join(holding, id),
        runDir: path.join(holding, id),
        branch,
        ownBranch: branch === `worktree-${id}` ? branch : null,
        base: null,
        lastCommit: null,
        conversationIds: [],
        holders: [],
        createdAt: at,
        lastUsedAt: at,
        removing: false,
        removedAt: null,
      });
    }
  }
}
