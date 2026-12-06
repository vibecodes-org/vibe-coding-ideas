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

/** Any session folder name (a prefix plus the 6-character random part), whoever's it is. */
const OTHER_FOLDER = /vibecodes-agy-[A-Za-z0-9]{6}/g;

/**
 * @param {{ dir: string, marker: string, sinceMs: number, fs?: typeof fs }} opts
 *   `marker` is the session folder's own name; `sinceMs` is when the session started.
 * @returns {{ find: () => string | null }}
 */
export function createAgyConversationFinder({ dir, marker, sinceMs, fs: f = fs }) {
  /** Per file: last stamp read and what it said, keyed by name; re-read only when the file changes. */
  const checked = new Map();
  // Without the leading dot, so the folder is matched wherever it sits (older
  // versions put it in .git/, without the dot).
  const ours = marker ? marker.replace(/^\./, "") : "";
  const needle = ours ? Buffer.from(ours) : null;

  /** @param {string} file */
  function readIfPresent(file) {
    try { return f.readFileSync(file); } catch { return null; }
  }

  /** What one conversation file says about session folders: does it name ours, and does it name any other? */
  function inspect(file, wal) {
    let mentionsOurs = false;
    let mentionsOther = false;
    for (const buf of [readIfPresent(file), readIfPresent(wal)]) {
      if (!buf) continue;
      if (buf.includes(needle)) mentionsOurs = true;
      for (const m of buf.toString("latin1").matchAll(OTHER_FOLDER)) {
        if (m[0] !== ours) mentionsOther = true;
      }
    }
    return { mentionsOurs, mentionsOther };
  }

  return {
    /**
     * The id only when it is certain: exactly one file names our folder, and
     * that file names no other session's folder. Anything else (another
     * session that lists the project's hidden folders, a helper agent given a
     * path inside ours, two matches) gives null, so the row stays id-less
     * rather than reopening the wrong conversation.
     */
    find() {
      if (!needle) return null;
      let names;
      try { names = f.readdirSync(dir); } catch { return null; }
      /** @type {string[]} */
      const hits = [];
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
          let walMtime = 0;
          try { const w = f.statSync(wal); walStamp = `${w.mtimeMs}:${w.size}`; walMtime = w.mtimeMs; } catch { /* no wal file */ }
          if (Math.max(st.mtimeMs, walMtime) < sinceMs - SLACK_MS) continue;
          stamp = `${st.mtimeMs}:${st.size}:${walStamp}`;
        } catch { continue; }
        let seen = checked.get(name);
        if (!seen || seen.stamp !== stamp) {
          seen = { stamp, ...inspect(file, wal) };
          checked.set(name, seen);
        }
        if (seen.mentionsOurs) {
          if (seen.mentionsOther) return null;
          hits.push(id);
        }
      }
      return hits.length === 1 ? hits[0] : null;
    },
  };
}
