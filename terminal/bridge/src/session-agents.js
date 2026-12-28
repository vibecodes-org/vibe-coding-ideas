// The board's agents as real subagents — the bridge's side. The app builds
// the definitions (src/lib/terminal/session-agents.ts) and serves them from
// POST /api/terminal/session/agents; the bridge fetches them off-relay with
// its own token (the same channel as the E2EE key) and hands them to the CLI
// at launch, so each workflow step's persona is the subagent's real
// instructions, not text pasted into its task.
//
// Claude Code (task 59889027): `claude --agents <json>`. Nothing is written to
// disk; Claude Code keeps those definitions for that launch only, so a resumed
// conversation has lost them and is handed them again (same for Codex below).
//
// Codex (task e16d69e8): Codex can only read a custom agent's instructions
// from a role file — `[agents.<name>]` config takes just description,
// config_file and nickname_candidates, and its spawn tool has no instructions
// field (codex-rs agent_role_config.rs / multi_agents_spec.rs, 0.153.4). So
// the bridge writes one TOML role file per agent into a private temp folder
// (outside the project and ~/.codex), points Codex at each with
// `-c agents.<name>.config_file=<path>`, and deletes the folder when the
// session ends. Nick agreed to temporary files on 11 Oct 2026.
//
// Pure so it's unit-testable without a PTY (same idiom as resume-cmd.js); the
// file writing itself lives in index.js.

/** Mirrors SESSION_AGENTS_MAX_BYTES app-side; argv on macOS allows ~1 MB. */
export const SESSION_AGENTS_MAX_BYTES = 200_000;

const AGENT_NAME = /^vc-[a-z0-9-]{1,80}$/;
import path from "node:path";
import { parseClaudeVersion, supportsAutocompact } from "./auto-compact.js";
import { hooksMatchOwnAgentShape } from "../../shared/own-agent-hook.mjs";
import { startPromptPointer } from "../../shared/start-prompt.mjs";

const SAFE_SETTING = /^[a-z0-9._\-]{1,40}$/i;
// A Claude Code tool name (Edit, Write, NotebookEdit …). The only extra field a
// definition may carry (task 472d5672): tools a Read-only agent can't use.
const TOOL_NAME = /^[A-Z][A-Za-z0-9_]{0,63}$/;
const MAX_DISALLOWED_TOOLS = 10;
// A definition's own memory limit (task 5e654dd1): board agents keep the full
// size. Mirrors AUTO_COMPACT_MIN / MAX in auto-compact.js.
const AGENT_WINDOW_MIN = 100_000;
const AGENT_WINDOW_MAX = 1_000_000;

/**
 * Validate the endpoint's `{ agents }` body. Anything unexpected — wrong
 * shape, a name outside the `vc-` namespace, an oversized payload — returns
 * null, and the session launches exactly as it did before.
 *
 * `hooks` (card 24936814) is kept only when it is EXACTLY the one http hook to
 * `<appOrigin>/api/workflow/attest`; any other shape (a command hook, another
 * URL, extra keys) drops just the hooks and keeps the agent. With no
 * `appOrigin` every hook is dropped.
 * @param {unknown} body
 * @param {string} [appOrigin] the app origin the agents were fetched from
 * @returns {Record<string, { description: string, prompt: string, model?: string, effort?: string, disallowedTools?: string[], autoCompactWindow?: number, hooks?: object }> | null}
 */
export function validateSessionAgents(body, appOrigin) {
  const agents = body && typeof body === "object" ? /** @type {any} */ (body).agents : null;
  if (!agents || typeof agents !== "object" || Array.isArray(agents)) return null;
  const clean = {};
  for (const [name, def] of Object.entries(agents)) {
    if (!AGENT_NAME.test(name) || !def || typeof def !== "object") return null;
    const { description, prompt, model, effort, disallowedTools, autoCompactWindow, hooks } = /** @type {any} */ (def);
    if (typeof description !== "string" || typeof prompt !== "string" || !prompt.trim()) return null;
    if (model !== undefined && (typeof model !== "string" || !SAFE_SETTING.test(model))) return null;
    if (effort !== undefined && (typeof effort !== "string" || !SAFE_SETTING.test(effort))) return null;
    if (
      disallowedTools !== undefined &&
      (!Array.isArray(disallowedTools) ||
        disallowedTools.length < 1 ||
        disallowedTools.length > MAX_DISALLOWED_TOOLS ||
        !disallowedTools.every((t) => typeof t === "string" && TOOL_NAME.test(t)))
    ) {
      return null;
    }
    if (
      autoCompactWindow !== undefined &&
      (typeof autoCompactWindow !== "number" ||
        !Number.isInteger(autoCompactWindow) ||
        autoCompactWindow < AGENT_WINDOW_MIN ||
        autoCompactWindow > AGENT_WINDOW_MAX)
    ) {
      return null;
    }
    clean[name] = {
      description,
      prompt,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(disallowedTools ? { disallowedTools } : {}),
      ...(autoCompactWindow ? { autoCompactWindow } : {}),
      ...(hooks !== undefined && appOrigin && hooksMatchOwnAgentShape(hooks, appOrigin) ? { hooks } : {}),
    };
  }
  if (Object.keys(clean).length === 0) return null;
  return Buffer.byteLength(JSON.stringify(clean), "utf8") <= SESSION_AGENTS_MAX_BYTES ? clean : null;
}

/**
 * Drop each definition's `autoCompactWindow`. Used for a Claude Code that is
 * too old (or unreadable) to be trusted with that key in `--agents`. Pure: the
 * input is not changed.
 * @param {unknown} body
 * @returns {unknown}
 */
export function stripAgentWindows(body) {
  const agents = body && typeof body === "object" ? /** @type {any} */ (body).agents : null;
  if (!agents || typeof agents !== "object" || Array.isArray(agents)) return body;
  const out = {};
  for (const [name, def] of Object.entries(agents)) {
    if (def && typeof def === "object" && !Array.isArray(def)) {
      const { autoCompactWindow: _dropped, ...rest } = /** @type {any} */ (def);
      out[name] = rest;
    } else out[name] = def;
  }
  return { ...(/** @type {any} */ (body)), agents: out };
}

/**
 * The agents body to hand to Claude Code: unchanged when `claude --version`
 * was read and is new enough, otherwise without `autoCompactWindow`.
 * @param {unknown} body
 * @param {string | null | undefined} claudeVersionText
 * @returns {unknown}
 */
export function agentsForClaudeVersion(body, claudeVersionText) {
  return supportsAutocompact(parseClaudeVersion(claudeVersionText)) ? body : stripAgentWindows(body);
}

/**
 * Claude Code: the validated payload as one `--agents` argv value.
 * `appOrigin` is the app the agents came from (see validateSessionAgents).
 * @param {unknown} body
 * @returns {string | null}
 */
export function serializeSessionAgents(body, appOrigin, platform = process.platform) {
  const clean = validateSessionAgents(body, appOrigin);
  if (!clean) return null;
  // Windows caps a command line at 32,767 characters (the escaped form is ~6x
  // bigger) and has no `pkill -f`, so it gets the plain JSON.
  return platform === "win32" ? JSON.stringify(clean) : escapeJsonText(JSON.stringify(clean));
}

/**
 * Windows takes a command line of at most 32,767 characters, and Claude Code
 * takes `--agents` only inline, so a big board can't be passed whole (card
 * 9b5336c1, stage 2). When the plain JSON doesn't fit `budget` characters, the
 * biggest agents' prompts move into files (written by the caller, in a private
 * temp folder, at `pathFor(fileName)`) and the agent keeps a short stub that
 * tells it to read that file first. If even the stubs don't fit, the last
 * agents are left out (reported in `dropped`, never silent). Other platforms
 * get the coded JSON as before: no limit there, and `pkill -f` is the risk.
 * @param {unknown} body
 * @param {string | undefined} appOrigin
 * @param {{ platform?: string, budget?: number, pathFor?: (fileName: string) => string }} [opts]
 * @returns {{ json: string, files: { fileName: string, text: string }[], stubbed: string[], dropped: string[] } | null}
 */
export function planClaudeAgents(body, appOrigin, opts = {}) {
  const { platform = process.platform, budget = 24_000, pathFor = (f) => f } = opts;
  const clean = validateSessionAgents(body, appOrigin);
  if (!clean) return null;
  if (platform !== "win32") {
    return { json: escapeJsonText(JSON.stringify(clean)), files: [], stubbed: [], dropped: [] };
  }
  /** @type {Record<string, any>} */
  const defs = { ...clean };
  /** @type {{ fileName: string, text: string }[]} */
  const files = [];
  /** @type {string[]} */
  const stubbed = [];
  /** @type {string[]} */
  const dropped = [];
  const size = () => JSON.stringify(defs).length;
  const bySize = Object.keys(defs).sort((a, b) => defs[b].prompt.length - defs[a].prompt.length);
  for (const name of bySize) {
    if (size() <= budget) break;
    const fileName = `${name}.md`;
    files.push({ fileName, text: defs[name].prompt });
    defs[name] = { ...defs[name], prompt: agentStubPrompt(pathFor(fileName)) };
    stubbed.push(name);
  }
  for (const name of [...bySize].reverse()) {
    if (size() <= budget) break;
    delete defs[name];
    dropped.push(name);
    const i = stubbed.indexOf(name);
    if (i >= 0) {
      stubbed.splice(i, 1);
      files.splice(files.findIndex((f) => f.fileName === `${name}.md`), 1);
    }
  }
  return { json: JSON.stringify(defs), files, stubbed, dropped };
}

/** @param {string} filePath */
function agentStubPrompt(filePath) {
  return `Your full instructions are in the file ${filePath}. Before doing anything else, read that whole file with the Read tool, then follow it exactly as your instructions.`;
}

/** Keep the escaped value well under macOS's ~1 MB argument limit (env shares it). */
const ESCAPED_MAX_BYTES = 700_000;

/**
 * Rewrite JSON text so the readable words inside its strings become \uXXXX
 * escapes. JSON.parse gives back exactly the same value, but the process's
 * command line no longer contains the text, so `pkill -f <words>` run by
 * another agent can't match (and kill) the session (card 9b5336c1). Claude
 * Code takes `--agents` only inline in an interactive session (a file path
 * works only with --print), so this is the way to keep it off the line.
 * Existing escapes are copied untouched. Every character is escaped when the
 * result fits; a very large payload escapes every other one (still breaks
 * any pattern of 3+ characters) so it stays under the argument limit.
 * @param {string} json
 * @returns {string}
 */
export function escapeJsonText(json) {
  // By code point: an emoji (two UTF-16 units) is escaped or kept as a whole,
  // never split. Escaped as its two \uXXXX units, which JSON.parse rejoins.
  const hex = (/** @type {string} */ ch) =>
    Array.from({ length: ch.length }, (_, k) => "\\u" + ch.charCodeAt(k).toString(16).padStart(4, "0")).join("");
  const render = (/** @type {number} */ step) => {
    let out = "";
    let inString = false;
    let n = 0;
    for (let i = 0; i < json.length; i++) {
      const ch = String.fromCodePoint(/** @type {number} */ (json.codePointAt(i)));
      i += ch.length - 1;
      if (!inString) {
        out += ch;
        if (ch === '"') inString = true;
      } else if (ch === "\\") {
        const len = json[i + 1] === "u" ? 6 : 2;
        out += json.slice(i, i + len);
        i += len - 1;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (n++ % step === 0) {
        out += hex(ch);
      } else out += ch;
    }
    return out;
  };
  const full = render(1);
  return Buffer.byteLength(full, "utf8") <= ESCAPED_MAX_BYTES ? full : render(2);
}

/**
 * A TOML basic string with every character written as a \uXXXX escape
 * (\UXXXXXXXX beyond the first 65,536). Codex reads it back as the same text,
 * but the command line no longer holds the words, so `pkill -f <words>` run by
 * another agent can't match the session (card 9b5336c1).
 * @param {string} value
 */
export function tomlEscapedString(value) {
  let out = "";
  for (const ch of value) {
    const cp = /** @type {number} */ (ch.codePointAt(0));
    out += cp > 0xffff ? "\\U" + cp.toString(16).padStart(8, "0") : "\\u" + cp.toString(16).padStart(4, "0");
  }
  return `"${out}"`;
}

/**
 * A TOML basic string. JSON string escapes (\" \\ \b \f \n \r \t \uXXXX) are
 * all valid TOML; DEL is the one control character JSON leaves raw that TOML
 * forbids in a basic string.
 * @param {string} value
 */
export function tomlString(value) {
  return JSON.stringify(value).replace(/\u007f/g, "\\u007F");
}

/**
 * Codex: one role file per agent — `name`, `description` and
 * `developer_instructions` (required by Codex), plus the tier's model and
 * effort when the step has one. Untiered agents inherit the session's.
 * @param {unknown} body
 * @returns {{ name: string, fileName: string, toml: string }[] | null}
 */
export function codexAgentFiles(body) {
  const clean = validateSessionAgents(body);
  if (!clean) return null;
  return Object.entries(clean).map(([name, def]) => ({
    name,
    fileName: `${name}.toml`,
    toml:
      [
        `name = ${tomlString(name)}`,
        `description = ${tomlString(def.description)}`,
        `developer_instructions = ${tomlString(def.prompt)}`,
        ...(def.model ? [`model = ${tomlString(def.model)}`] : []),
        ...(def.effort ? [`model_reasoning_effort = ${tomlString(def.effort)}`] : []),
      ].join("\n") + "\n",
  }));
}

/**
 * Codex: the launch flags that register each written role file. Each `-c`
 * value is its own argv element, never shell-split.
 * @param {{ name: string, path: string }[]} written
 * @returns {string[]}
 */
export function codexAgentConfigArgs(written) {
  return written.flatMap(({ name, path }) => ["-c", `agents.${name}.config_file=${tomlString(path)}`]);
}

// Card ea6519ad: with no "tools:" line a helper gets a small read-only set, and listing the
// board's tools by name stops it starting (they're added for it).
const ANTIGRAVITY_TOOLS = ["read_file", "edit_file", "write_file", "run_command", "manage_task", "search_web"];
const ANTIGRAVITY_EDITING_TOOLS = new Set(["edit_file", "write_file"]);

/**
 * Antigravity: one Markdown agent file per board agent, read from
 * `<folder>/.agents/agents/<name>.md` once the folder is passed with
 * `--add-dir`. No `model:` line: any value there beats the model named when the
 * work is handed over. Name and description are written as quoted strings so a
 * colon or newline in them can't break the header.
 * @param {unknown} body
 * @returns {{ name: string, relPath: string, text: string }[] | null}
 */
export function antigravityAgentFiles(body) {
  const clean = validateSessionAgents(body);
  if (!clean) return null;
  return Object.entries(clean).map(([name, def]) => {
    const readOnly = Boolean(def.disallowedTools?.some((t) => t === "Edit" || t === "Write"));
    const tools = readOnly ? ANTIGRAVITY_TOOLS.filter((t) => !ANTIGRAVITY_EDITING_TOOLS.has(t)) : ANTIGRAVITY_TOOLS;
    return {
      name,
      relPath: `.agents/agents/${name}.md`,
      text: ["---", `name: ${JSON.stringify(name)}`, `description: ${JSON.stringify(def.description)}`, `tools: [${tools.join(", ")}]`, "---", "", def.prompt, ""].join("\n"),
    };
  });
}

/** The hand-off guard's file name, beside Antigravity's hooks.json. */
export const ANTIGRAVITY_GUARD_FILE = "vc-model-guard.cjs";

/**
 * The guard (card ea6519ad): refuses a board helper handed no "Model", which
 * would silently run on the session's model. It reads the hook's JSON and
 * always prints a decision: Antigravity blocks the tool on an empty answer.
 */
export function antigravityGuardScript() {
  const deny = { decision: "deny", reason: 'Pass Model exactly as the claim gives it ("inherit" if it gives none).' };
  return [
    'let text = "";',
    'process.stdin.on("data", (chunk) => { text += chunk; });',
    'process.stdin.on("end", () => {',
    '  let answer = { decision: "allow" };',
    "  try {",
    "    const args = JSON.parse(text).toolCall.args;",
    '    if (String(args.TypeName).startsWith("vc-") && !String(args.Model ?? "").trim()) {',
    `      answer = ${JSON.stringify(deny)};`,
    "    }",
    "  } catch { /* unreadable input: let the hand-off through */ }",
    "  process.stdout.write(JSON.stringify(answer));",
    "});",
    "",
  ].join("\n");
}

/**
 * The guard's `sh -c` command, run from the folder that holds hooks.json.
 * `execPath` is the running program: inside the Mac app it is the app itself,
 * which acts as Node with ELECTRON_RUN_AS_NODE.
 * @param {string} execPath
 */
export function antigravityGuardCommand(execPath) {
  const quoted = `'${execPath.replaceAll("'", `'\\''`)}'`;
  return `ELECTRON_RUN_AS_NODE=1 ${quoted} ./${ANTIGRAVITY_GUARD_FILE} || echo '{"decision":"allow"}'`;
}

/**
 * Antigravity: the per-session settings that let the board's tools run without
 * a prompt for this one session only, and keep paid credits off. Built as one
 * argv element in code; never `--dangerously-skip-permissions`.
 * @param {string[]} [extraAllow] more allow rules, e.g. the session's mailbox command
 * @returns {string}
 */
export function antigravitySettingsJson(extraAllow = []) {
  return JSON.stringify({ permissions: { allow: ["mcp(vibecodes/*)", ...extraAllow] }, useG1Credits: false });
}

/**
 * Antigravity: the allow rule for the session's mailbox command (a safeguard;
 * auto mode already ran it unasked). Null when the path holds a bracket that
 * would break the rule.
 * @param {string} scriptPath
 * @returns {string | null}
 */
export function antigravityMailboxAllowRule(scriptPath) {
  return typeof scriptPath === "string" && scriptPath && !/[()\n]/.test(scriptPath) ? `command(${scriptPath})` : null;
}

/**
 * Antigravity: the flags every launch carries (settings, and the session
 * folder so it can read the prompt file and the agent files).
 * @param {string} dir the session's private folder, inside the project (agy-session-folder.js)
 * @param {string[]} [extraAllow] more allow rules (see antigravitySettingsJson)
 * @returns {string[]}
 */
export function antigravityLaunchFlags(dir, extraAllow = []) {
  // Absolute on purpose: a relative `--add-dir` loses the board's agents (card 1107).
  return ["--settings", antigravitySettingsJson(extraAllow), "--add-dir", path.resolve(dir)];
}

/**
 * Antigravity: a line at the top of the starting-prompt FILE (never the command
 * line) naming the project folder. The session folder sits inside the project
 * so the project is the first workspace; this line settles the model's own
 * choice of working folder after it has read a file from the session folder
 * (card 1107: seen once in three live runs without it).
 * @param {string} projectDir
 * @returns {string}
 */
export function antigravityProjectNote(projectDir) {
  return `Your project folder is ${projectDir}. Run every shell command with that folder as the working folder, and use git there. The other workspace folder is only a private scratch folder holding this file and the board's agent files.`;
}

/**
 * The argv for pty.spawn: the command's own flags, then the agents flags, then
 * the prompt. The agents values and the prompt each travel as their own argv
 * elements — never through shellSplit — so their contents arrive as data.
 * @param {string[]} cmdArgs  the shell-split command after the binary
 * @param {string[]} agentArgs  `["--agents", json]` for Claude, the `-c` pairs for Codex, or []
 * @param {string} prompt
 * @returns {string[]}
 */
export function buildSpawnArgs(cmdArgs, agentArgs, prompt) {
  return [...cmdArgs, ...agentArgs, ...(prompt ? [prompt] : [])];
}

/**
 * Every Claude Code or Codex launch gets the board's agents — fresh or
 * resumed. A resumed conversation does NOT keep the agents it was first
 * started with: Claude's `--agents` are per launch, and Codex's role files
 * live in a temp folder deleted when the old bridge exits. Only an explicit
 * command override is never touched. (A resume carries no prompt, so the
 * caller must hold the spawn until the fetch finishes.)
 * @param {{ agent: string, explicitCmd: string | null }} launch
 */
export function wantsSessionAgents({ agent, explicitCmd }) {
  return (agent === "claude" || agent === "codex" || agent === "antigravity") && !explicitCmd;
}

/**
 * Keep a fresh session's starting prompt off the command line (card e19e0788).
 * `ps` shows every account the full command line, and `pkill -f "<phrase>"`
 * matches it, so a prompt carrying the card's title and text could be killed
 * by another agent's pattern-kill. On Mac and Linux the full prompt goes into
 * a private file and the command line carries only a short pointer to it (plus
 * `--add-dir` for Claude so the read is not a permission prompt). Unchanged:
 * an empty prompt, an explicit command override, and Windows (no `pkill -f`
 * there, and its command line is already budgeted).
 * @param {{ agent: string, platform: string, explicitCmd: string | null, prompt: string, filePath: string }} p
 * @returns {{ prompt: string, flags: string[], fileText: string | null }}
 */
export function promptOffCommandLine({ agent, platform, explicitCmd, prompt, filePath }) {
  // Antigravity takes its starting prompt after `-i`, never as a bare argument.
  if (!prompt || explicitCmd || (agent !== "claude" && agent !== "codex" && agent !== "antigravity")) {
    return { prompt, flags: [], fileText: null };
  }
  if (platform === "win32") {
    return { prompt, flags: agent === "antigravity" ? ["-i"] : [], fileText: null };
  }
  const pointer = startPromptPointer(filePath);
  const dir = filePath.slice(0, Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")));
  // Antigravity's session folder is already passed by antigravityLaunchFlags, so only `-i` is added.
  const flags = agent === "claude" ? [`--add-dir=${dir}`] : agent === "antigravity" ? ["-i"] : [];
  return { prompt: pointer, flags, fileText: prompt };
}
