// The private file that holds a desktop-Codex starting prompt (card e19e0788,
// stage 2). The helper writes it (folder 0700, file 0600) so the launch
// script never has to; codex's command line carries only a pointer to it.
// Pure of Electron: fs and the temp folder are passed in so it is unit-tested.
// Imports nothing from ../shared (this file ships inside app.asar).

import nodeFs from "node:fs";
import nodePath from "node:path";

/** Prefix of the private folders; the startup sweep matches on it. */
export const PROMPT_DIR_PREFIX = "vibecodes-codex-prompt-";
/** How long a prompt file lives after the window is opened. */
export const PROMPT_FILE_LIFETIME_MS = 10 * 60 * 1000;
/** Startup sweep removes folders older than this. */
export const PROMPT_DIR_STALE_MS = 60 * 60 * 1000;

/**
 * Write the prompt to a fresh private folder.
 * @param {{ tmpDir: string, prompt: string, fs?: typeof nodeFs, path?: typeof nodePath }} p
 * @returns {{ dir: string, file: string }}
 */
export function writePromptFile({ tmpDir, prompt, fs = nodeFs, path = nodePath }) {
  const dir = fs.mkdtempSync(path.join(tmpDir, PROMPT_DIR_PREFIX)); // mode 0700
  try {
    fs.chmodSync(dir, 0o700);
    const file = path.join(dir, "start-prompt.md");
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return { dir, file };
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    throw e;
  }
}

/** Remove one prompt folder; never throws. */
export function removePromptDir(dir, fs = nodeFs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ }
}

/**
 * Startup sweep: remove prompt folders older than `staleMs`.
 * @returns {number} how many were removed
 */
export function sweepPromptDirs({ tmpDir, now = Date.now(), staleMs = PROMPT_DIR_STALE_MS, fs = nodeFs, path = nodePath }) {
  let removed = 0;
  for (const name of fs.readdirSync(tmpDir)) {
    if (!name.startsWith(PROMPT_DIR_PREFIX)) continue;
    const p = path.join(tmpDir, name);
    try {
      if (fs.statSync(p).mtimeMs < now - staleMs) {
        fs.rmSync(p, { recursive: true, force: true });
        removed++;
      }
    } catch { /* already gone, or a permissions race */ }
  }
  return removed;
}
