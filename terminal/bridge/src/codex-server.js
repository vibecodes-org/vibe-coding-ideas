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
// A record next to the socket says who is using the server. Stopping a session
// stops its work and archives its conversations; the last one out stops the
// server. A phone can open any conversation that isn't archived, so what a killed
// bridge left behind is finished by sweep() (run by a small watcher of its own,
// codex-watch.js, and by the helper), and a conversation that couldn't be
// archived stays listed in the record until it has been.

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

const savedIn = (folder, threadId, env, homedir) => {
  if (!/^[0-9a-f-]{36}$/i.test(String(threadId))) return false;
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
 * helper agents' conversations included. Returns those that couldn't be archived.
 */
export async function stopCodexThreads(link, threadIds) {
  const all = new Set(threadIds);
  for (const id of threadIds) {
    const helpers = await link.call("thread/list", { ancestorThreadId: id, sourceKinds: ["subAgentThreadSpawn"], limit: 100, useStateDbOnly: true });
    for (const thread of helpers.result?.data ?? []) if (thread?.id) all.add(thread.id);
  }
  // Interrupt everything first, so no conversation hands work to another.
  for (const id of all) {
    const turns = await link.call("thread/turns/list", { threadId: id, limit: 1 });
    const turn = turns.result?.data?.[0];
    if (turn?.status === "inProgress") await link.call("turn/interrupt", { threadId: id, turnId: turn.id });
  }
  const failed = [];
  // Helpers before their parents: archiving a parent may take them with it.
  for (const id of [...all].reverse()) {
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
 * The one server for this Mac, shared by every bridge through its record file.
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
      return { server: record.server ?? null, users: list(record.users), pending: list(record.pending), watcher: record.watcher ?? null };
    } catch {
      return { server: null, users: [], pending: [], watcher: null };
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

  /**
   * Under the lock: archive these conversations, starting the server for it if
   * need be. Returns those a phone could still open, to try again later.
   */
  const archive = async (record, threadIds) => {
    // Written first, so being killed part way loses none of them.
    record.pending = threadIds;
    write(record);
    if (!(await running(record)).ok) return threadIds;
    let failed = threadIds;
    try {
      const link = await connectCodex(socket);
      try {
        failed = await stopCodexThreads(link, threadIds);
      } finally {
        link.close();
      }
    } catch {
      /* tried again later */
    }
    // One that never had a turn was never saved, so there is nothing to open.
    return failed.filter((id) => savedIn("sessions", id, env, os.homedir()));
  };

  /** Under the lock: finish what gone sessions left, and stop the server once nobody uses it. */
  const tidy = async (record) => {
    const dead = record.users.filter((u) => !isHolderAlive(u, { startedAt }));
    record.users = record.users.filter((u) => !dead.includes(u));
    // A conversation another session has since resumed is that session's now.
    const held = new Set(record.users.flatMap((u) => u.threads ?? []));
    const owed = [...new Set([...record.pending, ...dead.flatMap((u) => u.threads ?? [])])].filter((id) => !held.has(id));
    record.pending = owed.length > 0 ? await archive(record, owed) : [];
    if (record.pending.length > 0) log("warn", "couldn't archive every Codex conversation", { left: record.pending.length });
    if (record.users.length === 0) {
      if (record.server) await endProcess(record.server);
      record.server = null;
      if (record.pending.length === 0) {
        fs.rmSync(recordFile, { force: true });
        return dead.length;
      }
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

  /**
   * Join the server for one session, starting it if need be.
   * @param {string} sessionId
   */
  async function join(sessionId) {
    if (process.platform === "win32") return { ok: false, reason: "unsupported" };
    if (Buffer.byteLength(path.join(dir, PASSTHROUGH_NAME_ROOM)) > CODEX_SOCKET_PATH_MAX) return { ok: false, reason: "socket-path-too-long" };
    const me = { sessionId, pid: process.pid, started: startedAt(process.pid), threads: [], attached: null };
    let left = false;

    const change = (fn) =>
      locked(() => {
        const record = read();
        const mine = record.users.find((u) => u.sessionId === sessionId && u.pid === process.pid);
        if (mine) fn(mine, record);
        write(record);
      });

    /** The socket to use now, restarting the server if it died. Null once left. */
    const upstream = () =>
      locked(async () => {
        if (left) return null;
        const record = read();
        const started = await running(record);
        if (!record.users.some((u) => u.sessionId === sessionId && u.pid === process.pid)) record.users.push(me);
        write(record);
        return started.ok ? socket : null;
      });

    const leave = async () => {
      if (left) return;
      left = true;
      await locked(async () => {
        const record = read();
        const mine = record.users.find((u) => u.sessionId === sessionId && u.pid === process.pid);
        record.users = record.users.filter((u) => u !== mine);
        record.pending = [...record.pending, ...(mine?.threads ?? me.threads)];
        await tidy(record);
      });
    };

    /** This session has the conversation now: list it, and owe no archive of it. */
    const noteThread = (threadId) =>
      change((mine, record) => {
        if (!threadId) return;
        if (!mine.threads.includes(threadId)) mine.threads.push(threadId);
        if (!me.threads.includes(threadId)) me.threads.push(threadId);
        record.pending = record.pending.filter((id) => id !== threadId);
      });

    let joined;
    try {
      joined = await locked(async () => {
        const record = read();
        // Sessions left by dead bridges are finished first.
        if (record.users.length > 0 || record.pending.length > 0) await tidy(record);
        const fresh = read();
        const started = await running(fresh);
        if (!started.ok) {
          if (fresh.users.length === 0 && fresh.pending.length === 0) fs.rmSync(recordFile, { force: true });
          return started;
        }
        fresh.users = [...fresh.users.filter((u) => u.sessionId !== sessionId), me];
        if (watch && !isHolderAlive(fresh.watcher, { startedAt })) fresh.watcher = watch(dir, { env, command });
        write(fresh);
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
          if (record.users.every((u) => u.attached === record.server?.pid || !isHolderAlive(u, { startedAt }))) break;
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
          await noteThread(threadId);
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

  return { join, sweep, keep, socket };
}
