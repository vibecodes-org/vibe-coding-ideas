// What one session's bridge does about its copy of the project (card 1187):
// make it (Codex, Antigravity), record it (Claude, which makes its own), go
// back into it on reopen, and note when the session stopped using it.
// The copy and its record are session-copy.js; nothing here removes anything.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { claudeConfigDir, createSessionLog } from "./helper-copies.js";
import {
  addConversationId,
  createCopyStore,
  createGitRunner,
  createSessionCopy,
  findCopyForConversation,
  processStartedAt,
  recordExistingCopy,
  restoreSessionCopy,
} from "./session-copy.js";

/** How often, and for how long, to look for the folder Claude is making. */
export const CLAUDE_COPY_LOOK_MS = 2000;
export const CLAUDE_COPY_LIMIT_MS = 5 * 60 * 1000;
const FIRST_LINE_LIMIT = 1024 * 1024;

/**
 * @param {{ agent: string, id: string, env?: NodeJS.ProcessEnv, homedir?: string,
 *   pid?: number, log?: (level: string, msg: string, extra?: object) => void,
 *   lookMs?: number }} opts  `id` names a copy made by this session
 */
export function createSessionCopies({ agent, id, env = process.env, homedir = os.homedir(), pid = process.pid, log = () => {}, lookMs = CLAUDE_COPY_LOOK_MS }) {
  const store = createCopyStore({ homedir });
  const git = createGitRunner({ env });
  const sessions = createSessionLog(store);
  const deps = { git, store, holderPid: pid, env };
  /** The record this session is using, once it has one. */
  let copyId = null;
  let lastConversation = null;
  let looking = null;
  let lookingFor = null;
  let stopped = false;

  const quietly = (what, fn) => {
    try {
      return fn();
    } catch (e) {
      log("warn", what, { err: String(e?.message || e) });
      return null;
    }
  };

  function remember() {
    if (copyId && lastConversation) quietly("couldn't note the conversation on its copy", () => addConversationId(store, copyId, lastConversation));
  }

  function stopLooking() {
    if (looking) clearTimeout(looking);
    looking = null;
  }

  /** One look for Claude's copy; true once it is recorded. */
  async function lookOnce() {
    if (!lookingFor || copyId) return !!copyId;
    try {
      if (await recordExistingCopy(lookingFor, deps)) {
        copyId = lookingFor.id;
        remember();
        return true;
      }
    } catch (e) {
      log("warn", "couldn't record this session's copy", { err: String(e?.message || e) });
    }
    return false;
  }

  return {
    get copyId() {
      return copyId;
    },

    /** Make this session's own copy. */
    async make(project) {
      try {
        const made = await createSessionCopy({ project, id, agent }, deps);
        if (made.ok) {
          copyId = id;
          remember();
        }
        return made;
      } catch (e) {
        log("warn", "couldn't make a copy", { err: String(e?.message || e) });
        return { ok: false, reason: "copy-failed" };
      }
    },

    /**
     * The copy a conversation ran in, set up again if it has gone.
     * "none": it never had one. "gone": it had one that couldn't be brought back.
     * @returns {Promise<{ kind: "none" } | { kind: "gone" }
     *   | { kind: "ready", runDir: string, copyRoot: string, restored: boolean, lost: boolean }>}
     */
    async reopen({ conversationId, project }) {
      let record = null;
      try {
        record = await findCopyForConversation({ agent, conversationId, project }, deps);
        if (!record) return { kind: "none" };
        const restored = await restoreSessionCopy(record.id, deps);
        if (!restored.ok) return { kind: "gone" };
        copyId = record.id;
        return { kind: "ready", runDir: restored.runDir, copyRoot: restored.copyRoot, restored: restored.restored, lost: restored.lost };
      } catch (e) {
        log("warn", "couldn't reopen the session's copy", { err: String(e?.message || e) });
        return record ? { kind: "gone" } : { kind: "none" };
      }
    },

    /** Claude makes its own copy as it starts (`--worktree <sessionId>`): record it once it exists. */
    watchClaudeCopy(project, sessionId) {
      lookingFor = { project, id: sessionId, agent };
      const until = Date.now() + CLAUDE_COPY_LIMIT_MS;
      const look = async () => {
        looking = null;
        if (stopped || (await lookOnce()) || stopped || Date.now() > until) return;
        looking = setTimeout(look, lookMs);
        looking.unref?.();
      };
      looking = setTimeout(look, lookMs);
      looking.unref?.();
    },

    /** Note a Claude conversation started here, so its helper copies can be tidied later. */
    noteClaude({ sessionId, project }) {
      quietly("couldn't note this Claude session", () =>
        sessions.note({ sessionId, project, configDir: claudeConfigDir(env, homedir), holder: { pid, started: processStartedAt(pid) } }),
      );
    },

    /** The conversation now running in this session. */
    seen(conversationId) {
      if (!conversationId || conversationId === lastConversation) return;
      lastConversation = conversationId;
      remember();
    },

    /**
     * The session is ending. Notes when the copy was last used; removal is the
     * helper's job, once this process has gone.
     * @param {{ codexHome?: string | null }} [opts]
     */
    async ended({ codexHome = null } = {}) {
      stopped = true;
      stopLooking();
      if (!copyId) await lookOnce();
      if (!copyId) return;
      if (agent === "codex" && !lastConversation && codexHome) {
        const record = store.read(copyId);
        const found = record && !record.conversationIds?.length ? findCodexConversationIn(record.runDir, codexHome) : null;
        if (found) lastConversation = found;
        remember();
      }
      quietly("couldn't note when the copy was last used", () => store.update(copyId, (rec) => ({ ...rec, lastUsedAt: store.now() })));
    },
  };
}

/**
 * Whether Antigravity already trusts exactly this folder (its settings are only
 * ever read). Unreadable or not listed: no, so it asks as it normally would.
 */
export function antigravityTrusts(folder, homedir = os.homedir()) {
  try {
    const listed = JSON.parse(fs.readFileSync(path.join(homedir, ".gemini", "antigravity-cli", "settings.json"), "utf8"))?.trustedWorkspaces;
    return Array.isArray(listed) && listed.includes(folder);
  } catch {
    return false;
  }
}

function firstLine(file) {
  const fd = fs.openSync(file, "r");
  try {
    const chunks = [];
    const buf = Buffer.alloc(64 * 1024);
    let size = 0;
    while (size < FIRST_LINE_LIMIT) {
      const n = fs.readSync(fd, buf, 0, buf.length, size);
      if (!n) break;
      const nl = buf.subarray(0, n).indexOf(10);
      chunks.push(Buffer.from(buf.subarray(0, nl === -1 ? n : nl)));
      if (nl !== -1) break;
      size += n;
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The Codex conversation that ran in exactly `runDir`, from today's and
 * yesterday's session files: for a session whose hooks never named it. Null
 * unless exactly one matches.
 */
export function findCodexConversationIn(runDir, codexHome, now = Date.now()) {
  const found = new Set();
  for (const at of [now, now - 24 * 60 * 60 * 1000]) {
    const day = new Date(at);
    const two = (n) => String(n).padStart(2, "0");
    const dir = path.join(codexHome, "sessions", String(day.getFullYear()), two(day.getMonth() + 1), two(day.getDate()));
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const meta = JSON.parse(firstLine(path.join(dir, name)));
        // A helper's conversation has an object here, naming its parent.
        if (meta?.type !== "session_meta" || typeof meta.payload?.source !== "string") continue;
        if (meta.payload.cwd === runDir && meta.payload.id) found.add(meta.payload.id);
      } catch {
        /* half-written or not a session file */
      }
    }
  }
  return found.size === 1 ? [...found][0] : null;
}
