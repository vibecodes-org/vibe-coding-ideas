// Codex Remote Control (card 1187). Only one `codex app-server` per Mac can be
// reached from the phone, so VibeCodes runs exactly one and every Codex session
// with Remote Control on joins it, each through its own pass-through
// (codex-passthrough.js). With Remote Control off, Codex starts as it always
// has and none of this is used.
//
// The server listens on a socket only this Mac account can reach, is started
// with remote control OFF, and has it switched on once the sessions are
// attached, so the phone can't reach a conversation before its settings are on
// it. Never `codex remote-control` or anything that changes ~/.codex, and the
// phone code is handed back to the caller without ever being logged.
//
// A record next to the socket lists every Codex session VibeCodes is running,
// with Remote Control on or off. Ending one stops its work and archives the
// conversations it started, as a stopped Claude session can't be carried on from
// the phone either; reopening it from VibeCodes brings them back. The server
// refuses to open, copy or message an archived one, but any app connected to it
// can still read it or unarchive it (tried on 0.180.0). A conversation
// started in Terminal is never archived. A phone can open any conversation that
// isn't archived, so what a killed bridge left behind is finished by sweep() (run
// by a small watcher of its own, codex-watch.js, and by the helper), and a
// conversation that couldn't be archived stays listed in the record until it has
// been. A session with Remote Control off (`track`) never starts the server.

import { execFile, execFileSync, spawn as spawnProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

import { isHolderAlive, processStartedAt, takeFileLock } from "./session-copy.js";

// A unix socket's path is limited to 104 bytes on macOS.
export const CODEX_SOCKET_PATH_MAX = 100;
// Room for a pass-through socket name in the same folder.
const PASSTHROUGH_NAME_ROOM = "p99999-ffffffff.sock";
const SOCKET_WAIT_MS = 10_000;
const CALL_TIMEOUT_MS = 5_000;
const CONNECT_WAIT_MS = 8_000;
const ATTACH_WAIT_MS = 10_000;
const LOCK_WAIT_MS = 20_000;
const STOP_TERM_WAIT_MS = 3_000;
const STOP_KILL_WAIT_MS = 1_000;
const UNARCHIVE_TIMEOUT_MS = 15_000;
const ARCHIVE_TIMEOUT_MS = 15_000;
// A conversation made this long before the session's record still counts as its own.
const MADE_SLACK_MS = 1_000;
const CONVERSATION_ID = /^[0-9a-f-]{36}$/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function codexServerDir(homedir = os.homedir()) {
  return path.join(homedir, ".vibecodes", "s");
}

const codexHome = (env, homedir) => env.CODEX_HOME?.trim() || path.join(homedir, ".codex");

/** Codex's own settings file, read only. Null when there is none. */
export function readCodexConfig(env = process.env, homedir = os.homedir()) {
  try {
    return fs.readFileSync(path.join(codexHome(env, homedir), "config.toml"), "utf8");
  } catch {
    return null;
  }
}

/**
 * The model and effort a conversation last ran on, from Codex's own record of
 * it. A screen joined to the shared server resumes without naming a model, and
 * the server would then use the default instead. Null when there is no record.
 * @returns {{ model: string, effort: string | null } | null}
 */
export function lastCodexModel(threadId, env = process.env, homedir = os.homedir()) {
  if (!/^[0-9a-f-]{36}$/i.test(String(threadId))) return null;
  const home = codexHome(env, homedir);
  for (const folder of ["sessions", "archived_sessions"]) {
    let name;
    try {
      name = fs.readdirSync(path.join(home, folder), { recursive: true }).find((f) => String(f).endsWith(`-${threadId}.jsonl`));
    } catch {
      continue;
    }
    if (!name) continue;
    let lines;
    try {
      lines = fs.readFileSync(path.join(home, folder, String(name)), "utf8").split("\n");
    } catch {
      return null;
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"turn_context"')) continue;
      try {
        const entry = JSON.parse(lines[i]);
        if (entry.type === "turn_context" && typeof entry.payload?.model === "string") {
          return { model: entry.payload.model, effort: typeof entry.payload.effort === "string" ? entry.payload.effort : null };
        }
      } catch {
        /* a half-written line: look further back */
      }
    }
    return null;
  }
  return null;
}

/** When a conversation was made: its id is a UUIDv7, which says. Null for any other id. */
export function codexCreatedAt(threadId) {
  const m = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(String(threadId));
  return m ? parseInt(m[1] + m[2], 16) : null;
}

/** The folder on PATH that `command` is run from, or null. */
function commandFolder(command, env) {
  if (path.isAbsolute(command)) return null;
  for (const folder of String(env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    try {
      fs.accessSync(path.join(folder, command), fs.constants.X_OK);
      return folder;
    } catch {
      /* not here */
    }
  }
  return null;
}

const savedIn = (folder, threadId, env, homedir) => {
  if (!CONVERSATION_ID.test(String(threadId))) return false;
  try {
    return fs.readdirSync(path.join(codexHome(env, homedir), folder), { recursive: true }).some((f) => String(f).endsWith(`-${threadId}.jsonl`));
  } catch {
    return false;
  }
};

/** Whether Codex has this conversation put away (a stopped Remote Control session does that). */
export function codexArchived(threadId, env = process.env, homedir = os.homedir()) {
  return savedIn("archived_sessions", threadId, env, homedir);
}

/** Bring an archived conversation back with Codex's own command, so it can be resumed by itself. */
export function unarchiveCodexConversation(threadId, { env = process.env, command = "codex", run = execFile } = {}) {
  return new Promise((resolve) => {
    run(command, ["-c", "check_for_update_on_startup=false", "unarchive", threadId], { env, timeout: UNARCHIVE_TIMEOUT_MS }, (error) => resolve(!error));
  });
}

/** The folders Codex's settings mark as trusted. */
export function trustedCodexFolders(configText) {
  const trusted = new Set();
  let folder = null;
  for (const raw of String(configText ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      folder = null;
      const m = line.match(/^\[projects\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\]\s*(?:#.*)?$/);
      if (m?.[2] !== undefined) folder = m[2];
      else if (m) {
        try {
          folder = JSON.parse(`"${m[1]}"`);
        } catch {
          folder = null;
        }
      }
    } else if (folder !== null && /^trust_level\s*=\s*(["'])trusted\1\s*(?:#.*)?$/.test(line)) {
      trusted.add(folder);
    }
  }
  return trusted;
}

/**
 * The folders to treat as trusted for this session: its project folder and its
 * copy, but only when Codex already trusts one of them. Otherwise none, and
 * Codex asks as it normally does.
 * @param {{ configText: string | null, folders: Array<string | null | undefined> }} p
 * @returns {string[]}
 */
export function codexSessionTrust({ configText, folders }) {
  const mine = [...new Set(folders.filter(Boolean))];
  const trusted = trustedCodexFolders(configText);
  return mine.some((f) => trusted.has(f)) ? mine : [];
}

/** The screen's arguments: the usual Codex ones, pointed at this session's pass-through. */
export function codexScreenArgs({ cmdArgs, socket, runDir, flags = [], prompt = "" }) {
  // `resume <id>` / `resume --last` come first; the rest may follow in any order.
  return [...cmdArgs, "--remote", `unix://${socket}`, "-C", runDir, ...flags, ...(prompt ? [prompt] : [])];
}

/** The server's environment: nothing that belongs to the session that happens to start it. */
export function codexServerEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => key === "CODEX_HOME" || !/^(VIBECODES|CLAUDE|BRIDGE_|TERMINAL_|CODEX_)/.test(key)));
}

/** One request/answer channel to the server, already greeted. */
export function connectCodex(socket, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws+unix://${socket}:/`, { perMessageDeflate: false, handshakeTimeout: timeoutMs, maxPayload: 256 * 1024 * 1024 });
    const pending = new Map();
    let n = 0;
    const settle = (id, answer) => {
      const waiting = pending.get(id);
      if (!waiting) return;
      pending.delete(id);
      clearTimeout(waiting.timer);
      waiting.resolve(answer);
    };
    ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg && msg.method === undefined && msg.id !== undefined) settle(msg.id, msg);
    });
    ws.on("close", () => {
      for (const id of [...pending.keys()]) settle(id, { error: { message: "closed" } });
    });
    ws.on("error", (e) => reject(e));
    ws.once("open", async () => {
      const link = {
        call(method, params) {
          if (ws.readyState !== WebSocket.OPEN) return Promise.resolve({ error: { message: "closed" } });
          return new Promise((done) => {
            const id = ++n;
            const timer = setTimeout(() => settle(id, { error: { message: "timed out" } }), timeoutMs);
            pending.set(id, { resolve: done, timer });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          try {
            ws.terminate();
          } catch {
            /* already closed */
          }
        },
      };
      const hello = await link.call("initialize", {
        clientInfo: { name: "vibecodes-bridge", title: "VibeCodes", version: "1" },
        capabilities: { experimentalApi: true },
      });
      if (hello.error) {
        link.close();
        reject(new Error(hello.error.message));
        return;
      }
      ws.send(JSON.stringify({ method: "initialized" }));
      resolve(link);
    });
  });
}

/**
 * Stop a session's conversations: interrupt what is running, then archive, the
 * helper agents' conversations included. `interruptOnly` are stopped but left
 * in Codex's list. Returns those that couldn't be archived.
 */
export async function stopCodexThreads(link, threadIds, interruptOnly = []) {
  const withHelpers = async (ids) => {
    const all = new Set(ids);
    for (const id of ids) {
      const helpers = await link.call("thread/list", { ancestorThreadId: id, sourceKinds: ["subAgentThreadSpawn"], limit: 100, useStateDbOnly: true });
      for (const thread of helpers.result?.data ?? []) if (thread?.id) all.add(thread.id);
    }
    return all;
  };
  const archive = await withHelpers(threadIds);
  const leave = await withHelpers(interruptOnly);
  // Interrupt everything first, so no conversation hands work to another.
  for (const id of new Set([...archive, ...leave])) {
    const turns = await link.call("thread/turns/list", { threadId: id, limit: 1 });
    const turn = turns.result?.data?.[0];
    if (turn?.status === "inProgress") await link.call("turn/interrupt", { threadId: id, turnId: turn.id });
  }
  const failed = [];
  // Helpers before their parents: archiving a parent may take them with it.
  for (const id of [...archive].filter((id) => !leave.has(id)).reverse()) {
    const archived = await link.call("thread/archive", { threadId: id });
    if (archived.error) failed.push(id);
  }
  return failed;
}

/** Signal the server and whatever it started (it leads its own process group). */
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

function commandOf(pid) {
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** Start the watcher that finishes what a killed bridge leaves. Returns its pid and start time. */
export function spawnCodexWatcher(dir, { env = process.env, command = "codex" } = {}) {
  const child = spawnProcess(process.execPath, [fileURLToPath(new URL("./codex-watch.js", import.meta.url)), dir, command], {
    cwd: os.homedir(),
    // ELECTRON_RUN_AS_NODE: inside the Mac app, "node" is the app itself.
    env: { ...codexServerEnv(env), ELECTRON_RUN_AS_NODE: "1" },
    stdio: "ignore",
    detached: true,
  });
  child.on("error", () => {});
  child.unref();
  return child.pid ? { pid: child.pid, started: processStartedAt(child.pid) } : null;
}

/**
 * The one server for this Mac and the record of every bridge's Codex session.
 * All changes to the record happen under a lock.
 *
 * @param {{ dir?: string, env?: NodeJS.ProcessEnv, command?: string, spawn?: typeof spawnProcess,
 *           startedAt?: typeof processStartedAt, socketWaitMs?: number, connectWaitMs?: number,
 *           attachWaitMs?: number, watch?: typeof spawnCodexWatcher | null,
 *           log?: (level: string, msg: string, data?: object) => void }} [p]
 */
export function createSharedCodexServer({
  dir = codexServerDir(),
  env = process.env,
  command = "codex",
  spawn = spawnProcess,
  startedAt = processStartedAt,
  socketWaitMs = SOCKET_WAIT_MS,
  connectWaitMs = CONNECT_WAIT_MS,
  attachWaitMs = ATTACH_WAIT_MS,
  watch = spawnCodexWatcher,
  log = () => {},
} = {}) {
  const socket = path.join(dir, "codex.sock");
  const recordFile = path.join(dir, "codex.json");

  const list = (value) => (Array.isArray(value) ? value : []);
  const read = () => {
    try {
      const record = JSON.parse(fs.readFileSync(recordFile, "utf8"));
      return { server: record.server ?? null, users: list(record.users), pending: list(record.pending), watcher: record.watcher ?? null, bin: record.bin ?? null };
    } catch {
      return { server: null, users: [], pending: [], watcher: null, bin: null };
    }
  };
  const write = (record) => {
    const tmp = `${recordFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(tmp, recordFile);
  };
  const locked = async (fn) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const release = await takeFileLock(path.join(dir, "codex.lock"), { waitMs: LOCK_WAIT_MS });
    if (!release) throw new Error("the Codex server is busy");
    try {
      return await fn();
    } finally {
      release();
    }
  };

  /** Is this still the process we started? */
  const ours = (server) =>
    Number.isInteger(server?.pid) && server.pid > 1 && Boolean(server.started) && startedAt(server.pid) === server.started && commandOf(server.pid).includes(socket);

  const endProcess = async (server) => {
    if (ours(server)) {
      signalGroup(server.pid, "SIGTERM");
      for (let t = 0; t < STOP_TERM_WAIT_MS && ours(server); t += 100) await sleep(100);
      if (ours(server)) {
        signalGroup(server.pid, "SIGKILL");
        for (let t = 0; t < STOP_KILL_WAIT_MS && ours(server); t += 100) await sleep(100);
      }
    }
    fs.rmSync(socket, { force: true });
  };

  const answers = async () => {
    if (!fs.existsSync(socket)) return false;
    try {
      (await connectCodex(socket, { timeoutMs: 3000 })).close();
      return true;
    } catch {
      return false;
    }
  };

  /** Under the lock: a running server, started again if it has gone. */
  const running = async (record) => {
    if (record.server && ours(record.server) && (await answers())) return { ok: true };
    if (record.server) await endProcess(record.server);
    fs.rmSync(socket, { force: true });
    record.server = null;

    let child;
    try {
      child = spawn(command, ["-c", "check_for_update_on_startup=false", "app-server", "--listen", `unix://${socket}`], {
        cwd: os.homedir(),
        env: codexServerEnv(env),
        // Its output is never kept: it can carry the phone code.
        stdio: "ignore",
        detached: true,
      });
    } catch {
      return { ok: false, reason: "not-started" };
    }
    let exited = false;
    child.once("exit", () => (exited = true));
    child.once("error", () => (exited = true));
    child.unref();
    if (!child.pid) return { ok: false, reason: "not-started" };
    // Written at once, so a bridge killed from here on doesn't orphan it.
    record.server = { pid: child.pid, started: startedAt(child.pid) };
    write(record);

    const t0 = Date.now();
    while (!(await answers())) {
      const reason = exited ? "server-exited" : Date.now() - t0 > socketWaitMs ? "no-socket" : null;
      if (reason) {
        if (!exited) signalGroup(child.pid, "SIGKILL");
        fs.rmSync(socket, { force: true });
        record.server = null;
        write(record);
        return { ok: false, reason };
      }
      await sleep(50);
    }
    return { ok: true };
  };

  /*
   * Which conversations VibeCodes started, one empty file each. Only these are
   * ever archived: a session can also be switched to one started in Terminal.
   */
  const startedFile = (threadId) => path.join(dir, "started", String(threadId));
  const startedByUs = (threadId) => CONVERSATION_ID.test(String(threadId)) && fs.existsSync(startedFile(threadId));
  const markStarted = (threadId) => {
    if (!CONVERSATION_ID.test(String(threadId))) return;
    fs.mkdirSync(path.dirname(startedFile(threadId)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(startedFile(threadId), "", { mode: 0o600 });
  };

  /** Codex's own archive command, for when the server isn't running. */
  const archiveWithCommand = (threadId, bin) =>
    new Promise((resolve) => {
      const base = codexServerEnv(env);
      // The helper's tidy has a short PATH: look where the session found Codex.
      const runEnv = bin ? { ...base, PATH: [bin, base.PATH].filter(Boolean).join(path.delimiter) } : base;
      execFile(command, ["-c", "check_for_update_on_startup=false", "archive", threadId], { env: runEnv, cwd: os.homedir(), timeout: ARCHIVE_TIMEOUT_MS }, () => resolve());
    });

  /**
   * Under the lock: archive these conversations and interrupt those in
   * `interruptOnly`. Returns those a phone could still open, to try again later.
   */
  const archive = async (record, threadIds, interruptOnly) => {
    // Written first, so being killed part way loses none of them.
    record.pending = threadIds;
    write(record);
    // One that never had a turn was never saved, so there is nothing to open.
    const saved = (id) => savedIn("sessions", id, env, os.homedir());
    if (record.server && ours(record.server) && (await answers())) {
      try {
        const link = await connectCodex(socket);
        try {
          return (await stopCodexThreads(link, threadIds, interruptOnly)).filter(saved);
        } finally {
          link.close();
        }
      } catch {
        return threadIds.filter(saved); // tried again later
      }
    }
    // No server, so nothing is running on it.
    for (const id of threadIds.filter(saved)) await archiveWithCommand(id, record.bin);
    return threadIds.filter(saved);
  };

  /**
   * Under the lock: finish what gone sessions left, and stop the server once no
   * Remote Control session uses it. `gone` is a session that has just left.
   */
  const tidy = async (record, gone = null) => {
    const dead = record.users.filter((u) => !isHolderAlive(u, { startedAt }));
    record.users = record.users.filter((u) => !dead.includes(u));
    const ended = [...dead, ...(gone ? [gone] : [])];
    // A conversation another session has since resumed is that session's now.
    const held = new Set(record.users.flatMap((u) => [...list(u.threads), ...list(u.foreign)]));
    const free = (ids) => [...new Set(ids)].filter((id) => !held.has(id));
    const owed = free([...record.pending, ...ended.flatMap((u) => list(u.threads))]);
    const others = free(ended.flatMap((u) => list(u.foreign)));
    record.pending = owed.length > 0 || others.length > 0 ? await archive(record, owed, others) : [];
    if (record.pending.length > 0) log("warn", "couldn't archive every Codex conversation", { left: record.pending.length });
    if (!record.users.some((u) => !u.plain)) {
      if (record.server) await endProcess(record.server);
      record.server = null;
    }
    if (record.users.length === 0 && record.pending.length === 0) {
      fs.rmSync(recordFile, { force: true });
      return dead.length;
    }
    write(record);
    return dead.length;
  };

  const withLink = async (fn) => {
    const link = await connectCodex(socket);
    try {
      return await fn(link);
    } finally {
      link.close();
    }
  };

  /** One session's entry in the record, and how it changes and leaves. */
  function member(sessionId, extra) {
    const me = { sessionId, pid: process.pid, started: startedAt(process.pid), threads: [], foreign: [], attached: null, ...extra };
    let left = false;
    const isMe = (u) => u.sessionId === sessionId && u.pid === process.pid;

    const change = (fn) =>
      locked(() => {
        const record = read();
        const mine = record.users.find(isMe);
        if (mine) fn(mine, record);
        write(record);
      });

    const leave = async () => {
      if (left) return;
      left = true;
      await locked(async () => {
        const record = read();
        const mine = record.users.find(isMe);
        record.users = record.users.filter((u) => u !== mine);
        // What this session was told of counts, even if it isn't in the record yet.
        const all = (key) => [...new Set([...list(mine?.[key]), ...me[key]])];
        await tidy(record, { threads: all("threads"), foreign: all("foreign") });
      });
    };

    /** This session has the conversation now: list it, and owe no archive of it. */
    const has = (threadId, started) => {
      if (!threadId) return Promise.resolve();
      if (started) markStarted(threadId);
      const key = started || startedByUs(threadId) ? "threads" : "foreign";
      // Noted here first, so a session ending this moment still knows of it.
      if (!me[key].includes(threadId)) me[key].push(threadId);
      return change((mine, record) => {
        mine[key] = list(mine[key]);
        if (!mine[key].includes(threadId)) mine[key].push(threadId);
        record.pending = record.pending.filter((id) => id !== threadId);
      });
    };

    /** Under the lock: finish what dead bridges left, then add this session. */
    const enter = async () => {
      const record = read();
      if (record.users.length > 0 || record.pending.length > 0) await tidy(record);
      const fresh = read();
      fresh.bin = commandFolder(command, env) ?? fresh.bin;
      return fresh;
    };

    const add = (record) => {
      record.users = [...record.users.filter((u) => u.sessionId !== sessionId), me];
      if (watch && !isHolderAlive(record.watcher, { startedAt })) record.watcher = watch(dir, { env, command });
      write(record);
    };

    return { me, isMe, change, leave, has, enter, add, isLeft: () => left };
  }

  /**
   * Note a session that runs Codex by itself (Remote Control off), so what it
   * starts is archived when it ends, a killed bridge's included.
   * @param {string} sessionId
   */
  async function track(sessionId) {
    if (process.platform === "win32") return { ok: false, reason: "unsupported" };
    const since = Date.now() - MADE_SLACK_MS;
    const { me, leave, has, enter, add } = member(sessionId, { plain: true });
    try {
      await locked(async () => add(await enter()));
    } catch (e) {
      log("warn", "couldn't note the Codex session", { err: String(e?.message || e) });
      return { ok: false, reason: "not-recorded" };
    }
    return {
      ok: true,
      leave,
      /**
       * A conversation this session is in, as Codex's hooks report it. It counts
       * as started here only if it was made while the session ran and was never
       * resumed into it; otherwise only if VibeCodes started it before.
       * @param {string} threadId
       * @param {{ source?: string }} [hook] what the SessionStart hook said
       */
      note(threadId, { source } = {}) {
        const made = codexCreatedAt(threadId);
        return has(threadId, source !== "resume" && !me.foreign.includes(threadId) && made !== null && made >= since);
      },
    };
  }

  /**
   * Join the server for one session, starting it if need be.
   * @param {string} sessionId
   */
  async function join(sessionId) {
    if (process.platform === "win32") return { ok: false, reason: "unsupported" };
    if (Buffer.byteLength(path.join(dir, PASSTHROUGH_NAME_ROOM)) > CODEX_SOCKET_PATH_MAX) return { ok: false, reason: "socket-path-too-long" };
    const { me, isMe, change, leave, has, enter, add, isLeft } = member(sessionId);

    /** The socket to use now, restarting the server if it died. Null once left. */
    const upstream = () =>
      locked(async () => {
        if (isLeft()) return null;
        const record = read();
        const started = await running(record);
        if (!record.users.some(isMe)) record.users.push(me);
        write(record);
        return started.ok ? socket : null;
      });

    /**
     * The screen is in this conversation. One it resumed counts as started here
     * only if VibeCodes started it before; any other was made by the screen.
     * @param {string} threadId
     * @param {{ resumed?: boolean }} [how]
     */
    const noteThread = (threadId, { resumed = false } = {}) => has(threadId, !resumed);

    let joined;
    try {
      joined = await locked(async () => {
        // Sessions left by dead bridges are finished first.
        const fresh = await enter();
        const started = await running(fresh);
        if (!started.ok) {
          if (fresh.users.length === 0 && fresh.pending.length === 0) fs.rmSync(recordFile, { force: true });
          return started;
        }
        add(fresh);
        return { ok: true };
      });
    } catch (e) {
      log("warn", "couldn't join the Codex server", { err: String(e?.message || e) });
      return { ok: false, reason: "not-started" };
    }
    if (!joined.ok) return joined;

    // Remote Control needs a ChatGPT sign-in. The answer holds the account's
    // email address, so only its type is looked at.
    let type = null;
    try {
      type = await withLink(async (link) => (await link.call("account/read", { refreshToken: false })).result?.account?.type ?? null);
    } catch {
      /* treated as not signed in */
    }
    if (type !== "chatgpt") {
      await leave();
      return { ok: false, reason: "not-chatgpt" };
    }

    return {
      ok: true,
      socket,
      upstream,
      leave,

      /** Remember a conversation, so it can be stopped even if this bridge is killed. */
      noteThread,

      /** This session's settings are on the server that is running now. */
      attached: () => change((mine, record) => (mine.attached = record.server?.pid ?? null)),

      /**
       * Let the phone reach the server, once every session on it is attached.
       * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
       */
      async enableRemoteControl() {
        const t0 = Date.now();
        for (;;) {
          const record = read();
          if (record.users.every((u) => u.plain || u.attached === record.server?.pid || !isHolderAlive(u, { startedAt }))) break;
          if (Date.now() - t0 > attachWaitMs) break;
          await sleep(100);
        }
        try {
          return await withLink(async (link) => {
            const enabled = await link.call("remoteControl/enable", { ephemeral: true });
            if (enabled.error) return { ok: false, reason: "no-remote-control" };
            const t1 = Date.now();
            for (;;) {
              const r = await link.call("remoteControl/status/read");
              const status = r.result?.status;
              if (r.error) return { ok: false, reason: "no-remote-control" };
              if (status === "errored") return { ok: false, reason: "remote-control-errored" };
              if (status === "connected" && r.result.environmentId) return { ok: true };
              if (Date.now() - t1 > connectWaitMs) {
                return status === "disabled" ? { ok: false, reason: "remote-control-disabled" } : { ok: true };
              }
              await sleep(250);
            }
          });
        } catch {
          return { ok: false, reason: "no-connection" };
        }
      },

      /**
       * Whether a phone is already linked; if none is, a code to link one.
       * `{ kind: "linked" | "code" | "no-code" | "unknown" }`
       */
      async linkPhone() {
        try {
          return await withLink(async (link) => {
            const environmentId = (await link.call("remoteControl/status/read")).result?.environmentId;
            if (!environmentId) return { kind: "unknown" };
            const clients = await link.call("remoteControl/client/list", { environmentId });
            if (clients.error || !Array.isArray(clients.result?.data)) return { kind: "unknown" };
            if (clients.result.data.length > 0) return { kind: "linked" };
            const pairing = await link.call("remoteControl/pairing/start", { manualCode: true });
            const code = pairing.result?.manualPairingCode;
            // Printed to the terminal, so nothing but the code's own characters.
            return typeof code === "string" && /^[A-Za-z0-9-]{4,32}$/.test(code) ? { kind: "code", code } : { kind: "no-code" };
          });
        } catch {
          return { kind: "unknown" };
        }
      },

      /**
       * Bring back a conversation a stopped session archived, before the screen
       * resumes it. False when there was nothing to bring back.
       */
      async unarchive(threadId) {
        try {
          await noteThread(threadId, { resumed: true });
          return await withLink(async (link) => !(await link.call("thread/unarchive", { threadId })).error);
        } catch {
          return false;
        }
      },

      /** The name the phone shows for this session's conversation. */
      async nameThread(threadId, name) {
        try {
          return await withLink(async (link) => !(await link.call("thread/name/set", { threadId, name })).error);
        } catch {
          return false;
        }
      },
    };
  }

  /**
   * Finish what killed bridges left: stop their conversations and, when nobody
   * is left, the server. Returns how many sessions were finished.
   */
  async function sweep() {
    if (!fs.existsSync(dir)) return 0;
    for (const name of fs.readdirSync(dir)) {
      const pass = name.match(/^p(\d+)-[0-9a-f]+\.sock$/);
      if (pass && !isHolderAlive({ pid: Number(pass[1]), started: null }, { startedAt })) fs.rmSync(path.join(dir, name), { force: true });
    }
    if (!fs.existsSync(recordFile)) return 0;
    return locked(() => tidy(read()));
  }

  /** A conversation is about to be resumed outside the server: owe no archive of it. */
  async function keep(threadId) {
    if (!fs.existsSync(recordFile)) return;
    await locked(() => {
      const record = read();
      record.pending = record.pending.filter((id) => id !== threadId);
      write(record);
    });
  }

  return { join, track, sweep, keep, socket };
}
