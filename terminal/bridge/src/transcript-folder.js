// Find the folder a Claude conversation actually ran in, from Claude's own
// transcript store (Nick, 26 Oct 2026, card 5e654dd1).
//
// A session that never recorded its project folder used to have nothing to
// resume into, so Reconnect/Resume quietly started a brand-new conversation.
// Claude keeps every conversation as `<config>/projects/<folder-key>/<id>.jsonl`
// (config = $CLAUDE_CONFIG_DIR, else ~/.claude), and each transcript line
// carries the `cwd` it ran in. So given the conversation id the helper can
// find the real folder itself and `claude --resume <id>` there.
//
// Pure apart from the injected `fs` (sync calls only), `env` and `homedir`.
// Reads one file per project folder that has the id, a chunk at a time, only
// until its first `cwd`. Claude writes `cwd` AFTER the message on the same line,
// so a pasted picture or a very long first message can push it megabytes down
// (card 00a803b6: a fixed 256 KB head missed it, and the conversation reopened
// blank). So nothing but the strings that matter is ever held in memory.

import path from "node:path";

/** Most bytes looked through for the first `cwd`. Big enough for a first message
 *  full of pictures, small enough to take a fraction of a second. */
export const TRANSCRIPT_SCAN_LIMIT = 64 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
/** Longest key or value worth keeping: a folder path is far shorter. */
const KEEP_BYTES = 16 * 1024;

/** Claude's per-user config folder. */
export function claudeConfigDir({ env, homedir }) {
  const fromEnv = typeof env?.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR.trim() : "";
  return fromEnv || path.join(homedir, ".claude");
}

/**
 * The `cwd` of the first transcript line that has one, or null. Only the line's
 * own `cwd` counts, never one inside the message. Each line is one JSON object,
 * and a real line break never falls inside one, so a bad line can't spoil the next.
 * @param {(buf: Buffer, position: number) => number} read fills `buf` from `position`, returns how many bytes it got
 * @returns {string | null}
 */
export function firstCwdInTranscript(read) {
  const buf = Buffer.alloc(CHUNK_BYTES);
  let depth, inString, escaped, isKey, key, kept;
  const startLine = () => {
    depth = 0;
    inString = escaped = isKey = false;
    key = null;
    kept = null; // the bytes of the string being read, when it is one of the line's own
  };
  startLine();
  for (let at = 0; at < TRANSCRIPT_SCAN_LIMIT; ) {
    const n = read(buf, at);
    if (!n) break;
    at += n;
    for (let i = 0; i < n; i++) {
      const c = buf[i];
      if (c === 0x0a) startLine();
      else if (inString) {
        if (!escaped && c === 0x22 /* " */) {
          inString = false;
          if (!kept) continue;
          const text = parseString(kept);
          kept = null;
          if (isKey) key = text;
          else if (key === "cwd" && text?.trim()) return text.trim();
        } else {
          escaped = !escaped && c === 0x5c; /* \ */
          if (kept && kept.push(c) > KEEP_BYTES) kept = null;
        }
      } else if (c === 0x22) {
        inString = true;
        kept = depth === 1 && (isKey || key === "cwd") ? [] : null;
      } else if (c === 0x7b /* { */ || c === 0x5b /* [ */) {
        if (++depth === 1) isKey = c === 0x7b;
      } else if (c === 0x7d /* } */ || c === 0x5d /* ] */) depth--;
      else if (depth === 1 && c === 0x3a /* : */) isKey = false;
      else if (depth === 1 && c === 0x2c /* , */) {
        isKey = true;
        key = null;
      }
    }
  }
  return null;
}

/** @param {number[]} bytes what was between the quotes @returns {string | null} */
function parseString(bytes) {
  try {
    return JSON.parse(`"${Buffer.from(bytes).toString("utf8")}"`);
  } catch {
    return null;
  }
}

/**
 * The folder the conversation `id` ran in on this Mac, or null when no
 * transcript for it exists (or none names a folder). `id` must already be a
 * validated UUID (sanitizeConversationId), so it can't climb out of the folder.
 * @param {{ id: string, fs: any, env: Record<string, string | undefined>, homedir: string }} args
 * @returns {string | null}
 */
export function findConversationFolder({ id, fs, env, homedir }) {
  if (!id || !/^[0-9a-fA-F-]{36}$/.test(id)) return null;
  const projects = path.join(claudeConfigDir({ env, homedir }), "projects");
  let keys;
  try {
    keys = fs.readdirSync(projects);
  } catch {
    return null;
  }
  for (const key of keys) {
    const file = path.join(projects, key, `${id}.jsonl`);
    let fd;
    try {
      fd = fs.openSync(file, "r");
      const open = fd;
      const cwd = firstCwdInTranscript((buf, at) => fs.readSync(open, buf, 0, buf.length, at));
      if (cwd) return cwd;
    } catch {
      /* not in this project folder */
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
    }
  }
  return null;
}
