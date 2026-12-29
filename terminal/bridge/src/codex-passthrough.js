// The small pass-through between a Codex screen and the Mac's shared Codex
// server (card 1187). A screen attached with `--remote` silently drops the
// hooks, helper agents, instructions and memory limit it was started with, so
// the screen connects here instead, and every request that starts, resumes or
// forks a conversation gets THIS session's settings added before it goes on.
// The screen also asks the server whether the folder is trusted, so the answer
// gets this session's folders added when the project is already trusted.
// Everything else is passed through untouched.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import WebSocket, { WebSocketServer } from "ws";

const THREAD_METHODS = new Set(["thread/start", "thread/resume", "thread/fork"]);
// Ids for the requests this module sends itself (rejoining after a restart).
const OWN_ID = "vibecodes-rejoin-";
const REJOIN_WAIT_MS = 15_000;

/**
 * The same request with this session's settings in it. `config` keys replace the
 * screen's; instructions are added after any the screen sent; `model` is used
 * only when the screen named none.
 * @param {Record<string, any>} params
 * @param {SessionSettings} settings
 */
export function withSessionSettings(params, settings) {
  const next = { ...(params ?? {}), config: { ...(params?.config ?? {}), ...(settings?.config ?? {}) } };
  const note = settings?.developerInstructions;
  if (note) next.developerInstructions = [params?.developerInstructions, note].filter(Boolean).join("\n\n");
  if (settings?.model && !params?.model) next.model = settings.model;
  return next;
}

/**
 * The server's answer to "what are the settings here?" with this session's
 * folders marked trusted, so the screen doesn't ask again for the session's own
 * copy of a project that is already trusted. Adds only; never takes trust away.
 * @param {Record<string, any>} result
 * @param {string[] | undefined} trustedFolders
 */
export function withTrustedFolders(result, trustedFolders) {
  if (!result?.config || !trustedFolders?.length) return result;
  const projects = { ...(result.config.projects ?? {}) };
  for (const folder of trustedFolders) projects[folder] = { ...projects[folder], trust_level: "trusted" };
  return { ...result, config: { ...result.config, projects } };
}

const parse = (data) => {
  try {
    const value = JSON.parse(data.toString());
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
};

/**
 * @typedef {{ config?: Record<string, unknown>, developerInstructions?: string | null, trustedFolders?: string[], model?: string | null }} SessionSettings
 */

/**
 * Listen on a private socket for this session's screen.
 *
 * @param {{
 *   dir: string,
 *   upstream: () => Promise<string | null>,
 *   settings: (request: { method: string, threadId: string | null }) => SessionSettings | Promise<SessionSettings>,
 *   keepName?: () => boolean,
 *   onThread?: (thread: { id: string, ephemeral: boolean, method: string }) => void,
 *   onRejoined?: (threadId: string | null) => void,
 *   onGaveUp?: () => void,
 *   log?: (level: string, msg: string, data?: object) => void,
 * }} deps  `upstream` returns the shared server's socket, starting the server again if it died.
 * @returns {Promise<{ socket: string, threadIds: () => string[], currentThread: () => string | null, notify: (message: string) => boolean, close: () => void }>}
 */
export async function startCodexPassThrough({ dir, upstream, settings, keepName, onThread, onRejoined, onGaveUp, log = () => {} }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const socket = path.join(dir, `p${process.pid}-${crypto.randomBytes(4).toString("hex")}.sock`);
  const threads = new Set();
  let current = null;
  let closed = false;
  const links = new Set();

  const server = http.createServer();
  const wss = new WebSocketServer({ server, perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });

  wss.on("connection", (screen) => {
    /** @type {WebSocket | null} */
    let up = null;
    let ready = false;
    const waiting = [];
    // The screen's requests the server hasn't answered: id -> method.
    const asked = new Map();
    // What the screen said on connecting, repeated to a restarted server.
    let hello = null;
    let greeted = false;
    const own = new Map();
    // The screen names its conversation after a title it writes in a throwaway
    // one; this session's own name is kept instead.
    let titleComing = false;

    const toScreen = (message) => {
      if (screen.readyState === WebSocket.OPEN) screen.send(message);
    };

    const sawThread = (result, method) => {
      const thread = result?.thread;
      if (!thread?.id) return;
      const ephemeral = thread.ephemeral === true;
      // The screen also opens a throwaway conversation (for a title). It is
      // never stopped, named or rejoined.
      if (!ephemeral) {
        threads.add(thread.id);
        current = thread.id;
      }
      onThread?.({ id: thread.id, ephemeral, method });
    };

    const answerFromServer = async (data, binary) => {
      const msg = binary ? null : parse(data);
      if (msg && msg.method === undefined && msg.id !== undefined) {
        const method = asked.get(msg.id);
        asked.delete(msg.id);
        if (method && THREAD_METHODS.has(method)) sawThread(msg.result, method);
        if (method === "config/read" && msg.result) {
          try {
            const { trustedFolders } = await settings({ method, threadId: null });
            toScreen(JSON.stringify({ ...msg, result: withTrustedFolders(msg.result, trustedFolders) }));
            return;
          } catch (e) {
            // The screen then asks about trust itself, which is safe.
            log("warn", "couldn't add folder trust for the Codex screen", { err: String(e?.message || e) });
          }
        }
      }
      toScreen(binary ? data : data.toString());
    };

    // Answers reach the screen in the order the server sent them. Our own
    // rejoin answers are taken first, so waiting on them can't block the line.
    let downChain = Promise.resolve();
    const fromServer = (data, binary) => {
      const msg = own.size && !binary ? parse(data) : null;
      const mine = msg && msg.method === undefined ? own.get(msg.id) : null;
      if (mine) {
        own.delete(msg.id);
        mine(msg);
        return;
      }
      downChain = downChain
        .then(() => answerFromServer(data, binary))
        .catch((e) => log("warn", "codex pass-through failed to answer", { err: String(e?.message || e) }));
    };

    const forward = async ({ data, binary }) => {
      const msg = binary ? null : parse(data);
      let out = binary ? data : data.toString();
      if (msg?.method === "initialize") hello = msg.params;
      if (msg?.method === "initialized") greeted = true;
      if (msg && typeof msg.method === "string" && msg.id !== undefined) {
        if (msg.method === "thread/name/set" && titleComing && keepName?.()) {
          titleComing = false;
          toScreen(JSON.stringify({ id: msg.id, result: {} }));
          return;
        }
        asked.set(msg.id, msg.method);
        if (msg.params?.threadSource === "thread_title") titleComing = true;
        // A throwaway conversation gets nothing of the session's: its hooks would
        // report a turn the person never asked for.
        if (THREAD_METHODS.has(msg.method) && msg.params?.ephemeral !== true) {
          try {
            const request = { method: msg.method, threadId: msg.params?.threadId ?? null };
            out = JSON.stringify({ ...msg, params: withSessionSettings(msg.params, await settings(request)) });
          } catch (e) {
            // Never start a conversation without this session's settings.
            asked.delete(msg.id);
            log("warn", "couldn't add this session's settings to a Codex request", { method: msg.method, err: String(e?.message || e) });
            toScreen(JSON.stringify({ id: msg.id, error: { code: -32000, message: "VibeCodes couldn't prepare this session's settings" } }));
            return;
          }
        }
      }
      up?.send(out);
    };

    // One message at a time, so adding settings never reorders what the screen sent.
    let chain = Promise.resolve();
    const pump = (item) => {
      chain = chain.then(() => forward(item)).catch((e) => log("warn", "codex pass-through failed to forward", { err: String(e?.message || e) }));
    };

    /** A request of our own to the server. */
    const call = (method, params) =>
      new Promise((resolve) => {
        const id = `${OWN_ID}${crypto.randomBytes(4).toString("hex")}`;
        const timer = setTimeout(() => {
          own.delete(id);
          resolve({ error: { message: "timed out" } });
        }, REJOIN_WAIT_MS);
        timer.unref?.();
        own.set(id, (answer) => {
          clearTimeout(timer);
          resolve(answer);
        });
        up?.send(JSON.stringify({ id, method, params }));
      });

    const connect = async (rejoin) => {
      const target = await upstream();
      if (!target || closed || screen.readyState !== WebSocket.OPEN) return false;
      const ws = new WebSocket(`ws+unix://${target}:/`, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      const opened = await new Promise((resolve) => {
        ws.once("open", () => resolve(true));
        ws.once("error", () => resolve(false));
      });
      if (!opened) return false;
      up = ws;
      ws.on("error", () => {});
      ws.on("message", fromServer);
      ws.on("close", () => lost(ws));
      if (rejoin && hello) {
        const greeting = await call("initialize", hello);
        if (greeting.error) return false;
        if (greeted) ws.send(JSON.stringify({ method: "initialized" }));
        if (current) {
          const request = { method: "thread/resume", threadId: current };
          const resumed = await call("thread/resume", withSessionSettings({ threadId: current }, await settings(request)));
          if (resumed.error) {
            log("warn", "couldn't rejoin the Codex conversation after a restart", { err: String(resumed.error.message) });
            return false;
          }
          sawThread(resumed.result, "thread/resume");
        }
        onRejoined?.(current);
      }
      ready = true;
      for (const item of waiting.splice(0)) pump(item);
      return true;
    };

    const giveUp = () => {
      if (!closed && screen.readyState === WebSocket.OPEN) onGaveUp?.();
      try {
        screen.close(1011);
      } catch {
        screen.terminate();
      }
    };

    // The server went away while the screen is still here: join its replacement.
    const lost = async (ws) => {
      if (up !== ws || closed || screen.readyState !== WebSocket.OPEN) return;
      up = null;
      ready = false;
      for (const id of asked.keys()) toScreen(JSON.stringify({ id, error: { code: -32000, message: "Codex restarted; please try again" } }));
      asked.clear();
      for (const answer of [...own.values()]) answer({ error: { message: "closed" } });
      own.clear();
      let ok = false;
      try {
        ok = await connect(true);
      } catch (e) {
        log("warn", "couldn't rejoin the Codex server", { err: String(e?.message || e) });
      }
      if (!ok) giveUp();
    };

    const link = { screen, drop: () => up?.terminate() };
    links.add(link);
    screen.on("message", (data, binary) => (ready ? pump({ data, binary }) : waiting.push({ data, binary })));
    screen.on("error", () => {});
    screen.on("close", () => {
      links.delete(link);
      const ws = up;
      up = null;
      ws?.terminate();
    });
    connect(false).then(
      (ok) => ok || giveUp(),
      () => giveUp(),
    );
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  server.unref();

  return {
    socket,
    threadIds: () => [...threads],
    currentThread: () => current,
    /**
     * Show a line of ours in the conversation inside Codex's own screen. False
     * when there is no screen or conversation to show it in. It goes as a
     * sign-in notice, the one kind Codex prints as a plain line: a warning is
     * folded behind "1 warning - f2 to view" until the first turn starts.
     */
    notify(message) {
      let shown = false;
      if (!current) return shown;
      const notice = { method: "modelProvider/authRecoveryStarted", params: { threadId: current, turnId: "", provider: "vibecodes", message } };
      for (const { screen } of links) {
        if (screen.readyState !== WebSocket.OPEN) continue;
        screen.send(JSON.stringify(notice));
        shown = true;
      }
      return shown;
    },
    close() {
      if (closed) return;
      closed = true;
      for (const { screen, drop } of links) {
        drop();
        screen.terminate();
      }
      links.clear();
      wss.close();
      server.close();
      fs.rmSync(socket, { force: true });
    },
  };
}
