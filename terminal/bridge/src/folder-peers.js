// Is another agent session (claude / codex / agy) already working in this
// folder on this Mac, however it was started? (card c30487ef)
//
// The mint route only knows about in-app sessions. A `claude` started by hand
// in Terminal, a desktop-app session or a Codex session is invisible to it, so
// a fresh in-app session would land in the same folder. Before launching, the
// bridge lists agent processes (`ps`) and their working folders (`lsof -d cwd`)
// and, if one is in the folder, starts the new session in its own worktree.
//
// Pure over injected runners so it is unit-testable without real processes.
// A failed scan returns `count: null`; the caller then falls back to today's
// rule. It never isolates "to be safe" (isolating every lone session was the
// bug fixed after #219). READ-ONLY: this only lists processes.

import nodePath from "node:path";

// Only ever runs on macOS/Linux (the scan is skipped elsewhere), so always use
// Mac/Linux-style paths, even when the tests run on Windows.
const path = nodePath.posix;

const AGENT_NAMES = new Set(["claude", "codex", "agy"]);

/**
 * The environment to run `lsof` in. Without a UTF-8 locale (an app opened from
 * Finder has none) it prints an accented folder name as `\\xc3\\xa9`, which then
 * matches no folder.
 */
export function lsofEnv(env = process.env, platform = process.platform) {
  return { ...env, LC_ALL: platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" };
}

/** @param {string} stdout @returns {{ pid: number, comm: string }[]} lines of "pid comm" */
export function parsePsList(stdout) {
  const out = [];
  for (const line of String(stdout || "").split("\n")) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), comm: m[2] });
  }
  return out;
}

/** Case-sensitive on purpose: the Claude desktop app's process is `Claude`. */
export function isAgentCommand(comm) {
  const c = String(comm || "");
  if (c.includes("/claude/versions/")) return true;
  return AGENT_NAMES.has(path.basename(c));
}

/** `lsof -Fn` output ("p<pid>" / "fcwd" / "n<path>") to Map<pid, cwd>. */
export function parseLsofCwds(stdout) {
  const map = new Map();
  let pid = null;
  for (const line of String(stdout || "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null && !map.has(pid)) map.set(pid, line.slice(1));
  }
  return map;
}

/** Equal to the folder or inside it, but not inside `<folder>/.claude/worktrees/`. */
export function isInsideFolder(cwd, folder) {
  if (!cwd || !folder) return false;
  const base = folder.endsWith("/") ? folder.slice(0, -1) : folder;
  if (cwd === base) return true;
  if (!cwd.startsWith(base + "/")) return false;
  return !(cwd + "/").startsWith(base + "/.claude/worktrees/");
}

/**
 * @param {string} folder
 * @param {{ platform: string, selfPid: number,
 *   runPs: () => { stdout?: string, error?: unknown, status?: number | null },
 *   runLsof: (pids: number[]) => { stdout?: string, error?: unknown, status?: number | null },
 *   realpath: (p: string) => string }} deps
 * @returns {{ count: number | null, reason: "ok" | "unsupported-platform" | "ps-failed" | "lsof-failed" }}
 */
export function countAgentSessionsInFolder(folder, { platform, selfPid, runPs, runLsof, realpath }) {
  if (platform !== "darwin" && platform !== "linux") return { count: null, reason: "unsupported-platform" };
  const real = (p) => {
    try { return realpath(p); } catch { return p; }
  };
  let ps;
  try { ps = runPs(); } catch { return { count: null, reason: "ps-failed" }; }
  if (!ps || ps.error || typeof ps.stdout !== "string" || ps.stdout.trim() === "") return { count: null, reason: "ps-failed" };
  const pids = parsePsList(ps.stdout)
    .filter((p) => isAgentCommand(p.comm) && p.pid !== selfPid)
    .map((p) => p.pid);
  if (pids.length === 0) return { count: 0, reason: "ok" };
  let lsof;
  try { lsof = runLsof(pids); } catch { return { count: null, reason: "lsof-failed" }; }
  // lsof exits 1 when some pids vanished; only a spawn error or empty output is a failure.
  if (!lsof || lsof.error || typeof lsof.stdout !== "string" || lsof.stdout.trim() === "") {
    return { count: null, reason: "lsof-failed" };
  }
  const realFolder = real(folder);
  let count = 0;
  for (const cwd of parseLsofCwds(lsof.stdout).values()) {
    if (isInsideFolder(real(cwd), realFolder)) count++;
  }
  return { count, reason: "ok" };
}

/**
 * Should this fresh launch get `--worktree`? A null `localPeers` (failed scan)
 * adds nothing, so the result is exactly today's rule.
 * @param {{ requested: boolean, isolateHere: boolean, localPeers: number | null, explicitCmd: boolean }} a
 */
export function decideWorktree({ requested, isolateHere, localPeers, explicitCmd }) {
  if (explicitCmd) return false;
  return (requested && isolateHere) || (localPeers ?? 0) > 0;
}
