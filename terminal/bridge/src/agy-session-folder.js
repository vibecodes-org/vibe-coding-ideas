// Where Antigravity's private session folder lives (card 1107).
//
// Antigravity runs shell commands in the FIRST workspace folder of its list,
// and the session folder (passed with `--add-dir` so it can read the prompt
// and the board's agent files) is a workspace. In the system temp folder it
// sorted before the project, so commands ran there. Inside the project, its
// path always starts with the project's path, so the project always comes
// first, for every project location on Mac and Windows. Claude and Codex keep
// the system temp folder (privateFiles default); this applies to Antigravity only.
//
// Default: <project>/.git/vibecodes-agy-<random>/ when .git is a folder (git
// never lists anything inside .git). Otherwise (a worktree, where .git is a
// file, or a folder that isn't a git repo): a hidden <project>/.vibecodes-agy-<random>/,
// plus an entry in the repo's info/exclude whenever git says the project is
// inside a work tree (top folder, subfolder or worktree). No entry, no folder.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const AGY_GIT_PREFIX = "vibecodes-agy-";
export const AGY_HIDDEN_PREFIX = ".vibecodes-agy-";
export const AGY_EXCLUDE_LINE = ".vibecodes-agy-*";
/** A leftover folder older than this is from a crashed session. */
export const AGY_STALE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Pure: where the session folder goes for this project. The same rule serves a
 * fresh launch and a resume.
 * @param {string} project the folder the agent is started in
 * @param {{ kindOfGit?: (gitPath: string) => "dir" | "file" | "none", path?: typeof path }} [deps]
 * @returns {{ parent: string, prefix: string, hidden: boolean, gitIsFile: boolean }}
 */
export function antigravitySessionFolderPlan(project, deps = {}) {
  const p = deps.path ?? path;
  const kindOfGit = deps.kindOfGit ?? defaultKindOfGit;
  const root = p.resolve(project);
  const gitPath = p.join(root, ".git");
  const kind = kindOfGit(gitPath);
  if (kind === "dir") return { parent: gitPath, prefix: AGY_GIT_PREFIX, hidden: false, gitIsFile: false };
  return { parent: root, prefix: AGY_HIDDEN_PREFIX, hidden: true, gitIsFile: kind === "file" };
}

/** @param {string} gitPath @returns {"dir" | "file" | "none"} */
function defaultKindOfGit(gitPath) {
  try {
    const st = fs.statSync(gitPath);
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : "none";
  } catch {
    return "none";
  }
}

/**
 * Remove leftover session folders (older than `maxAgeMs`) from a crashed
 * session. Only folders this feature makes (by name) are touched.
 * @param {string} project
 * @param {{ fs?: typeof fs, now?: number, maxAgeMs?: number }} [opts]
 * @returns {string[]} the folders removed
 */
export function sweepStaleAntigravityFolders(project, opts = {}) {
  const f = opts.fs ?? fs;
  const now = opts.now ?? Date.now();
  const maxAge = opts.maxAgeMs ?? AGY_STALE_MS;
  const root = path.resolve(project);
  const removed = [];
  for (const [parent, prefix] of /** @type {[string, string][]} */ ([[path.join(root, ".git"), AGY_GIT_PREFIX], [root, AGY_HIDDEN_PREFIX]])) {
    let names;
    try { names = f.readdirSync(parent); } catch { continue; }
    for (const name of names) {
      if (!name.startsWith(prefix)) continue;
      const full = path.join(parent, name);
      try {
        const st = f.lstatSync(full); // never follow a link
        if (!st.isDirectory() || now - st.mtimeMs < maxAge) continue;
        f.rmSync(full, { recursive: true, force: true });
        removed.push(full);
      } catch { /* leave it */ }
    }
  }
  return removed;
}

/**
 * Add `.vibecodes-agy-*` to the repo's own exclude file (never the project's
 * .gitignore), once. `excludePath` comes from `git rev-parse --git-path info/exclude`.
 * @param {string} excludePath
 * @param {{ fs?: typeof fs }} [deps]
 * @returns {boolean} true when the entry is there afterwards
 */
export function ensureExcludeEntry(excludePath, deps = {}) {
  const f = deps.fs ?? fs;
  try {
    let text = "";
    try { text = f.readFileSync(excludePath, "utf8"); } catch { /* new file */ }
    if (text.split(/\r?\n/).includes(AGY_EXCLUDE_LINE)) return true;
    f.mkdirSync(path.dirname(excludePath), { recursive: true });
    f.appendFileSync(excludePath, `${text === "" || text.endsWith("\n") ? "" : "\n"}${AGY_EXCLUDE_LINE}\n`);
    return true;
  } catch {
    return false;
  }
}

/** `git rev-parse --git-path info/exclude` for the project, absolute, or null when the project is not inside a git work tree (or git is missing). */
function defaultGitExcludePath(/** @type {string} */ project) {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: project, timeout: 3000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? path.resolve(project, out) : null;
  } catch {
    return null;
  }
}

/**
 * The one launch-prep step for an Antigravity session folder, used by fresh
 * launches (after the project folder is resolved) and resumes alike: sweep
 * leftovers, pick the place, hide it from git when it is a hidden folder in a
 * work tree (null if that fails), and move the session's private folder there. Returns the folder,
 * or null when it couldn't be made (the caller says so: the session then
 * falls back to the system temp folder and Antigravity may run commands there).
 * @param {string} project
 * @param {{ relocate: (where: { parent: string, prefix: string }) => void, readonly dir: string | null }} privateFiles
 * @param {{ gitExcludePath?: (project: string) => string | null, log?: (level: string, msg: string, extra?: object) => void }} [deps]
 * @returns {string | null}
 */
export function placeAntigravitySessionFolder(project, privateFiles, deps = {}) {
  const log = deps.log ?? (() => {});
  const root = path.resolve(project);
  const swept = sweepStaleAntigravityFolders(root);
  if (swept.length) log("info", "removed leftover Antigravity session folders", { count: swept.length });
  const plan = antigravitySessionFolderPlan(root);
  if (plan.hidden) {
    // A hidden folder in the project is visible to git whenever the project is
    // anywhere inside a work tree (repo top folder, subfolder, worktree), so
    // ask git, not the folder layout. If we can't hide it, don't put it there.
    const excludePath = (deps.gitExcludePath ?? defaultGitExcludePath)(root);
    if (excludePath && !ensureExcludeEntry(excludePath)) {
      log("warn", "couldn't hide the Antigravity session folder from git in this working copy; using the temp folder instead", {});
      return null;
    }
  }
  try {
    privateFiles.relocate({ parent: plan.parent, prefix: plan.prefix });
  } catch (e) {
    log("warn", "couldn't make the Antigravity session folder inside the project", { err: String(/** @type {any} */ (e)?.message || e) });
    return null;
  }
  return privateFiles.dir;
}
