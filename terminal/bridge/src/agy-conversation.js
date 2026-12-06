// Which Antigravity conversation is this session? (card 377f98b6)
//
// Antigravity keeps each conversation as ~/.gemini/antigravity-cli/conversations/<uuid>.db
// and reopens one exactly with `agy --conversation <uuid>`. It never tells the
// bridge the id, so the bridge finds it: every session gets its own private
// folder (.vibecodes-agy-<random>, see agy-session-folder.js) that Antigravity
// is told about, and the conversation file records that folder's name. The
// file that names OUR folder is OUR conversation. Checked on a live install:
// every recent conversation file contained its own session folder's name, and
// no two sessions share one, so several sessions running at once cannot be
// mixed up (watching for "the newest new file" would mix them up).
//
// Read-only: only reads the conversation files, never writes or touches
// anything else under ~/.gemini.

import fs from "node:fs";
import path from "node:path";
import { sanitizeConversationId } from "../../shared/control-frames.mjs";

/** @param {string} homedir */
export function agyConversationsDir(homedir) {
  return path.join(homedir, ".gemini", "antigravity-cli", "conversations");
}

/** Files older than the session start by more than this can't be ours (clock/rounding slack). */
const SLACK_MS = 2000;

/**
 * @param {{ dir: string, marker: string, sinceMs: number, fs?: typeof fs }} opts
 *   `marker` is the session folder's own name; `sinceMs` is when the session started.
 * @returns {{ find: () => string | null }}
 */
export function createAgyConversationFinder({ dir, marker, sinceMs, fs: f = fs }) {
  /** Files already read without a match, keyed by name; re-read only when they change. */
  const checked = new Map();
  // Without the leading dot, so the folder is matched wherever it sits (older
  // versions put it in .git/, without the dot).
  const needle = marker && marker.replace(/^\./, "") ? Buffer.from(marker.replace(/^\./, "")) : null;

  /** @param {string} file */
  function readIfPresent(file) {
    try { return f.readFileSync(file); } catch { return null; }
  }

  return {
    find() {
      if (!needle) return null;
      let names;
      try { names = f.readdirSync(dir); } catch { return null; }
      for (const name of names) {
        if (!name.endsWith(".db")) continue;
        const id = sanitizeConversationId(name.slice(0, -3));
        if (!id) continue;
        const file = path.join(dir, name);
        const wal = `${file}-wal`;
        let stamp;
        try {
          const st = f.statSync(file);
          let walStamp = "";
          try { const w = f.statSync(wal); walStamp = `${w.mtimeMs}:${w.size}`; } catch { /* no wal file */ }
          if (Math.max(st.mtimeMs, walStamp ? f.statSync(wal).mtimeMs : 0) < sinceMs - SLACK_MS) continue;
          stamp = `${st.mtimeMs}:${st.size}:${walStamp}`;
        } catch { continue; }
        if (checked.get(name) === stamp) continue;
        const main = readIfPresent(file);
        const side = readIfPresent(wal);
        if ((main && main.includes(needle)) || (side && side.includes(needle))) return id;
        checked.set(name, stamp);
      }
      return null;
    },
  };
}
