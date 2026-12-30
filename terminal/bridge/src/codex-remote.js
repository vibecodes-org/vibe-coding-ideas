// Codex Remote Control for one session (card 1187). Joins the Mac's one shared
// Codex server (codex-server.js), puts this session's own pass-through in front
// of it (codex-passthrough.js) and gives back the arguments for the screen.
//
// A screen joined to a server drops the settings on its own command line, so
// everything the usual Codex launch sets is put on the conversation here:
// hooks, the messaging note, board agents, the memory limit, effort, folder
// trust and the session's environment values. Change one, change the other.

import { codexRemoteLine, optionLeftOutLine } from "./bridge-copy.js";
import { startCodexPassThrough } from "./codex-passthrough.js";
import {
  codexScreenArgs,
  codexServerDir,
  codexSessionTrust,
  createSharedCodexServer,
  lastCodexModel,
  readCodexConfig,
} from "./codex-server.js";
import { codexHookConfig } from "./peer-bridge.js";

const RESTART_FAILED_LINE = "Codex's Remote Control stopped and couldn't be turned back on. This session carries on here without it.";

// Our terminal lines carry colour codes; a notice inside Codex's screen can't.
const plain = (line) => line.replace(/\x1b\[[0-9;]*m/g, "").trim();

const EFFORT_ARG = /^model_reasoning_effort=([a-z]+)$/;

/**
 * @typedef {{
 *   cmdArgs: string[],
 *   mainDir: string | null,
 *   runDir: string,
 *   curlrcPath?: string | null,
 *   sessionVars?: Record<string, string>,
 *   agents?: { name: string, path: string }[],
 *   autoCompactWindow?: number | null,
 *   note?: string | null,
 *   name?: string | null,
 * }} CodexRemoteSession
 */

/**
 * The settings for one request that starts, resumes or forks a conversation.
 * @param {CodexRemoteSession} session
 * @param {{ method: string, threadId: string | null }} request
 * @param {{ env: NodeJS.ProcessEnv, homedir?: string }} where
 */
export function codexRemoteSettings(session, { method, threadId }, { env, homedir }) {
  const folders = codexSessionTrust({ configText: readCodexConfig(env, homedir), folders: [session.mainDir, session.runDir] });
  // A joined screen resumes without naming a model; the server would use its default.
  const last = threadId && method !== "thread/start" ? lastCodexModel(threadId, env, homedir) : null;
  const chosen = session.cmdArgs.map((a) => a.match(EFFORT_ARG)?.[1]).find(Boolean) ?? null;
  const effort = method === "thread/start" ? chosen : (last?.effort ?? chosen);
  const config = {
    ...(session.curlrcPath ? codexHookConfig(session.curlrcPath) : {}),
    ...(folders.length ? { projects: Object.fromEntries(folders.map((f) => [f, { trust_level: "trusted" }])) } : {}),
    ...Object.fromEntries(Object.entries(session.sessionVars ?? {}).map(([k, v]) => [`shell_environment_policy.set.${k}`, v])),
    ...Object.fromEntries((session.agents ?? []).map(({ name, path }) => [`agents.${name}.config_file`, path])),
    ...(session.autoCompactWindow ? { model_auto_compact_token_limit: session.autoCompactWindow } : {}),
    ...(effort ? { model_reasoning_effort: effort } : {}),
  };
  return { config, developerInstructions: session.note ?? null, trustedFolders: folders, model: last?.model ?? null };
}

/**
 * @param {{
 *   sessionId: string,
 *   env?: NodeJS.ProcessEnv,
 *   homedir?: string,
 *   dir?: string,
 *   shared?: ReturnType<typeof createSharedCodexServer>,
 *   startPassThrough?: typeof startCodexPassThrough,
 *   log?: (level: string, msg: string, data?: object) => void,
 * }} deps
 */
export function createCodexRemote({
  sessionId,
  env = process.env,
  homedir,
  dir = codexServerDir(),
  log = () => {},
  shared = createSharedCodexServer({ dir, env, log }),
  startPassThrough = startCodexPassThrough,
}) {
  let joined = null;
  let through = null;
  let starting = null;
  let closing = null;
  let closed = false;
  let gaveUp = false;
  // "off" until a conversation carries this session's settings.
  let remote = "off";
  // The conversation still waiting for this session's name.
  let unnamed = null;
  let sessionName = null;

  const say = (line) => {
    if (!through?.notify(plain(line))) log("warn", "couldn't show a Remote Control line in Codex");
  };

  const rename = async () => {
    const id = unnamed;
    if (!id || !sessionName) return;
    if ((await joined.nameThread(id, sessionName)) && unnamed === id) unnamed = null;
  };

  const turnOn = async () => {
    const enabled = await joined.enableRemoteControl();
    if (closed) return enabled;
    if (!enabled.ok) log("warn", "Codex Remote Control not turned on", { reason: enabled.reason });
    return enabled;
  };

  const sawThread = async ({ id, ephemeral, method }) => {
    if (ephemeral || closed) return;
    await joined.noteThread(id, { resumed: method === "thread/resume" });
    await joined.attached();
    if (method === "thread/start") {
      unnamed = id;
      await rename();
    }
    if (remote !== "off") return;
    remote = "enabling";
    const enabled = await turnOn();
    remote = enabled.ok ? "on" : "failed";
    if (closed) return;
    say(enabled.ok ? codexRemoteLine(await joined.linkPhone()) : optionLeftOutLine("remote-control", { agent: "codex" }));
  };

  const rejoined = async () => {
    if (closed) return;
    await joined.attached();
    if (remote === "on" && !(await turnOn()).ok && !closed) say(RESTART_FAILED_LINE);
  };

  const guard = (what, promise) => promise.catch((e) => log("warn", what, { err: String(e?.message || e) }));

  async function begin(session) {
    const join = await shared.join(sessionId);
    if (!join.ok) return join;
    joined = join;
    if (closed) return { ok: false, reason: "closed" };
    sessionName = session.name ?? null;
    through = await startPassThrough({
      dir,
      upstream: join.upstream,
      settings: (request) => codexRemoteSettings(session, request, { env, homedir }),
      keepName: () => Boolean(sessionName),
      onThread: (thread) => guard("couldn't finish setting up a Codex conversation", sawThread(thread)),
      onRejoined: () => guard("couldn't finish rejoining the Codex server", rejoined()),
      onGaveUp: () => (gaveUp = true),
      log,
    });
    // A session that was stopped put its conversation away; bring it back first.
    const [first, id] = session.cmdArgs;
    if (first === "resume" && id && !id.startsWith("-")) await join.unarchive(id);
    return { ok: true };
  }

  return {
    /**
     * @param {CodexRemoteSession} session
     * @returns {Promise<{ ok: true, screenArgs: (prompt: string) => string[] } | { ok: false, reason: string }>}
     */
    async start(session) {
      starting = begin(session);
      let result;
      try {
        result = await starting;
      } catch (e) {
        log("warn", "couldn't start Codex Remote Control", { err: String(e?.message || e) });
        result = { ok: false, reason: "not-started" };
      }
      if (result.ok && closed) result = { ok: false, reason: "closed" };
      if (!result.ok) {
        await this.close();
        return result;
      }
      return {
        ok: true,
        screenArgs: (prompt) => codexScreenArgs({ cmdArgs: session.cmdArgs, socket: through.socket, runDir: session.runDir, prompt }),
      };
    },

    /** Whether this is one of the session's own conversations. */
    owns: (threadId) => through?.threadIds().includes(threadId) ?? false,

    /** A conversation has had a turn: a name refused before that is set now. */
    conversationSeen(threadId) {
      if (threadId === unnamed) return guard("couldn't name the Codex conversation", rename());
    },

    /** The screen was closed because the server couldn't be joined again. */
    get stopped() {
      return gaveUp;
    },

    /** Stop this session's work, put its conversations away and leave the server. */
    close() {
      closed = true;
      closing ??= (async () => {
        await starting?.catch(() => {});
        through?.close();
        await joined?.leave();
      })().catch((e) => log("warn", "couldn't leave the Codex server cleanly", { err: String(e?.message || e) }));
      return closing;
    },
  };
}
