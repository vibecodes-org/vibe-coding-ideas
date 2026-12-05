// Launch files kept off the command line (card 9b5336c1, stage 2).
//
// `ps` shows every account the full command line of every process, and
// `pkill -f` matches against it. So anything readable or secret (the peer
// hook's secret URL, the same-Mac messaging note, a big board's agent prompts)
// travels as a file instead: owner-only (0600) inside an owner-only (0700)
// folder made fresh for this session, removed when the session ends. Contents
// are never logged.
//
// The folder is outside the project and ~/.codex / ~/.claude. A SIGKILLed
// bridge leaves it to the OS temp cleaner.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * @param {{ fs?: typeof fs, os?: typeof os, path?: typeof path }} [deps]
 */
export function createPrivateFiles(deps = {}) {
  const { fs: f = fs, os: o = os, path: p = path } = deps;
  /** @type {string | null} */
  let dir = null;
  /** Where to make the folder instead of the system temp folder (Antigravity only, card 1107). */
  /** @type {{ parent: string, prefix: string } | null} */
  let base = null;

  /** The session's private folder, made on first use (mkdtemp is mode 0700). */
  function ensureDir() {
    if (!dir) {
      dir = base ? f.mkdtempSync(p.join(base.parent, base.prefix)) : f.mkdtempSync(p.join(o.tmpdir(), "vibecodes-agents-"));
      try { f.chmodSync(dir, 0o700); } catch { /* not supported on Windows */ }
    }
    return dir;
  }

  return {
    /**
     * Make the session folder under `parent` (named `prefix` + random) instead
     * of the system temp folder. Anything already written is carried over and
     * the old folder removed. Throws, leaving the old folder in place, when the
     * new one can't be made.
     * @param {{ parent: string, prefix: string }} where
     */
    relocate(where) {
      const old = dir;
      const oldBase = base;
      base = where;
      dir = null;
      try {
        const next = ensureDir();
        if (old) f.cpSync(old, next, { recursive: true });
      } catch (e) {
        if (dir && dir !== old) { try { f.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
        base = oldBase;
        dir = old;
        throw e;
      }
      if (old) { try { f.rmSync(old, { recursive: true, force: true }); } catch { /* ignore */ } }
    },
    /**
     * Write one file (mode 0600) and return its absolute path.
     * @param {string} fileName a plain file name, no folders
     * @param {string} text
     */
    write(fileName, text) {
      if (fileName !== p.basename(fileName) || fileName === "" || fileName === "..") {
        throw new Error("private file name must be a plain file name");
      }
      const filePath = p.join(ensureDir(), fileName);
      f.writeFileSync(filePath, text, { mode: 0o600 });
      try { f.chmodSync(filePath, 0o600); } catch { /* not supported on Windows */ }
      return filePath;
    },
    /**
     * Write a file under a relative sub-folder of the session folder (used for
     * Antigravity's `.agents/agents/<name>.md`). No `..`, no absolute paths.
     * @param {string} relPath e.g. ".agents/agents/reviewer.md"
     * @param {string} text
     */
    writeNested(relPath, text) {
      const parts = relPath.split("/");
      if (!parts.length || parts.some((x) => x === "" || x === "." || x === ".." || x !== p.basename(x))) {
        throw new Error("private nested path must be plain relative folders");
      }
      const filePath = p.join(ensureDir(), ...parts);
      f.mkdirSync(p.dirname(filePath), { recursive: true, mode: 0o700 });
      f.writeFileSync(filePath, text, { mode: 0o600 });
      try { f.chmodSync(filePath, 0o600); } catch { /* not supported on Windows */ }
      return filePath;
    },
    /** Where a file of this name would live (makes the folder). */
    pathFor(/** @type {string} */ fileName) {
      return p.join(ensureDir(), fileName);
    },
    /** Delete the folder and everything in it. Safe to call twice. */
    remove() {
      if (!dir) return;
      try { f.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      dir = null;
    },
    /** For tests. */
    get dir() {
      return dir;
    },
  };
}
