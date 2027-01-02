#!/usr/bin/env node
// VibeCodes Terminal Bridge — SLICE 1
//
// Runs a command in a node-pty pseudo-terminal on the local machine and pipes it,
// opaquely, over an OUTBOUND WebSocket to the relay. The relay pairs this
// `bridge` leg with a `browser` leg and forwards bytes both ways.
//
//   PTY stdout  --(binary frame)-->  ws  -->  relay  -->  browser
//   browser     --(binary frame)-->  relay  -->  ws  -->  PTY stdin
//   browser     --(text/JSON resize)->  relay -->  ws  -->  pty.resize()
//
// SLICE-1 SCOPE: prove the byte round-trip. Auth/ownership, the signed
// vibecodes:// deep link, the in-app panel, lifecycle limits and signing are
// later slices (see RUN.md / design doc).
//
// Usage:
//   node src/index.js --relay ws://localhost:8787 --session abc123 --cmd "bash"
//
// Flags (env fallback in brackets):
//   --relay   <ws-url>   relay base URL                 [RELAY_URL]   default ws://localhost:8787
//   --session <id>       session id to pair on          [SESSION_ID]  default random
//   --token   <jwt>      app-minted bridge-role token    [BRIDGE_TOKEN] (required by the relay)
//   --cmd     <command>  command to run in the PTY       [BRIDGE_CMD]  default "claude"
//                        (everything after --cmd, or the env string, is shell-split)
//   --cwd     <dir>      the page's suggested project folder [BRIDGE_CWD] — a HINT the bridge
//                        checks on this Mac (card 6b2cb8ac, see folder-resolve.js); the dev/test
//                        --cmd override falls back to process.cwd()
//   --launch-url <url>   a `vibecodes://launch?…` deep link [BRIDGE_LAUNCH_URL]
//                        (the helper uses the env var, so the prompt and token stay off the command line)
//                        Parsed for relay/session/token/cwd — exactly what a packaged
//                        helper's URL-scheme handler hands us (slice 7). It takes
//                        precedence over the individual --relay/--session/--token/--cwd
//                        flags. `--launch-url` MUST come before `--cmd` (which swallows
//                        the rest of argv). Default spawned command stays "claude".
//   --max-seconds <n>    hard self-kill safety cap       [BRIDGE_MAX_SECONDS] default 90000 (25h —
//                        the relay's 24h backstop plus a 1h margin so the bridge never self-kills
//                        before the relay ends the session first)
//   --connect-timeout-ms <n>  fail if relay not open in time  [default 30000]

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import WebSocket from "ws";
import { parseControlMessage } from "./framing.js";
import { createOutputBatcher } from "./output-batcher.js";
import { createCatchupBuffer } from "./catchup-buffer.js";
import { createBusyTracker } from "./busy-tracker.js";
import { isWake, reconnectDelay, endCourtesyMs, WAKE_TICK_MS } from "./link-policy.js";
import { resolveAgentLaunch } from "./resume-cmd.js";
import { autoCompactArgs, parseAutoCompactWindow } from "./auto-compact.js";
import { parseStepUsageScript, saveStepUsageScript, stepUsageScriptDir } from "./step-usage-script.js";
import { agentsForClaudeVersion, ANTIGRAVITY_GUARD_FILE, antigravityGuardCommand, antigravityGuardScript, antigravityAgentFiles, antigravityLaunchFlags, antigravityMailboxAllowRule, buildSpawnArgs, promptOffCommandLine, codexAgentConfigArgs, codexAgentFiles, planClaudeAgents, tomlEscapedString, wantsSessionAgents, antigravityProjectNote } from "./session-agents.js";
import { antigravityConnectorArgs, antigravityConnectorDiffers, antigravityConnectorPlan, antigravityMcpUrl, ANTIGRAVITY_MCP_CONFIG_PARTS } from "./antigravity-connector.js";
import { createPrivateFiles } from "./private-files.js";
import { placeAntigravitySessionFolder } from "./agy-session-folder.js";
import { resolveSpawnDims } from "./spawn-dims.js";
import { checkWorktreeEligibility, worktreeFallbackBanner } from "./worktree-eligibility.js";
import { countAgentSessionsInFolder, decideWorktree, lsofEnv } from "./folder-peers.js";
import { agentNotInstalledBanner } from "./agent-copy.js";
import { setupCommand, setupIntroLines, setupOutroLines, checkSignedIn, setupEndReason } from "./agent-setup.js";
import { resolveResumeFolder, resolveWorkspaceFolder, sanitizeWorkspace } from "./folder-resolve.js";
import { cloneRepo } from "./git-clone.js";
import { checkAgentOptions, programRunner } from "./agent-abilities.js";
import { progressLine, failureLines, earlyExitLine, agentEndLine, promptFolderNote, freshInsteadOfResumeLine, optionLeftOutLine, resumeModelUnknownLine, codexRemoteStoppedLine, copyMadeLines, copyRestoredLine, copyGoneLine, ownCopyNote } from "./bridge-copy.js";
import { antigravityTrusts, createSessionCopies } from "./copy-launch.js";
import { createCodexRemote } from "./codex-remote.js";
import { codexArchived, createSharedCodexServer, unarchiveCodexConversation } from "./codex-server.js";
import { findConversationFolder } from "./transcript-folder.js";
import { agyConversationsDir, agyResumeModel, createAgyConversationFinder } from "./agy-conversation.js";
import { createAgyRemoteControl, splitRemoteControl } from "./agy-remote-control.js";
import { withoutFolderRecordStep } from "../../shared/launch-prompt.mjs";
import { resolveMachineNames } from "../../shared/machine-name.mjs";
import { stripClaudeWorktreeSuffix } from "../../shared/project-path.mjs";
import {
  USAGE_SEND_INTERVAL_MS,
  createUsageReporter,
  locateConversationFile,
  readMainWindowUsage,
} from "./main-window-usage.js";
import { isBinaryInstalled, resolveBinaryOnPath } from "../../shared/binary-check.mjs";
import {
  sanitizeHelperVersion,
  sanitizeMachineLabel,
  sanitizeConversationId,
  ptyExitReason,
} from "../../shared/control-frames.mjs";
import { parseLaunchDeepLink, redactDeepLinkToken } from "../../shared/deep-link.mjs";
import { isRelayHostAllowed } from "../../shared/relay-allowlist.mjs";
import {
  isAttachedFrame,
  isPeerDegradedFrame,
  isPeerReattachedFrame,
  isQuitHelperFrame,
  isChatNudgeFrame,
  encodeBridgeCwdFrame,
  encodeBridgeVersionFrame,
  encodeMsgCountFrame,
  encodeSessionNamedFrame,
} from "../../shared/control-frames.mjs";
import { encodeCarryOnStatusFrame } from "../../shared/carry-on-frames.mjs";
import { routeKeystrokes } from "./keystroke-router.js";
import { reapProcessEscalated } from "../../shared/reap.mjs";
import { killTree } from "../../shared/reap-win.mjs";
import { resolveWindowsPath } from "../../shared/spawn-path.mjs";
import { toSpawnable } from "../../shared/spawnable.mjs";
import { FrameEncryptor, FrameDecryptor, PtyCryptoError } from "../../shared/pty-crypto.mjs";
import { buildChatPass, buildSessionEnvValue, isPeerBridgeFrameType } from "../../shared/peer-message.mjs";
import { createChatHandover } from "./chat-handover.js";
import { CHAT_QUIET_MS } from "./peer-delivery.js";
import { createPictureSender } from "./chat-picture.js";
import { createSessionNamer } from "./session-name.js";
import { agentInstructions, ANTIGRAVITY_SANDBOX_NOTE, createMailbox, sameMachineMessagesSupported, shellPath } from "./local-mail.js";
import {
  antigravityHooksJson,
  CODEX_HOOK_ENV,
  codexHookArgs,
  codexHookCurlConfig,
  createPeerBridge,
  hookSettingsArgs,
  hookSettingsText,
  newHookSecret,
  startHookServer,
} from "./peer-bridge.js";
import { createAgyAttestor } from "./agy-attest.js";
import { createSessionEventLog } from "./session-events.js";
import { postJsonWithRetry, startupFailureLine } from "./startup-fetch.js";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── logging (metadata only — NEVER log stream content) ────────────────────────
const t0 = Date.now();
// Card f4be2981 stage 2: set up once the session id and token are known (below).
/** @type {ReturnType<typeof createSessionEventLog> | null} */
let sessionEvents = null;
function log(level, msg, extra) {
  const rec = { t: ((Date.now() - t0) / 1000).toFixed(2) + "s", level, comp: "bridge", msg, ...extra };
  process.stderr.write(JSON.stringify(rec) + "\n");
  try {
    sessionEvents?.record(level, msg, extra);
  } catch { /* the record must never break the bridge */ }
}

// ── arg parsing ───────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--cmd") {
      // everything after --cmd is the command + its args
      out.cmd = argv.slice(i + 1).join(" ");
      break;
    } else if (a.startsWith("--")) {
      out[a.slice(2)] = argv[++i];
    } else {
      out._.push(a);
    }
  }
  return out;
}

// Minimal, dependency-free shell-ish splitter (handles "double" and 'single' quotes).
function shellSplit(s) {
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  const parts = [];
  let m;
  while ((m = re.exec(s)) !== null) parts.push(m[1] ?? m[2] ?? m[3]);
  return parts;
}

const args = parseArgs(process.argv.slice(2));

// A `vibecodes://launch?…` deep link, when present, is the highest-precedence source
// of relay/session/token/cwd — this is the same string a packaged helper's URL-scheme
// handler will pass us (slice 7). Parse it ONCE; bail clearly if it's malformed.
const LAUNCH_URL = args["launch-url"] || process.env.BRIDGE_LAUNCH_URL || "";
// The helper hands the link over in the environment so the prompt and token never sit on a command line
// (card e19e0788). Remove it here so the agent we start doesn't inherit a second copy of it.
delete process.env.BRIDGE_LAUNCH_URL;
let launched = null;
if (LAUNCH_URL) {
  launched = parseLaunchDeepLink(LAUNCH_URL);
  if (!launched) {
    log("error", "invalid --launch-url (not a vibecodes://launch link)", {
      url: redactDeepLinkToken(LAUNCH_URL),
    });
    process.exit(1);
  }
  // Log the parsed link WITHOUT the token (never log secrets).
  log("info", "using launch deep link", { url: redactDeepLinkToken(LAUNCH_URL) });
}

const RELAY = launched?.relay || args.relay || process.env.RELAY_URL || "ws://localhost:8787";

// ── relay-host ALLOWLIST (load-bearing security gate) ─────────────────────────
// `vibecodes://launch?relay=<HOST>` is fired by ANY web page, and `relay=` is the
// highest-precedence source of RELAY above. Before this gate the bridge dialled
// whatever host it named — an attacker relay then verifies its OWN token, passes
// the R1 `{"t":"attached"}` gate, and streams keystrokes into the spawned `claude`
// PTY (see the Reproduce & Investigate step). Pin the dial target HERE, before
// `new WebSocket()` and before ANY pty.spawn on every path (spawn-first, resume
// after the agents fetch, AND prompt-deferred). Loopback is allowed only when NOT packaged (dev/tests dial
// the Node stand-in on ws://127.0.0.1:<port>); the packaged helper sets
// VIBECODES_PACKAGED=1, so loopback + any non-prod host are rejected in production.
// On reject: log the HOST ONLY (never the token) and exit cleanly, zero spawn.
const ALLOW_LOOPBACK_RELAY = process.env.VIBECODES_PACKAGED !== "1";
if (!isRelayHostAllowed(RELAY, { allowLoopback: ALLOW_LOOPBACK_RELAY })) {
  let host = "unparseable";
  try { host = new URL(RELAY).host; } catch { /* never echo the raw url — may carry a token */ }
  log("error", "relay host not allowed", { host });
  process.exit(1);
}
const SESSION = launched?.session || args.session || process.env.SESSION_ID || `dev-${Math.random().toString(36).slice(2, 10)}`;
const TOKEN = launched?.token || args.token || process.env.BRIDGE_TOKEN || "";
// Codex support (docs/codex-terminal-requirements.md FR-1/FR-2) — which agent
// to spawn. The shared deep-link parser already whitelists this to exactly
// "codex" or absent (see deep-link.mjs's isAgentSafe); re-normalized here as
// defense in depth, same posture as RESUME_ID's re-check below. `BRIDGE_AGENT`
// mirrors BRIDGE_CMD/BRIDGE_MODEL's own dev/test convenience env fallback.
const AGENT = (() => {
  const raw = launched?.agent || process.env.BRIDGE_AGENT;
  return raw === "codex" || raw === "antigravity" ? raw : "claude";
})();
// Session entry chooser — Resume (card cbe60db5, design item 7/F4), LEGACY
// path: a `resume=1` launch (no tracked conversation id) runs
// `claude --continue`, continuing whatever's most recent ON DISK in CWD —
// not necessarily the row the user clicked. See RESUME_ID below for the
// EXACT-CONVERSATION path (rework 5) every row minted after this feature
// carries instead.
// Card 63a60792 (in-app setup): a setup link runs ONLY a fixed installer or the
// agent's own sign-in (agent-setup.js's command table). It ignores the prompt,
// resume, folder, model, effort, worktree, Remote Control and board agents, and
// the link never carries a command: just this one whitelisted word.
const SETUP = ["install", "signin", "signin-code"].includes(launched?.setup) ? launched.setup : null;
const RESUME = !SETUP && !!launched?.resume;
// Exact-conversation Resume (rework 5, card cbe60db5 — Nick's field test: a
// Resume click landed on the wrong conversation because `--continue` doesn't
// know which row was clicked). A validated UUID from a `resume_id=` deep
// link (already UUID-checked by parseLaunchDeepLink; re-checked here as
// defense in depth — same posture as HOST/sanitizeMachineLabel above) names
// the SPECIFIC claude conversation to resume.
const RESUME_ID_ASKED = SETUP ? null : sanitizeConversationId(launched?.resumeId);
// An explicit `--cmd`/`BRIDGE_CMD` override always wins (dev/test
// convenience) — see resolveClaudeLaunch's doc for the full launch-shape
// priority order and the empirical finding behind CONV.
const explicitCmd = args.cmd || process.env.BRIDGE_CMD || null;
// Task c4ca2d95 ("Terminal starting model"): the deep link's `model` param,
// already parse-time validated by the shared module's isSafeModelValue
// (whitespace/shell-metacharacter rejection — see deep-link.mjs). Only ever
// applied by resolveClaudeLaunch on a genuinely fresh session (branch 4) —
// resume/resumeId/explicitCmd never read it. `--model` on the bare CLI
// (BRIDGE_MODEL env, dev/test convenience) mirrors --cmd's own env fallback.
const MODEL = launched?.model || process.env.BRIDGE_MODEL || null;
// The reasoning effort, already parse-time whitelisted by the shared module
// (union of both ladders; each branch re-whitelists its own). Codex (FR-4):
// only on a FRESH launch, alongside MODEL — which, for a Codex launch, is the
// Codex model id the mint resolved. Claude (task 18a37612): `--effort <level>`
// on fresh, --resume and --continue launches. `BRIDGE_EFFORT` env mirrors BRIDGE_MODEL's dev/test fallback.
const EFFORT = launched?.effort || process.env.BRIDGE_EFFORT || null;
// Task d3de150c ("Terminal mode" auto-accept toggle): the deep link's
// `permissionMode` param, already parse-time whitelisted by the shared
// module's isPermissionModeSafe (only the literal "auto" ever
// survives parsing — see deep-link.mjs). Only ever applied by
// resolveClaudeLaunch on a genuinely fresh session (branch 4) — resume/
// resumeId/explicitCmd never read it, same as MODEL above.
// `BRIDGE_PERMISSION_MODE` env mirrors BRIDGE_MODEL's own dev/test
// convenience fallback.
const PERMISSION_MODE = launched?.permissionMode || process.env.BRIDGE_PERMISSION_MODE || null;
// Task 5c8969cc: the deep link's `remoteControl` flag (parse-time whitelisted
// to "1" by the shared module). resolveClaudeLaunch puts `--remote-control`
// straight after `claude` on every Claude branch; Codex and --cmd never read
// it. `BRIDGE_REMOTE_CONTROL=1` mirrors BRIDGE_WORKTREE's dev/test fallback.
const REMOTE_CONTROL = launched?.remoteControl === true || process.env.BRIDGE_REMOTE_CONTROL === "1";
// Concurrent-terminal isolation (QA-flagged fix): the deep link's `worktree`
// boolean (see shared/deep-link.mjs), set by the app whenever this launch
// needs isolation (existing-mode with a known/possibly-shared folder — see
// src/lib/launch-claude-code.ts's CompactPromptEssentials.isolate). Only ever
// applied by resolveClaudeLaunch on a genuinely fresh session (branch 4) —
// resume/resumeId/explicitCmd never read it, same as MODEL/PERMISSION_MODE
// above. `BRIDGE_WORKTREE` env mirrors their own dev/test convenience
// fallback.
const WORKTREE_REQUESTED = !!(launched?.worktree ?? (process.env.BRIDGE_WORKTREE === "1"));
// FOLDER (card 6b2cb8ac). The page's folder is only a HINT: it can be
// another Mac's folder, or missing entirely on a Mac that has never run this
// board. node-pty can't enter a folder that doesn't exist, so the agent used
// to die in ~20ms with a blank terminal (and with no folder at all it started
// at "/", the helper's own folder). The bridge now resolves the real folder ON
// THIS MAC before the agent starts — see folder-resolve.js. Three launch modes:
//   - "direct": an explicit --cmd/BRIDGE_CMD with no prompt (dev/test only).
//     Today's behaviour exactly: spawns first, in the hint or process.cwd().
//   - "resume": the conversation belongs to its folder — it must exist here
//     and pass the same "never /, the home folder or a top-level folder"
//     guard, or the session ends with `folder-missing` / `folder-not-allowed`
//     (checked synchronously below).
//   - "fresh": everything else. The spawn waits for the relay's `attached`
//     frame (R1, as before) and the folder resolution that follows it.
const HINT = launched?.cwd || args.cwd || process.env.BRIDGE_CWD || (explicitCmd ? process.cwd() : null);
// Card 5e654dd1 (Nick, 26 Oct 2026): a resume by conversation id that arrives
// WITHOUT a folder (the session never recorded one) is not refused or quietly
// restarted. The conversation lives in Claude's own transcript store, whose
// lines name the folder it ran in, so find it there and resume it in that
// folder. Only when no transcript exists on this Mac is it a fresh session,
// and then the terminal says so (freshInsteadOfResumeLine).
const TRANSCRIPT_FOLDER =
  !explicitCmd && !HINT && RESUME_ID_ASKED && !launched?.resume
    ? findConversationFolder({ id: RESUME_ID_ASKED, fs, env: process.env, homedir: os.homedir() })
    : null;
const FRESH_INSTEAD_OF_RESUME = !explicitCmd && !HINT && !!RESUME_ID_ASKED && !launched?.resume && !TRANSCRIPT_FOLDER;
const RESUME_ID = FRESH_INSTEAD_OF_RESUME ? null : RESUME_ID_ASKED;
const IS_RESUME = !explicitCmd && !!(RESUME || RESUME_ID);
const LAUNCH_PROMPT = SETUP || RESUME || RESUME_ID_ASKED ? "" : launched?.prompt || "";
const MODE = SETUP ? "setup" : IS_RESUME ? "resume" : explicitCmd && !LAUNCH_PROMPT ? "direct" : "fresh";
// The folder the PTY spawns in: known now for direct/resume, set after the
// resolution for a fresh launch (spawnPty is never called before that).
let CWD = MODE === "direct" ? HINT : null;
/** A resume whose folder isn't on this Mac — ended once the relay link opens. */
let folderFailure = null;
/** The MAIN checkout of a transcript-found resume folder, told to the page once the link is up. */
let resumeFolderForPage = null;
if (MODE === "resume" && TRANSCRIPT_FOLDER) {
  // Resume where the conversation really ran (a worktree if it ran in one),
  // but only ever report/record the main checkout (stripClaudeWorktreeSuffix).
  const main = resolveResumeFolder({ hint: TRANSCRIPT_FOLDER, fs, homedir: os.homedir() });
  if (main.ok) {
    const exact = isDirectoryHere(TRANSCRIPT_FOLDER) ? TRANSCRIPT_FOLDER : main.path;
    CWD = exact;
    resumeFolderForPage = main.path;
    log("info", "resume folder found from Claude's own transcript", { cwd: exact });
  } else {
    folderFailure = { reason: main.reason, detail: null };
    log("warn", "resume folder from the transcript can't be used on this Mac — not spawning", { reason: main.reason });
  }
} else if (MODE === "resume") {
  const res = resolveResumeFolder({ hint: HINT, fs, homedir: os.homedir() });
  if (res.ok) CWD = res.path;
  else {
    folderFailure = { reason: res.reason, detail: null };
    log("warn", "resume folder can't be used on this Mac — not spawning", { cwd: HINT, reason: res.reason });
  }
}
function isDirectoryHere(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
// Task 5b8a3865 (Nick, 5 Sep 2026): a requested worktree is only APPENDED when
// the folder can actually take one. `claude --worktree` branches off HEAD, so
// a git repo with no commits yet (or a folder that isn't a repo at all) made
// Claude Code exit on the spot with "Error creating worktree: Failed to
// resolve base branch HEAD" and the session was dead before the first
// keystroke. Checked in prepareLaunch() once the folder is known, ONLY for a
// genuinely fresh launch (resume/resumeId/explicitCmd never append the flag
// anyway). When the folder can't host a worktree the launch proceeds in the
// main folder and `WORKTREE_FALLBACK_BANNER` is written into the terminal
// ahead of Claude's own output so the user knows the two sessions now share
// the folder.
let WORKTREE_FALLBACK_BANNER = null;
// One conversation id for the whole process: the launch command is built
// before the folder is known (for the relay URL's `conv`) and again after it
// (prepareLaunch, which may add --worktree) — both must name the same id.
const CONV_ID = crypto.randomUUID();
// Options this Mac's Codex or Antigravity can't be given (see agent-abilities.js).
let droppedOptions = [];
const leftOut = (option) => droppedOptions.includes(option);
// Antigravity's model and effort. A resume sends none, and without `--model` agy
// switches to its own default: keepAntigravityModel finds the conversation's.
let agyModel = IS_RESUME ? null : MODEL;
let agyEffort = IS_RESUME ? null : EFFORT;
/** @param {boolean} worktree */
function computeLaunch(worktree) {
  return resolveAgentLaunch({
    agent: AGENT,
    explicitCmd,
    resumeId: RESUME_ID,
    resume: RESUME,
    model: MODEL,
    // FR-4: for a Codex launch MODEL is the Codex model id (mint-resolved); the
    // codex branch reads codexModel/codexEffort, the claude branch reads model —
    // only one fires per AGENT, so passing MODEL to both is safe.
    codexModel: MODEL,
    codexEffort: EFFORT,
    antigravityModel: leftOut("model") ? null : agyModel,
    antigravityEffort: leftOut("model") ? null : agyEffort,
    // Task 18a37612: Claude's `--effort` (the claude branch re-whitelists it;
    // the codex branch never reads this one).
    effort: EFFORT,
    permissionMode: leftOut("auto") ? null : PERMISSION_MODE,
    worktree,
    remoteControl: leftOut("remote-control") ? false : REMOTE_CONTROL,
    mintId: () => CONV_ID,
  });
}
const INITIAL_LAUNCH = computeLaunch(false);
let CMD = INITIAL_LAUNCH.cmd;
// What has to follow the starting prompt (Antigravity's `--remote-control`).
let AFTER_PROMPT = SETUP ? [] : (INITIAL_LAUNCH.tail ?? []);
// Set by buildLaunchArgs: Remote Control is typed into the session, not put on the command line.
let typeRemoteControl = false;
const CONV = INITIAL_LAUNCH.conv;
// Antigravity (card 377f98b6): a fresh session has no id up front (agy picks
// it), so the bridge finds it once agy has written the conversation (see
// agy-conversation.js) and announces it then. A resume by id already has CONV.
let discoveredConv = null;
// The URL-carried bootstrap prompt (deep-link launches only). INERT DATA with two
// hard rules (see docs/terminal-bootstrap-prompt-ux.html + the shared deep-link
// module):
//   1. ARGV SAFETY — it becomes exactly ONE argv element appended after the
//      shell-split CMD (`claude "<prompt>"`), NEVER concatenated into CMD or
//      passed through shellSplit, so hostile characters arrive verbatim as data.
//   2. NO PRE-AUTH EXECUTION (R1) — a prompt-carrying launch defers pty.spawn
//      until the relay confirms the owner-bound token with the `attached`
//      control frame (accept-then-close rejections make ws.onopen meaningless
//      as an auth signal). No frame in time → exit WITHOUT spawning anything.
// A resume launch (legacy `--continue` OR exact-conversation `--resume`)
// never carries a prompt (nothing to bootstrap) — forced empty even if a
// caller somehow sent both, so the resumed command is never followed by a
// stray argv element.
// May gain a short "you're already in <folder>" note once the folder is
// resolved (local argv only — the launch link's budget is untouched).
let PROMPT = LAUNCH_PROMPT;
// Real PTY spawn size (Bug B, card cbe60db5) — see spawn-dims.js's header
// comment for why this can't just be a post-spawn resize for a promptless
// launch. Falls back to the historical 80x24 default when the link didn't
// carry a validated pair (an old app build, a bare CLI run, or a launch that
// raced the browser's own xterm mount).
const { cols: SPAWN_COLS, rows: SPAWN_ROWS } = resolveSpawnDims(launched);
// ── helper-version announcement (release-gate rework 2a) ─────────────────────
// Read the RUNNING helper's own version so the relay/dock can nudge stale
// installs to update. Priority: BRIDGE_HELPER_VERSION (set by the packaged
// Electron helper — terminal/helper/main.js — reading ITS OWN package.json,
// forked through as an env var; single source of truth per 2b) falling back to
// this bridge package's own package.json version for a standalone/dev CLI run
// (no helper wrapper in that path, so there's nothing else to report). Either
// way it's re-validated with the SAME strict x.y.z shape guard the relay/dock
// use, so a malformed value here never reaches the wire as `null` becomes "omit
// the param entirely" (an old-relay-safe no-op) rather than a garbage frame.
function resolveHelperVersion() {
  const fromEnv = sanitizeHelperVersion(process.env.BRIDGE_HELPER_VERSION);
  if (fromEnv) return fromEnv;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
    return sanitizeHelperVersion(pkg.version);
  } catch {
    return null;
  }
}
const HELPER_VERSION = resolveHelperVersion();

// ── machine identity announcement (Nick's sign-off change 2) ─────────────────
// This machine's hostname, sanitized with the SAME rules the relay applies to
// `helperVersion` (bounded, defensive re-validation on every hop — see
// terminal/shared/control-frames.mjs's `sanitizeMachineLabel`). Sent alongside
// `helperVersion` on the SAME relay connect URL so the browser dock can learn
// (and remember) which physical machine a session ran on, and later hide
// Recent rows recorded on a DIFFERENT machine (chooser-data.ts). `null` for an
// unreadable/absurd hostname is an honest omission, never a crash — the relay
// simply has nothing to forward, identical to an old bridge that never sends
// this param at all.
// Card 6b2cb8ac: a Mac's hostname drifts with the network (one MacBook shows
// up as two machines), so the CANONICAL name is the Mac's fixed
// LocalHostName (+ ".local"); the hostname stays as an alias. Every name goes
// to the app with the workspace/folder calls so folder records stay per-Mac.
const MACHINE = resolveMachineNames({
  hostname: os.hostname(),
  platform: process.platform,
  run: (file, runArgs) =>
    require("node:child_process").execFileSync(file, runArgs, {
      encoding: "utf8",
      timeout: 1000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
});
const HOST = MACHINE.canonical ?? sanitizeMachineLabel(os.hostname());

// ── E2EE key delivery (Terminal P2, FR-1) ─────────────────────────────────────
// The bridge has no room in the launch deep link for a 256-bit key — that
// link's params are already within ~5 chars of their length cap for a
// realistic repo-backed launch (see CLAUDE.md's In-App Terminal section and
// deep-link.test.ts), and growing them is an explicit do-not-regress. So the
// bridge instead makes a DIRECT HTTPS call to the VibeCodes app itself (never
// through the relay) using the SAME bridge token it already holds — see
// src/app/api/terminal/session/key/route.ts. `TERMINAL_APP_URL` overrides
// the default for local/dev runs; production has exactly one app origin.
const APP_URL = (process.env.TERMINAL_APP_URL || "").trim() || "https://vibecodes.co.uk";

// Card f4be2981 stage 2: the bridge's own story goes to the app's session
// record too (session-events.js). Only from the packaged helper, or when a
// test points TERMINAL_APP_URL somewhere on purpose, so local test runs never
// post to the live site.
if (process.env.VIBECODES_PACKAGED === "1" || (process.env.TERMINAL_APP_URL || "").trim()) {
  sessionEvents = createSessionEventLog({ appUrl: APP_URL, sid: SESSION, token: TOKEN });
  log("info", "bridge started", { helper: process.env.BRIDGE_HELPER_VERSION || null, pid: process.pid });
}
const E2EE_KEY_FETCH_TIMEOUT_MS = 5000;
/** Which start-up fetches failed for good (shown in the terminal). */
const startupFetchFailed = { key: false, agents: false };

/**
 * Fetch this session's E2EE key from the app. Never throws — any failure
 * (network error, timeout, non-200, `delivered:false`) is treated exactly
 * like "this app/session doesn't support E2EE yet": the caller falls back to
 * a plaintext session (Phase A negotiation, FR-5), the same graceful-degrade
 * shape as a missing helperVersion/host/conv.
 * @returns {Promise<Buffer|null>}
 */
async function fetchE2eeSessionKey() {
  if (!TOKEN || !SESSION) return null;
  // Card f0a13bde follow-up: retried (network errors, time-outs, server
  // errors), and a final failure is reported so the terminal can say so.
  const result = await postJsonWithRetry(
    `${APP_URL.replace(/\/$/, "")}/api/terminal/session/key`,
    { sid: SESSION, token: TOKEN },
    { timeoutMs: E2EE_KEY_FETCH_TIMEOUT_MS },
  );
  if (!result.ok) {
    startupFetchFailed.key = true;
    log("warn", "e2ee key fetch failed — running this session unencrypted", { err: result.reason, attempts: result.attempts });
    return null;
  }
  if (result.attempts > 1) log("info", "e2ee key fetch succeeded after retry", { attempts: result.attempts });
  const body = /** @type {any} */ (result.body);
  // An honest "no key" (session ended, or predates the feature) is not a fault.
  if (!body?.delivered || typeof body.sessionKey !== "string") return null;
  const key = Buffer.from(body.sessionKey, "base64");
  return key.length === 32 ? key : null;
}

// ── The board's agents as real subagents (task 59889027) ────────────────────
// Same off-relay channel and token as the E2EE key above. The definitions can
// be tens of KB, far past the launch link's length cap, so they never travel
// in it. Never throws: any failure launches the session exactly as before.
const SESSION_AGENTS_FETCH_TIMEOUT_MS = 5000;
// Fresh AND resumed launches (a resumed conversation loses its agents).
const WANTS_AGENTS = !SETUP && wantsSessionAgents({ agent: AGENT, explicitCmd });

/** @returns {Promise<unknown>} the endpoint's body, or null */
async function fetchSessionAgents() {
  if (!TOKEN || !SESSION) return null;
  if (!WANTS_AGENTS) return null;
  const result = await postJsonWithRetry(
    `${APP_URL.replace(/\/$/, "")}/api/terminal/session/agents`,
    // `agent` picks the tier models/efforts: Claude's or Codex's.
    { sid: SESSION, token: TOKEN, agent: AGENT },
    { timeoutMs: SESSION_AGENTS_FETCH_TIMEOUT_MS },
  );
  if (!result.ok) {
    startupFetchFailed.agents = true;
    log("warn", "session agents fetch failed — launching without them", { err: result.reason, attempts: result.attempts });
    return null;
  }
  if (result.attempts > 1) log("info", "session agents fetch succeeded after retry", { attempts: result.attempts });
  return result.body;
}

// ── Claude Code's version, for the memory-limit flag (task 5e654dd1) ─────────
// `claude --autocompact` stops the launch on a Claude Code that doesn't know
// it, so the flag is added only when the installed version is read and is
// 2.1.221 or newer. Bounded, never throws: null on any failure (no flag).
const CLAUDE_VERSION_TIMEOUT_MS = 3000;

/** @returns {Promise<string | null>} the `claude --version` output, or null */
function probeClaudeVersion(env) {
  if (AGENT !== "claude" || explicitCmd) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      // Same launch target the real start uses: on Windows an npm install is a
      // `claude.cmd` shim that execFile cannot run by its bare name (without
      // this the probe always failed there and the memory-limit flag was
      // silently never added). Unchanged on a Mac.
      const target = ptySpawnTarget(file, ["--version"], env.PATH);
      const verbatim = typeof target.args === "string"; // the escaped cmd.exe line
      require("node:child_process").execFile(
        target.file,
        verbatim ? [target.args] : target.args,
        { encoding: "utf8", timeout: CLAUDE_VERSION_TIMEOUT_MS, env, windowsHide: true, windowsVerbatimArguments: verbatim },
        (err, stdout) => resolve(err ? null : String(stdout || "")),
      );
    } catch {
      resolve(null);
    }
  });
}

// ── This board's project folder on this Mac (card 6b2cb8ac) ─────────────────
// Same off-relay channel and token as the key/agents fetches. The app answers
// with the board's repo (clone address built server-side), the folder names,
// THIS Mac's saved folders only, and how many other live sessions run on this
// Mac (for the worktree decision). Never throws: null on any failure, and the
// resolver then uses the page's folder only if it exists here.
const WORKSPACE_FETCH_TIMEOUT_MS = 5000;
const FOLDER_RECORD_TIMEOUT_MS = 3000;
// sanitizeWorkspace (folder-resolve.js) checks the answer before it is used.

/** @returns {Promise<import("./folder-resolve.js").Workspace | null>} */
async function fetchWorkspace() {
  if (!TOKEN || !SESSION || MACHINE.names.length === 0) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WORKSPACE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${APP_URL.replace(/\/$/, "")}/api/terminal/session/workspace`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sid: SESSION, token: TOKEN, machineNames: MACHINE.names }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body = await res.json();
    return sanitizeWorkspace(body?.workspace);
  } catch (e) {
    log("warn", "workspace fetch failed — using the page's folder only", { err: String(e?.message || e) });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Save the resolved folder for THIS Mac (every name it goes by). Best effort. */
async function recordFolder(folderPath, how) {
  if (!TOKEN || !SESSION || MACHINE.names.length === 0) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FOLDER_RECORD_TIMEOUT_MS);
  try {
    const res = await fetch(`${APP_URL.replace(/\/$/, "")}/api/terminal/session/folder`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sid: SESSION, token: TOKEN, machineNames: MACHINE.names, path: folderPath, how }),
      signal: controller.signal,
    });
    let confirmed = false;
    if (res.ok) {
      try { confirmed = (await res.json())?.ok === true; } catch { confirmed = false; }
    }
    log(res.ok ? "info" : "warn", "project folder recorded", { how, status: res.status, confirmed });
    return confirmed;
  } catch (e) {
    log("warn", "couldn't record the project folder (the agent's own record step is the backup)", { err: String(e?.message || e) });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// The main window's own usage (card f2a563ca): totals of the conversation's
// calls that no workflow step took, sent hourly and once when the agent exits.
// In-app Claude sessions with a known conversation id only. Best effort, never throws.
async function postMainWindowUsage(body, { signal }) {
  if (!TOKEN || !SESSION) return false;
  try {
    const res = await fetch(`${APP_URL.replace(/\/$/, "")}/api/terminal/session/usage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sid: SESSION, token: TOKEN, ...body }),
      signal,
    });
    log(res.ok ? "info" : "warn", "main window usage sent", { status: res.status, hours: body.hours.length });
    return res.ok;
  } catch (e) {
    log("warn", "couldn't send the main window's usage totals", { err: String(e?.message || e) });
    return false;
  }
}
const USAGE_CONVERSATION_ID = AGENT === "claude" && !explicitCmd ? CONV || RESUME_ID || null : null;
const usageReporter = createUsageReporter({
  conversationId: USAGE_CONVERSATION_ID,
  locate: () => locateConversationFile({ id: USAGE_CONVERSATION_ID, fs, env: process.env, homedir: os.homedir() }),
  read: readMainWindowUsage,
  post: postMainWindowUsage,
  log,
});
let usageTimer = null;
// Set when the agent exits, so the process waits (at most 10 s) for the last send.
let usageFinal = Promise.resolve();

// Codex reads custom agents only from role files (see session-agents.js), so
// a Codex launch writes them to a private temp folder — outside the project
// and ~/.codex — that is removed when this bridge exits, on every exit path
// that runs code. (A SIGKILLed bridge leaves it to the OS temp cleaner.)
// Stage 2 of card 9b5336c1 uses the same folder for everything else that must
// stay off the command line: the peer-hook settings (they hold a secret), the
// messaging note, and a big Windows board's agent prompts (private-files.js).
const privateFiles = createPrivateFiles();
// The Codex role files by name, for the settings a shared-server conversation carries.
let codexAgentsWritten = [];
// The guard's hook command once its file is written; the message hooks file must keep it.
let antigravityGuard = null;
function removeAgentFiles() {
  privateFiles.remove();
}
// Set when some agents had to be left out (Windows only); printed in the
// terminal once, never silent.
let agentNotice = "";
// Windows allows a command line of 32,767 characters; leave room for the rest.
const WINDOWS_COMMAND_LINE_MAX = 30_000;
process.on("exit", removeAgentFiles);

/**
 * The launch flags that hand the CLI the board's agents, or [] (launch as
 * before). Claude Code takes them inline; Codex gets role files.
 * @param {unknown} body
 * @returns {string[]}
 */
function sessionAgentArgs(body) {
  if (!body) return [];
  if (AGENT === "antigravity") {
    const files = antigravityAgentFiles(body);
    if (!files) return [];
    try {
      for (const f of files) privateFiles.writeNested(f.relPath, f.text);
      // The hand-off guard (card ea6519ad), written here so it's there with or without messaging.
      // Its command is for `sh`, so not on Windows.
      if (process.platform !== "win32") {
        privateFiles.writeNested(`.agents/${ANTIGRAVITY_GUARD_FILE}`, antigravityGuardScript());
        antigravityGuard = antigravityGuardCommand(process.execPath);
        privateFiles.writeNested(".agents/hooks.json", antigravityHooksJson({ guardCommand: antigravityGuard, messages: false }));
      }
      // The folder itself is already passed by antigravityLaunchFlags.
      return [];
    } catch (e) {
      log("warn", "couldn't write antigravity agent files — launching without them", { err: String(e?.message || e) });
      removeAgentFiles();
      return [];
    }
  }
  if (AGENT === "codex") {
    const files = codexAgentFiles(body);
    if (!files) return [];
    try {
      const written = files.map(({ name, fileName, toml }) => ({ name, path: privateFiles.write(fileName, toml) }));
      codexAgentsWritten = written;
      return codexAgentConfigArgs(written);
    } catch (e) {
      log("warn", "couldn't write codex agent files — launching without them", { err: String(e?.message || e) });
      removeAgentFiles();
      return [];
    }
  }
  try {
    const used = [...cmdArgs, ...(PROMPT ? [PROMPT] : [])].reduce((n, a) => n + a.length + 3, 0);
    const plan = planClaudeAgents(body, APP_URL.replace(/\/+$/, ""), {
      budget: Math.max(4_000, WINDOWS_COMMAND_LINE_MAX - used),
      pathFor: (fileName) => privateFiles.pathFor(fileName),
    });
    if (!plan) return [];
    for (const f of plan.files) privateFiles.write(f.fileName, f.text);
    if (plan.stubbed.length || plan.dropped.length) {
      log("warn", "board agents don't fit one Windows command line", { inFiles: plan.stubbed.length, leftOut: plan.dropped.length });
      if (plan.dropped.length > 0) {
        agentNotice = `This board has more agents than Windows can start a session with: ${plan.dropped.length} left out (${plan.dropped.join(", ")}).\r\n`;
      }
    }
    // Windows agents moved into files: allow reading that folder, so the agent's first Read is not a "read outside the project" prompt.
    // The `=` form matters: the spaced form would swallow the launch prompt that follows as a second folder.
    const addDir = plan.files.length ? [`--add-dir=${path.dirname(privateFiles.pathFor(plan.files[0].fileName))}`] : [];
    return ["--agents", plan.json, ...addDir];
  } catch (e) {
    log("warn", "couldn't prepare the board's agents — launching without them", { err: String(e?.message || e) });
    removeAgentFiles();
    return [];
  }
}

const MAX_SECONDS = Number(args["max-seconds"] || process.env.BRIDGE_MAX_SECONDS || 90000);
// An agent that exits this soon after spawning "stopped straight away" (card 6b2cb8ac).
// BRIDGE_EARLY_EXIT_MS overrides it for tests only (0 = never "early").
const EARLY_EXIT_MS = (() => {
  const raw = (process.env.BRIDGE_EARLY_EXIT_MS ?? "").trim();
  const n = raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 10000;
})();
// How long a fresh launch waits for the browser leg to be paired before it
// writes its folder progress lines (the relay drops frames with no peer).
const PEER_WAIT_MS = 3000;
const CONNECT_TIMEOUT_MS = Number(args["connect-timeout-ms"] || 30000);
// How long after the socket opens we wait for the relay's `attached` frame before
// giving up (prompt launches only). An OLD relay never sends it → clean exit, no
// spawn — the dock's existing ~8s fallback covers the UX.
const ATTACH_CONFIRM_TIMEOUT_MS = Number(args["attach-confirm-timeout-ms"] || 10000);

// ── verified-kill escalation bounds (the orphaned-`claude` fix) ────────────────
// node-pty's kill() is ONE unverified SIGHUP that `claude` can outlive — and the
// PTY child is its own session/group leader (spawn-helper setsid), so nothing
// implicit ever reaps it. Shutdown now VERIFIES death: SIGHUP → (2s) → SIGTERM →
// (1s) → SIGKILL(+process group), and never exits with the child unconfirmed
// unless the overall hard cap trips. See ../../shared/reap.mjs.
const KILL_HUP_WAIT_MS = 2000;
const KILL_TERM_WAIT_MS = 1000;
const SHUTDOWN_CAP_MS = 5000;

// ws keepalive: a dead relay link (sleep/network drop, no FIN) must not hold a
// session — and its PTY child — alive for hours. Client-side ping only; the ws
// server (and Cloudflare's edge) answers protocol pings automatically.
const PING_INTERVAL_MS = Number(process.env.BRIDGE_PING_INTERVAL_MS || 30000);
const PING_MAX_MISSED = 2;

// ── reconnect budget (fix/terminal-reconnect-reattach) ────────────────────────
// A TRANSIENT relay-link drop (sleep, Wi-Fi blip, missed pongs, a 1006 with no
// FIN) must NOT reap a live `claude`. While the PTY child is alive AND within this
// budget the bridge RECONNECTS to the SAME session (same relay URL + sid + the
// still-valid bridge token) with jittered backoff (1s→2s→4s→8s cap), keeping claude
// running across the gap and resuming the byte pipe on re-attach. THE ONE SHARED
// NUMBER — equal to the relay grace window + the client budget, and < the 300s token
// TTL so the ORIGINAL bridge token is still valid the whole window (no re-mint).
// Reaping still happens on: budget exhausted, claude exits, a real shutdown (parent
// disconnect / SIGTERM / before-quit), or a TERMINAL relay close code (below).
//
// CARD f4be2981 (sessions survive sleep): the default is now NO budget (0). A dropped
// link never kills a live agent; the bridge keeps reconnecting (backoff capped at 30s,
// and at once on wake) until the user ends the session, the agent exits, the helper
// quits or the max-duration cap fires. The attach URL carries hold=1 so the relay
// holds the session the same way. BRIDGE_RECONNECT_MS > 0 is kept only so tests can
// still exercise a bounded budget.
const BRIDGE_RECONNECT_MS = Number(process.env.BRIDGE_RECONNECT_MS || 0);
const NO_DEADLINE = Number.MAX_SAFE_INTEGER;
// Per-attempt open timeout while reconnecting: a hung connect cycles to the next
// attempt instead of stalling the whole budget.
const RECONNECT_ATTEMPT_TIMEOUT_MS = Number(process.env.BRIDGE_RECONNECT_ATTEMPT_TIMEOUT_MS || 10000);
// Relay close codes that are TERMINAL for the bridge — never reconnect on these
// (auth / duplicate failures cannot succeed on retry). Mirrors pairing.js → CLOSE.
// 4001 (PREEMPTED) is terminal too (fix/terminal-bridge-zombie-preemption): a
// newer same-owner bridge attach replaced this leg — reconnecting would only
// steal the session back and flap, so the losing helper shuts down cleanly.
const TERMINAL_CLOSE_CODES = new Set([
  4001 /* PREEMPTED */,
  4002 /* DUP_BRIDGE */,
  4005 /* OWNER_MISMATCH */,
  4006 /* BAD_TOKEN */,
]);
const NORMAL_CLOSURE = 1000;

let [file, ...cmdArgs] = shellSplit(CMD);
// `--agents` (task 59889027) is added once fetchSessionAgents() resolves —
// always before the child spawns: a fresh launch waits for the relay's
// `attached` frame (which comes after the fetch), and a promptless resume
// waits for the fetch itself; see buildSpawnArgs.
let sessionAgentFlags = [];
// The memory limit (task 5e654dd1): `--autocompact N` / `-c model_auto_compact_token_limit=N`,
// computed right after the same fetch (whether or not agents came back) and
// placed before the agents flags, with the prompt still last.
let autoCompactFlags = [];
// Session-to-session messages (card f0a13bde): Claude launches carry `--settings`
// with http hooks that report to this bridge's own loopback listener, Codex
// launches carry pre-approved command hooks; both are told how to message.
let peerHookFlags = [];
// The session's mailbox (see local-mail.js), removed when this bridge exits.
/** @type {ReturnType<typeof createMailbox> | null} */
let mailbox = null;
function closeMailbox() {
  mailbox?.close();
  mailbox = null;
}
process.on("exit", closeMailbox);
// Tells the Mac app who this session is (again once the folder is known).
let sayPeerHello = () => {};
// Antigravity's hook curl config lives in its own owner-only temp folder, removed when this bridge exits.
/** @type {string | null} */
let agyHookDir = null;
process.on("exit", () => {
  if (agyHookDir) { try { fs.rmSync(agyHookDir, { recursive: true, force: true }); } catch { /* ignore */ } }
});
// Antigravity always carries its per-session settings and the session folder
// (setup sessions and explicit commands excepted).
// Extra allow rules for this session's Antigravity settings (the mailbox command).
let antigravityExtraAllow = [];
// ── This session's own copy of the project (card 1187) ──────────────────────
/** The folder the agent runs in when that is its own copy. CWD stays the main folder. */
let RUN_DIR = null;
/** Antigravity trusts folders by exact path, so its copy is named when the main folder is already trusted. */
let copyFlags = [];
/** A fresh Claude launch that carries `--worktree`: the folder it makes is recorded. */
let claudeCopyWanted = false;
const antigravityFlags = () =>
  AGENT === "antigravity" && !explicitCmd && !SETUP ? antigravityLaunchFlags(privateFiles.pathFor(""), antigravityExtraAllow) : [];
const launchFlags = () => [...copyFlags, ...antigravityFlags(), ...autoCompactFlags, ...sessionAgentFlags, ...peerHookFlags];
// ── Codex Remote Control and put-away conversations (card 1187) ──────────────
/** @type {((prompt: string) => string[]) | null} */
let codexScreen = null;
/** @type {ReturnType<typeof createCodexRemote> | null} */
let codexRemote = null;
/** @type {{ leave: () => Promise<void>, note: (id: string, hook?: { source?: string }) => Promise<unknown> } | null} a session with Remote Control off */
let codexTracked = null;
/**
 * argv for the agent. The starting prompt goes into a private file and only a
 * short pointer rides on the command line, so another session's `pkill -f
 * "<phrase from the card>"` can't match it (card e19e0788). If the file can't
 * be written, the prompt stays inline exactly as before.
 */
function buildLaunchArgs() {
  let off = { prompt: PROMPT, flags: /** @type {string[]} */ ([]), fileText: /** @type {string | null} */ (null) };
  if (PROMPT) {
    try {
      off = promptOffCommandLine({
        agent: AGENT,
        platform: process.platform,
        explicitCmd,
        prompt: PROMPT,
        filePath: privateFiles.pathFor("start-prompt.md"),
      });
      if (off.fileText !== null) privateFiles.write("start-prompt.md", off.fileText);
    } catch (e) {
      log("warn", "couldn't write the starting prompt file — keeping it on the command line", { err: String(e?.message || e) });
      off = { prompt: PROMPT, flags: [], fileText: null };
    }
  }
  // A screen on the shared Codex server drops settings given here; codex-remote.js puts them on the conversation.
  if (codexScreen) return codexScreen(off.prompt);
  // Antigravity drops its starting task when `--remote-control` is there too (card 1187).
  const after = splitRemoteControl({ agent: AGENT, hasPrompt: Boolean(PROMPT), tail: AFTER_PROMPT });
  typeRemoteControl = after.typeLater;
  return [...buildSpawnArgs(cmdArgs, [...launchFlags(), ...off.flags], off.prompt), ...after.tail];
}
/**
 * Antigravity only (card 1107): it runs shell commands in the first workspace
 * folder of its list, and the session folder is one, so it lives INSIDE the
 * project (its path starts with the project's, so the project comes first).
 * Fresh launches call this in prepareLaunch once the folder is resolved,
 * resumes at startup (their folder is known). Claude and Codex stay in the
 * system temp folder. Anything already written (the agent files) is carried
 * over. If the folder can't be made, say so: never silent.
 * @param {string} project
 */
function placeAntigravityFolder(project) {
  if (AGENT !== "antigravity" || explicitCmd || SETUP) return;
  const dir = placeAntigravitySessionFolder(project, privateFiles, { log });
  if (dir) {
    // A live session's folder must never look stale to the next launch's sweep.
    const timer = setInterval(() => { try { const now = new Date(); fs.utimesSync(dir, now, now); } catch { /* gone */ } }, 60 * 60 * 1000);
    timer.unref();
  } else {
    agentNotice += "Couldn't make this session's private folder inside the project, so Antigravity may run its commands in the wrong folder.\r\n";
  }
}
// A resume by id waits: its own copy may hold the folder (startResume).
if (MODE === "resume" && CWD && !RESUME_ID) placeAntigravityFolder(CWD);
let spawnArgs = buildLaunchArgs();

/**
 * Whether a FRESH session gets its own copy of the project (decision 8: only
 * when another live session runs on THIS Mac), and whether the folder can
 * host one.
 * @param {string} folder @param {{ isolateHere: boolean, localPeers?: number | null }} opts
 */
function decideCopy(folder, { isolateHere, localPeers = null }) {
  const wanted = decideWorktree({ requested: WORKTREE_REQUESTED, isolateHere, localPeers, explicitCmd });
  if ((localPeers ?? 0) > 0) {
    log("info", "another agent session is already working in this folder on this Mac — starting this one in its own working copy", { count: localPeers });
  }
  if (WORKTREE_REQUESTED && !isolateHere && !wanted) {
    log("info", "worktree isolation requested, but no other live session runs on this Mac — using the main folder");
  }
  const eligibility = wanted ? checkWorktreeEligibility(folder, { run: runGitSync }) : { eligible: true, reason: "ok" };
  return { wanted, eligibility };
}

/**
 * Build the final launch for a FRESH session once its folder is known: the
 * copy decision's note, then the command and argv (with the possibly-noted prompt).
 * @param {string} folder
 * @param {ReturnType<typeof decideCopy>} copy
 */
function prepareLaunch(folder, { wanted, eligibility }) {
  WORKTREE_FALLBACK_BANNER = wanted ? worktreeFallbackBanner(eligibility.reason) : null;
  if (WORKTREE_FALLBACK_BANNER) {
    log("warn", "worktree isolation requested but the folder can't host one — launching in the main folder", {
      cwd: folder,
      reason: eligibility.reason,
    });
  }
  // Only Claude's command changes: it makes its own copy (`--worktree`).
  ({ cmd: CMD } = computeLaunch(wanted && eligibility.eligible));
  claudeCopyWanted = AGENT === "claude" && wanted && eligibility.eligible;
  [file, ...cmdArgs] = shellSplit(CMD);
  // Antigravity: make the session folder inside the project first. The
  // board-connector set-up (card 1109) runs later, in spawnPty right before
  // pty.spawn.
  placeAntigravityFolder(RUN_DIR ?? folder);
  spawnArgs = buildLaunchArgs();
}

/**
 * Other claude/codex/agy processes already working in `folder` on this Mac
 * (card c30487ef), for a FRESH launch only; null when not applicable or the
 * scan failed (the caller then uses today's rule). Read-only: ps + lsof.
 */
function scanLocalPeers(folder) {
  if (IS_RESUME || explicitCmd) return null;
  const { spawnSync } = require("node:child_process");
  const { count, reason } = countAgentSessionsInFolder(folder, {
    platform: process.platform,
    selfPid: process.pid,
    runPs: () => spawnSync("ps", ["-axo", "pid=,comm="], { timeout: 2000, encoding: "utf8" }),
    runLsof: (pids) => spawnSync("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")], { timeout: 2000, encoding: "utf8", env: lsofEnv() }),
    realpath: (p) => fs.realpathSync(p),
  });
  if (count === null) log("info", "couldn't check for other sessions in this folder — using the usual rule", { reason });
  return count;
}

/** The real path of the page's hint, or null (for "did the bridge pick another folder?"). */
function realHint() {
  if (!HINT) return null;
  try {
    return fs.realpathSync(stripClaudeWorktreeSuffix(HINT));
  } catch {
    return null;
  }
}

/** Sync probe for git-clone.js (git/xcode-select/gh): status + error, never throws. */
function runProbeSync(cmd, cmdArgsList, opts = {}) {
  const r = require("node:child_process").spawnSync(cmd, cmdArgsList, {
    env: opts.env,
    timeout: 5000,
    stdio: ["ignore", "ignore", "ignore"],
  });
  return { status: r.status, error: r.error };
}

// ── the known macOS spawn-helper fix ──────────────────────────────────────────
// node-pty ships a `spawn-helper` binary under prebuilds/<platform>-<arch>/.
// On macOS it can land without the executable bit (npm/tar quirks), which makes
// pty.spawn throw EACCES. Re-assert +x before spawning. No-op elsewhere.
function ensureSpawnHelperExecutable() {
  if (process.platform !== "darwin") return;
  try {
    const ptyDir = path.dirname(require.resolve("node-pty"));
    const pkgRoot = path.resolve(ptyDir, "..");
    const plat = `${process.platform}-${process.arch}`;
    const candidates = [
      path.join(pkgRoot, "prebuilds", plat, "spawn-helper"),
      path.join(pkgRoot, "build", "Release", "spawn-helper"),
      path.join(pkgRoot, "build", "Debug", "spawn-helper"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        fs.chmodSync(c, 0o755);
        log("debug", "ensured spawn-helper executable", { path: c });
      }
    }
  } catch (e) {
    log("warn", "could not chmod spawn-helper (continuing)", { err: String(e?.message || e) });
  }
}

// ── git probe for the worktree eligibility gate (task 5b8a3865) ──────────────
// `git` on macOS lives at /usr/bin/git (the Xcode CLT shim), which is on even
// the minimal LaunchServices PATH the helper inherits — so unlike `claude`
// (see resolveSpawnEnv below) no login-shell PATH capture is needed here.
// Bounded (3s) and never throws past the eligibility checker: a null status
// plus `error` is how spawnSync reports "couldn't run at all" (ENOENT/timeout),
// and the checker maps that to a fallback reason rather than a crash.
function runGitSync(gitArgs) {
  const r = require("node:child_process").spawnSync("git", gitArgs, {
    timeout: 3000,
    stdio: ["ignore", "ignore", "ignore"],
  });
  return { status: r.status, error: r.error };
}

// ── PATH resolution for GUI-launched bridges ─────────────────────────────────
// When the helper app is launched by the browser (LaunchServices), it inherits
// macOS's MINIMAL system PATH (/usr/bin:/bin:…) — NOT the user's shell PATH. The
// default command `claude` typically lives in ~/.local/bin or /opt/homebrew/bin,
// so the PTY died instantly with "command not found" (exitCode 1 in ~0.1s) and
// the whole session tore down. Fix: capture the user's LOGIN-shell PATH once
// (like Terminal.app effectively does) and fall back to appending the well-known
// bin dirs. Never fails — worst case we keep the inherited PATH + fallbacks.
function resolveSpawnEnv() {
  const env = { ...process.env, TERM: "xterm-color" };
  if (process.platform === "win32") {
    // No login shell on Windows; re-read the registry PATHs so a tool installed
    // after this process started (Claude's own installer) is still found.
    const merged = resolveWindowsPath({ env, run: require("node:child_process").execFileSync });
    // Windows names it `Path`; keep a single key so the child never sees two.
    for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") delete env[k];
    env.PATH = merged;
    return env;
  }
  let shellPath = "";
  let pathSource = "inherited+fallbacks";
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    // -ilc = interactive login shell → sources .zprofile AND .zshrc, wherever the
    // user set PATH. Markers isolate $PATH from any rc-file banner noise.
    const out = require("node:child_process").execFileSync(
      shell,
      ["-ilc", 'printf "__PATH__%s__END__" "$PATH"'],
      { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] },
    );
    const m = out.match(/__PATH__([\s\S]*)__END__/);
    if (m && m[1].trim()) {
      shellPath = m[1].trim();
      pathSource = "login-shell";
    }
  } catch {
    /* fall through to fallbacks */
  }
  const parts = (shellPath || env.PATH || "").split(":").filter(Boolean);
  for (const extra of [
    path.join(os.homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]) {
    if (!parts.includes(extra)) parts.push(extra);
  }
  env.PATH = parts.join(":");
  log("debug", "resolved spawn PATH", { source: pathSource, dirs: parts.length });
  return env;
}

/**
 * The (file, args) to give node-pty. Mac/Linux: exactly what was asked for.
 * Windows: the resolved full path (node-pty needs one), and an npm `.cmd` shim
 * becomes a direct `node <script>` launch (or an escaped cmd.exe line).
 * @param {string} cmdFile @param {string[]} cmdArgv @param {string | undefined} pathEnv
 */
function ptySpawnTarget(cmdFile, cmdArgv, pathEnv) {
  if (process.platform !== "win32") return { file: cmdFile, args: cmdArgv };
  const resolved = resolveBinaryOnPath(cmdFile, pathEnv);
  if (!resolved) return { file: cmdFile, args: cmdArgv };
  const t = toSpawnable(resolved, cmdArgv, { findNode: () => resolveBinaryOnPath("node", pathEnv) });
  if (t.via !== "direct") log("info", "windows launch via shim", { via: t.via, collapsedNewlines: !!t.collapsedNewlines });
  return { file: t.file, args: t.args };
}

// ── main ──────────────────────────────────────────────────────────────────────
async function main() {
  ensureSpawnHelperExecutable();

  const pty = require("node-pty");

  // Expose shutdown so the top-level catch can tear down (kill the PTY child)
  // instead of process.exit()ing over a live grandchild. Assigned FIRST (the
  // function declaration below is hoisted) so any throw in this body after the
  // PTY spawn still reaps.
  shutdownRef = shutdown;

  let term = null; // spawned lazily: after the relay's `attached` frame (fresh launches and resumes) — R1 gate below
  let ptyExited = false; // set by term.onExit — authoritative "child is dead"
  let pendingResize = null; // a resize that arrived while the spawn was deferred
  let ws = null;
  // Pre-flight "is the agent installed?" check (FR-3): set the moment
  // spawnPty() discovers `file` doesn't resolve on the spawn PATH. Once true,
  // spawnPty() never attempts pty.spawn again — the banner has already been
  // queued (see checkAgentInstalled below); only WHEN the session actually
  // ends differs by launch shape (see the two call sites).
  let agentMissing = false;
  let cachedSpawnEnv = null; // resolveSpawnEnv() does a bounded subprocess call — compute once
  // Terminal P2 (E2EE): re-created fresh on EVERY attach/reconnect in
  // openRelay() below — FR-4's rekey-per-attach requirement. `null` for both
  // for the life of the process whenever E2EE_KEY (outer scope) was never
  // collected, i.e. this session runs in plaintext exactly as before.
  let e2eeEnc = null; // FrameEncryptor — bridge output (b2w)
  let e2eeDec = null; // FrameDecryptor — bridge input (w2b)
  let bytesOut = 0; // PTY -> ws
  let bytesIn = 0; // ws -> PTY
  let open = false;
  let shuttingDown = false;
  let connectTimer = null;
  let maxTimer = null;
  let attachTimer = null;
  let pingTimer = null;
  let missedPongs = 0;
  // Reconnect bookkeeping. `reconnectDeadline === 0` means "link healthy, not
  // reconnecting"; it's set on the first transient drop and cleared once the link
  // is proven healthy again (relay `attached` frame or the first byte).
  let reconnectDeadline = 0;
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  // Whether the relay socket has opened at least once — distinguishes a first-connect
  // failure (exit 1) from a post-connection drop (exit 0) at teardown.
  let openedAtLeastOnce = false;

  function stopKeepalive() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  // PTY output produced before the relay socket is open (e.g. the program's
  // startup banner), flushed on open so the first bytes never lose the race.
  // Bounded (1 MB, oldest dropped first): a long sleep with a busy agent must not
  // grow it without limit. The browser redraws on reattach, so dropping is safe.
  const preOpenBuffer = createCatchupBuffer();

  // Stay-awake signal for the helper (card f4be2981): tells the parent "this agent
  // printed something in the last 2 minutes" and only when that changes.
  const busyTracker = createBusyTracker((busy) => {
    if (process.send && process.channel) {
      try { process.send({ type: "busy", busy }); } catch { /* channel already closing */ }
    }
  });
  const busyTimer = setInterval(() => busyTracker.tick(Date.now()), 15_000);
  busyTimer.unref?.();
  let wakeTimer = null;
  let wakePongPending = false;

  // MITIGATION 2 (Cloudflare free-tier op budget): Nagle-style coalescing for
  // the PTY -> relay leg. `send` closes over the live `ws`/`shuttingDown`
  // bindings so it always targets the CURRENT socket (survives reconnects);
  // if the socket isn't open it falls back to the same preOpenBuffer used
  // pre-batching, so no bytes are dropped across a reconnect gap. TEXT/control
  // frames (via outputBatcher.sendControl, unused by this bridge today but
  // kept for any future outbound control frame) are never buffered.
  const outputBatcher = createOutputBatcher({
    send: (chunk, meta) => {
      // Terminal P2 (E2EE): encrypt the FINAL, already-coalesced chunk right
      // here — the one point every outbound binary WS message actually
      // passes through, so a burst that got merged by the batcher still
      // becomes exactly ONE AEAD frame on the wire (encrypting earlier, per
      // onData chunk, would let the batcher concatenate several independent
      // frames into one message — see term.onData's comment above).
      // e2eeEnc always reflects the CURRENT attach (reset in openRelay() on
      // every reconnect), so a chunk re-queued from preOpenBuffer after a
      // reconnect is encrypted with the NEW attach's subkey, never the old.
      // Only encrypt when actually sending now — buffering the PLAINTEXT
      // chunk when the socket isn't open avoids burning a nonce on a frame
      // that's discarded here (it's re-encrypted for real when re-queued).
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(meta.binary && e2eeEnc ? e2eeEnc.encrypt(chunk) : chunk, { binary: meta.binary });
      } else if (!shuttingDown) {
        preOpenBuffer.push(chunk);
      }
    },
  });

  // ── This session's own copy of the project (card 1187) ────────────────────
  /** @type {ReturnType<typeof createSessionCopies> | null} */
  let copiesMade = null;
  const sessionCopies = () =>
    (copiesMade ||= createSessionCopies({ agent: AGENT, id: CONV_ID, env: (cachedSpawnEnv ||= resolveSpawnEnv()), log }));
  /** Work in a copy instead of the main folder. */
  function enterCopy(mainDir, runDir) {
    RUN_DIR = runDir;
    copyFlags = AGENT === "antigravity" && antigravityTrusts(mainDir, os.homedir()) ? ["--add-dir", runDir] : [];
  }
  /** Codex and Antigravity can't make a copy themselves (`claude --worktree` does): make theirs. */
  async function makeOwnCopy(folder, copy) {
    if (AGENT === "claude" || !copy.wanted || !copy.eligibility.eligible) return null;
    const made = await sessionCopies().make(folder);
    if (!made.ok) {
      copy.eligibility = { eligible: false, reason: made.reason };
      return null;
    }
    writeLines(copyMadeLines({ id: CONV_ID, branch: made.branch }));
    enterCopy(folder, made.runDir);
    return made;
  }
  /** A resumed conversation goes back into the copy it ran in, set up again if it was tidied away. */
  async function reopenOwnCopy() {
    if (explicitCmd || !RESUME_ID || !CWD) return;
    const main = stripClaudeWorktreeSuffix(CWD);
    const found = await sessionCopies().reopen({ conversationId: RESUME_ID, project: main });
    if (found.kind === "gone") writeLines(copyGoneLine());
    if (found.kind !== "ready") return;
    sessionCopies().seen(RESUME_ID);
    if (found.restored) writeLines(copyRestoredLine(found));
    // Claude finds its own folder again; the others have to be started in it.
    if (AGENT !== "claude") {
      CWD = main;
      enterCopy(main, found.runDir);
    } else if (TRANSCRIPT_FOLDER && isDirectoryHere(TRANSCRIPT_FOLDER)) {
      CWD = TRANSCRIPT_FOLDER;
    }
  }
  let resumeStarted = false;
  /** A resume by id: find its copy first, then start. */
  async function startResume() {
    if (resumeStarted || term || shuttingDown) return;
    resumeStarted = true;
    await reopenOwnCopy();
    if (shuttingDown) return;
    if (CWD) {
      placeAntigravityFolder(RUN_DIR ?? CWD);
      spawnArgs = buildLaunchArgs();
    }
    spawnPty();
  }

  // Antigravity conversation id (card 377f98b6). Polls for the conversation
  // file that names this session's own private folder; once found, tells the
  // page with the same bridge-version frame Claude's id travels in (the page
  // records it on the session row), and every later reconnect carries it in the
  // relay URL. A resume by id (CONV set) already announced it, so it never polls.
  let agyWatchTimer = null;
  let agyWatchStartedAt = 0;
  const AGY_WATCH_LIMIT_MS = 20 * 60 * 1000;
  let agyFinder = null;
  // Card 1187: types `/remote-control` into a new Antigravity session once its task has begun.
  /** @type {ReturnType<typeof createAgyRemoteControl> | null} */
  let remoteControlTyper = null;
  function announceConversation(id) {
    discoveredConv = id;
    copiesMade?.seen(id);
    log("info", "conversation id found", { conv: id });
    remoteControlTyper?.conversationFound();
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { outputBatcher.sendControl(encodeBridgeVersionFrame(HELPER_VERSION, HOST, id)); } catch { /* the next reconnect carries it in the URL */ }
    }
  }
  function agyWatchTick() {
    if (!agyFinder || discoveredConv) return stopAgyConversationWatch(false);
    // Don't keep re-reading conversation files for the whole session: give up
    // the polling after a while (the look at exit still happens).
    if (Date.now() - agyWatchStartedAt > AGY_WATCH_LIMIT_MS) {
      remoteControlTyper?.leaveOff("conversation-not-found");
      return stopAgyConversationWatch(false);
    }
    let id = null;
    try { id = agyFinder.find(); } catch (e) { log("warn", "antigravity conversation lookup failed", { err: String(e?.message || e) }); }
    if (id) { stopAgyConversationWatch(false); announceConversation(id); }
  }
  function startAgyConversationWatch(spawnedAt) {
    if (AGENT !== "antigravity" || explicitCmd || SETUP || CONV || agyFinder || !privateFiles.dir) return;
    agyFinder = createAgyConversationFinder({
      dir: agyConversationsDir(os.homedir()),
      marker: path.basename(privateFiles.dir),
      sinceMs: spawnedAt,
    });
    agyWatchStartedAt = Date.now();
    agyWatchTimer = setInterval(agyWatchTick, 3000);
    agyWatchTimer.unref();
  }
  /** @param {boolean} lastLook one more look first (agy may write its file as it quits) */
  function stopAgyConversationWatch(lastLook) {
    if (agyWatchTimer) { clearInterval(agyWatchTimer); agyWatchTimer = null; }
    if (lastLook && agyFinder && !discoveredConv) {
      try { const id = agyFinder.find(); if (id) discoveredConv = id; } catch { /* best effort */ }
      if (discoveredConv) log("info", "antigravity conversation id found at exit", { conv: discoveredConv });
      copiesMade?.seen(discoveredConv);
    }
  }

  /** Write lines into the terminal stream (buffered until the link is open). */
  function writeLines(text) {
    if (!text) return;
    const buf = Buffer.from(text, "utf8");
    bytesOut += buf.length;
    outputBatcher.queueBinary(buf);
  }

  // A resume whose folder isn't on this Mac: the line goes out the moment the
  // relay link opens, and the session ends there (see the ws "open" handler).
  if (folderFailure) {
    writeLines(failureLines(folderFailure, { home: os.homedir(), agent: AGENT, folder: HINT }).join(""));
  }

  // Whether the browser leg is paired right now (peer-reattached / -degraded).
  let peerPaired = false;
  /** @type {Array<() => void>} */
  let peerWaiters = [];
  function waitForPeer(ms) {
    if (peerPaired) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        peerWaiters = peerWaiters.filter((w) => w !== done);
        resolve();
      }
      peerWaiters.push(done);
    });
  }

  /**
   * One short, best-effort reconnect whose only job is to tell the relay the
   * session ended on purpose (a 1000 close with the reason), so the browser
   * shows the real reason instead of waiting for a Mac that is never coming back.
   */
  function courtesyClose(why, ms) {
    return new Promise((resolve) => {
      let done = false;
      let cws = null;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(cap);
        try { cws?.terminate(); } catch { /* ignore */ }
        resolve();
      };
      const cap = setTimeout(finish, ms);
      const attempt = () => {
        if (done) return;
        let opened = false;
        let retryQueued = false;
        const retrySoon = () => {
          if (retryQueued || done) return;
          retryQueued = true;
          const t = setTimeout(attempt, 1000);
          t.unref?.();
        };
        try { cws = new WebSocket(url); } catch { retrySoon(); return; }
        cws.on("open", () => {
          opened = true;
          try { cws.close(1000, why); } catch { /* ignore */ }
          setTimeout(finish, 300);
        });
        // ws emits "error" and then "close" for a FAILED connect, so "close" alone
        // must not end the attempt window: only a close after a real open does.
        cws.on("close", () => { if (opened) finish(); else retrySoon(); });
        cws.on("error", () => { /* the close that follows decides */ });
      };
      attempt();
    });
  }

  function shutdown(code, why) {
    if (shuttingDown) return;
    shuttingDown = true;
    // Before the record's last lines are sent.
    remoteControlTyper?.end();
    clearTimeout(reconnectTimer);
    clearTimeout(connectTimer);
    stopKeepalive();
    const courtesy = !open && openedAtLeastOnce
      ? (Number(process.env.BRIDGE_END_COURTESY_MS) || endCourtesyMs(why))
      : 0;
    if (courtesy > 0) {
      log("info", "relay link is down — one short attempt to report the end", { why, ms: courtesy });
      courtesyClose(why, courtesy).finally(() => finishShutdown(code, why));
      return;
    }
    finishShutdown(code, why);
  }

  function finishShutdown(code, why) {
    removeAgentFiles();
    closeMailbox();
    clearInterval(busyTimer);
    clearInterval(wakeTimer);
    busyTracker.stop();
    clearTimeout(connectTimer);
    clearTimeout(maxTimer);
    clearTimeout(attachTimer);
    clearTimeout(reconnectTimer);
    stopKeepalive();
    // Flush any coalesced PTY output still buffered so the last bytes before
    // shutdown (e.g. a command's final output) aren't lost mid-coalesce-window.
    outputBatcher.flush();
    log("info", "shutting down", { why, bytesOut, bytesIn });
    // Send the record's last lines now; the kill steps below take long enough.
    const eventsSent = Promise.race([
      sessionEvents?.flush() ?? Promise.resolve(),
      new Promise((r) => setTimeout(r, 1500).unref()),
    ]);
    // Note when the copy was last used; the helper decides later whether it can go.
    const copyNoted = Promise.race([
      copiesMade?.ended({ codexHome: cachedSpawnEnv?.CODEX_HOME || path.join(os.homedir(), ".codex") }) ?? Promise.resolve(),
      new Promise((r) => setTimeout(r, SHUTDOWN_CAP_MS).unref()),
    ]);
    // Stops this session's work on the shared Codex server and leaves it.
    const codexLeft = Promise.race([
      codexRemote?.close() ?? Promise.resolve(),
      new Promise((r) => setTimeout(r, SHUTDOWN_CAP_MS).unref()),
    ]);
    try { ws?.close(1000, why); } catch { /* ignore */ }
    // Record the code first: with NO PTY (a blocked prompt launch) the event
    // loop can drain before the unref'd hard-exit timer fires, and the process
    // then exits naturally — exitCode makes that natural exit carry the right
    // status.
    process.exitCode = code;
    // give sockets a tick to flush their close frame, then exit
    const exitSoon = () => {
      // Only once Codex is gone, so a conversation isn't moved while it is still being written.
      const codexPutAway = Promise.race([
        codexTracked?.leave().catch((e) => log("warn", "couldn't put the codex conversations away", { err: String(e?.message || e) })) ?? Promise.resolve(),
        new Promise((r) => setTimeout(r, SHUTDOWN_CAP_MS).unref()),
      ]);
      Promise.all([usageFinal, eventsSent, codexLeft, copyNoted, codexPutAway]).then(() => setTimeout(() => process.exit(code), 200).unref());
    };

    // No PTY (blocked prompt launch): nothing to kill, just the short flush window.
    if (!term) {
      try { term?.kill(); } catch { /* ignore */ }
      exitSoon();
      return;
    }

    // Verified-kill escalation (the orphaned-`claude` fix). The old code fired
    // ONE unverified SIGHUP and hard-exited 200ms later; a child that ignores
    // SIGHUP (claude does) survived as an orphan because it is its own session/
    // group leader (spawn-helper setsid). Now: SIGHUP → SIGTERM → SIGKILL(+the
    // child's process group), and we do NOT exit until the child is confirmed
    // dead or the SIGKILL has been sent. The escalation's own (ref'd) poll
    // timers keep the event loop alive; SHUTDOWN_CAP_MS is the hard stop.
    const pid = term.pid;
    const hardCap = setTimeout(() => {
      log("warn", "shutdown hard cap reached — exiting", { ms: SHUTDOWN_CAP_MS, pid });
      process.exit(code);
    }, SHUTDOWN_CAP_MS);
    // Windows: the same "verify, then escalate" idea, as a whole-tree taskkill.
    reapProcessEscalated(pid, {
      hupWaitMs: KILL_HUP_WAIT_MS,
      termWaitMs: KILL_TERM_WAIT_MS,
      isDead: () => ptyExited,
      onStage: (stage) => log("warn", "pty kill escalated", { stage, pid }),
    })
      .then((res) => {
        if (res.confirmedDead) {
          if (res.stage !== "already-dead") log("info", "pty child confirmed dead", { pid, stage: res.stage });
        } else {
          log("error", "pty child NOT confirmed dead after SIGKILL", { pid });
        }
        clearTimeout(hardCap);
        exitSoon();
      })
      .catch((e) => {
        log("error", "pty kill escalation failed — sending SIGKILL", { pid, err: String(e?.message || e) });
        if (process.platform === "win32") {
          killTree(pid);
        } else {
          try { process.kill(-pid, "SIGKILL"); } catch { /* ignore */ }
          try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ }
        }
        clearTimeout(hardCap);
        exitSoon();
      });
  }

  /**
   * Pre-flight "is the chosen agent actually installed?" (FR-3): checks the
   * SAME PATH the real spawn below will use. On a miss, queues ONE calm
   * banner line into the output stream (never `command not found`) and sets
   * `agentMissing` so spawnPty() never attempts pty.spawn. Runs exactly once
   * — cheap the second time either way since spawnPty() itself no-ops once
   * `agentMissing` is set.
   * @returns {boolean} true iff the agent resolved and spawning may proceed
   */
  function checkAgentInstalled() {
    cachedSpawnEnv = cachedSpawnEnv || resolveSpawnEnv();
    if (isBinaryInstalled(file, cachedSpawnEnv.PATH)) return true;
    agentMissing = true;
    log("error", "agent binary not found on PATH — not spawning", { agent: AGENT, file });
    const banner = Buffer.from(agentNotInstalledBanner(AGENT), "utf8");
    bytesOut += banner.length;
    outputBatcher.queueBinary(banner);
    return false;
  }

  // Antigravity: add the board connector to its config before it starts, so
  // the agent never runs `agy mcp add` itself (red "operation not permitted"
  // in its sandbox). Once per process, bounded, warn-and-continue (card c215bb35).
  let connectorChecked = false;
  function ensureAntigravityConnector(env) {
    if (connectorChecked || AGENT !== "antigravity" || explicitCmd || SETUP) return;
    connectorChecked = true;
    try {
      const mcpUrl = antigravityMcpUrl(APP_URL);
      let text = null;
      try {
        text = fs.readFileSync(path.join(os.homedir(), ...ANTIGRAVITY_MCP_CONFIG_PARTS), "utf8");
      } catch { /* missing or unreadable: the plan adds it */ }
      if (antigravityConnectorDiffers(text, mcpUrl)) {
        log("info", "antigravity board connector points elsewhere — left as is");
      }
      if (antigravityConnectorPlan(text, mcpUrl) !== "add") return;
      const target = ptySpawnTarget(file, antigravityConnectorArgs(mcpUrl), env.PATH);
      const verbatim = typeof target.args === "string";
      require("node:child_process").execFileSync(target.file, verbatim ? [target.args] : target.args, {
        env,
        timeout: 10000,
        stdio: "ignore",
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
      });
      log("info", "antigravity board connector added");
    } catch (e) {
      log("warn", "couldn't add the antigravity board connector — launching anyway", { err: String(e?.message || e) });
    }
  }

  /**
   * Spawn the PTY and wire its handlers. Called immediately only for a
   * promptless launch that wants no board agents (an explicit command); a
   * resume waits for the agents fetch, and a prompt-carrying launch spawns ONLY
   * after the relay's `attached` confirmation (R1 — see below).
   * The prompt is one argv element in `spawnArgs`; it is deliberately NOT
   * logged (only its length is).
   */
  // Declared before spawnPty() on purpose: the pty output handler reads it, and
  // a promptless launch calls spawnPty() before the message helper below is built
  // (a `let` further down would throw "before initialization" and lose that output).
  /** @type {ReturnType<typeof createPeerBridge> | null} */
  let peerBridge = null;
  // Team chat hand-over (card 1158): null until the message helper below is built.
  /** @type {ReturnType<typeof createChatHandover> | null} */
  let chatHandover = null;
  // What a shared-server conversation needs that a normal launch puts on the command line.
  const codexSettings = { curlrcPath: null, note: null, autoCompactWindow: null, sessionVars: {} };
  // "no" until the first spawn; then "preparing", then "done".
  let codexPrepared = "no";
  const wantsCodexRemote = () => AGENT === "codex" && REMOTE_CONTROL && !leftOut("remote-control") && !explicitCmd && !SETUP;
  // "no" until the first spawn; then "checking", then "done".
  let optionsChecked = "no";
  /** The model a resumed Antigravity conversation last used, looked up once its folder is known. */
  function keepAntigravityModel(cwd) {
    agyModel = agyResumeModel({ resumeId: RESUME_ID, cwd, homedir: os.homedir() });
    log("info", "antigravity model to resume on", { model: agyModel });
    if (!agyModel) writeLines(`${resumeModelUnknownLine()}\r\n`);
  }
  /** What was asked for that this Mac's Codex or Antigravity may not be able to do; null when nothing was. */
  function optionsToCheck(cwd) {
    if ((AGENT !== "codex" && AGENT !== "antigravity") || explicitCmd || SETUP) return null;
    // Only a fresh session is given auto mode or a picked model; a resumed
    // Antigravity one is given the model it already had.
    const fresh = !RESUME && !RESUME_ID;
    if (!fresh && AGENT === "antigravity") keepAntigravityModel(cwd);
    const asked = {
      auto: fresh && PERMISSION_MODE === "auto",
      remoteControl: REMOTE_CONTROL,
      model: AGENT === "antigravity" ? agyModel : null,
      effort: AGENT === "antigravity" ? agyEffort : EFFORT,
    };
    return asked.auto || asked.remoteControl || asked.model ? asked : null;
  }
  /** The version frame again, naming what was left out, so the page shows no false badge. */
  function sendDroppedOptions() {
    if (droppedOptions.length === 0 || !ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      outputBatcher.sendControl(encodeBridgeVersionFrame(HELPER_VERSION, HOST, CONV ?? discoveredConv, !!E2EE_KEY, droppedOptions));
    } catch { /* the next reconnect sends it */ }
  }
  /** Ask the program what it can do, leave the rest out and say so; then spawn. */
  async function checkOptions(cwd, asked) {
    optionsChecked = "checking";
    try {
      const run = programRunner({
        execFile: require("node:child_process").execFile,
        target: (args) => ptySpawnTarget(file, args, cachedSpawnEnv.PATH),
        env: cachedSpawnEnv,
      });
      const can = await checkAgentOptions({ agent: AGENT, ...asked, run });
      if (shuttingDown) return;
      const resumed = !!(RESUME || RESUME_ID);
      if (can.dropped.length > 0) {
        droppedOptions = can.dropped;
        log("warn", "options this program can't be given were left out", { agent: AGENT, dropped: can.dropped });
      }
      // Also when nothing was dropped but a resume found its model: the first
      // command was built before it was known.
      if (can.dropped.length > 0 || (resumed && can.model)) {
        const launch = computeLaunch(false);
        CMD = launch.cmd;
        AFTER_PROMPT = launch.tail ?? [];
        [file, ...cmdArgs] = shellSplit(CMD);
        // Codex's full screen would hide the note, so this one time it starts inline.
        if (can.inline) cmdArgs = [...cmdArgs, "--no-alt-screen"];
        spawnArgs = buildLaunchArgs();
        for (const option of can.dropped) {
          writeLines(`${optionLeftOutLine(option, { agent: AGENT, model: asked.model, effort: asked.effort, resumed })}\r\n`);
        }
        sendDroppedOptions();
      }
    } catch (e) {
      log("warn", "couldn't check what the program can do", { err: String(e?.message || e) });
    }
    optionsChecked = "done";
    spawnPty(cwd);
  }
  /** Whether something has to happen before Codex can start. */
  function codexNeedsPreparing() {
    if (AGENT !== "codex" || explicitCmd || SETUP) return false;
    cachedSpawnEnv = cachedSpawnEnv || resolveSpawnEnv();
    return true;
  }
  /** With Remote Control off: note the session, so what it starts is put away when it ends. */
  async function trackCodex() {
    const server = createSharedCodexServer({ env: cachedSpawnEnv, log });
    // An archive still owed from last time must not happen under a resumed session.
    if (RESUME_ID) await server.keep(RESUME_ID);
    const tracked = await server.track(SESSION);
    if (!tracked.ok) {
      log("warn", "this codex session's conversations won't be put away when it ends", { reason: tracked.reason });
      return;
    }
    codexTracked = tracked;
    if (RESUME_ID) await tracked.note(RESUME_ID, { source: "resume" });
  }
  /** Join the shared server for Remote Control, or note the session and bring a put-away conversation back; then spawn. */
  async function prepareCodex(cwd) {
    codexPrepared = "preparing";
    try {
      if (wantsCodexRemote()) {
        const main = RUN_DIR ? CWD : stripClaudeWorktreeSuffix(cwd);
        const remote = createCodexRemote({ sessionId: SESSION, env: cachedSpawnEnv, log });
        codexRemote = remote;
        const started = await remote.start({
          cmdArgs,
          mainDir: main,
          runDir: cwd,
          ...codexSettings,
          agents: codexAgentsWritten,
          name: [WORKSPACE?.label, path.basename(main)].filter(Boolean).join(" \u00b7 "),
        });
        if (started.ok) {
          codexScreen = started.screenArgs;
          spawnArgs = buildLaunchArgs();
          log("info", "codex remote control: joined the shared server", {});
        } else {
          codexRemote = null;
          log("warn", "codex remote control left out", { reason: started.reason });
          // Codex's full screen would hide the note, so this one time it starts inline.
          if (!cmdArgs.includes("--no-alt-screen")) cmdArgs = [...cmdArgs, "--no-alt-screen"];
          spawnArgs = buildLaunchArgs();
          writeLines(`${optionLeftOutLine("remote-control", { agent: AGENT })}\r\n`);
        }
      }
      if (!codexScreen) await trackCodex().catch((e) => log("warn", "couldn't note the codex session", { err: String(e?.message || e) }));
      if (!codexScreen && RESUME_ID && codexArchived(RESUME_ID, cachedSpawnEnv)) {
        const ok = await unarchiveCodexConversation(RESUME_ID, { env: cachedSpawnEnv });
        log(ok ? "info" : "warn", "brought the put-away codex conversation back", { ok });
      }
    } catch (e) {
      log("warn", "couldn't prepare codex", { err: String(e?.message || e) });
    }
    codexPrepared = "done";
    spawnPty(cwd);
  }
  /** A Codex conversation has had a turn (reported by its hooks). */
  function codexConversationSeen(id, hook) {
    if (codexRemote?.owns(id)) codexRemote.conversationSeen(id);
    codexTracked?.note(id, hook).catch((e) => log("warn", "couldn't note the codex conversation", { err: String(e?.message || e) }));
    copiesMade?.seen(id);
    // Resume has to name it: `resume --last` skips conversations run in a copy.
    if (!CONV && !discoveredConv) announceConversation(id);
  }
  function spawnPty(cwd = RUN_DIR ?? CWD) {
    if (term || shuttingDown || agentMissing || folderFailure) return;
    if (!cwd) {
      // Never "/" or the helper's own folder (card 6b2cb8ac): no folder, no spawn.
      log("error", "no project folder resolved — not spawning");
      if (open) shutdown(1, "folder-lookup-failed");
      return;
    }
    if (!checkAgentInstalled()) {
      // Nothing to spawn — FR-3: no `command not found`, no half-started
      // session. For a PROMPT-carrying launch this runs after the relay's
      // `attached` frame, so the socket is already open and the banner (just
      // queued above) can be flushed and the session ended right away. For a
      // PROMPTLESS launch this runs BEFORE the relay socket ever opens (see
      // the top-level promptless spawnPty() calls) — the banner is queued
      // into preOpenBuffer instead, `open` is still false here, so we simply
      // return and let the normal flow continue to openRelay(); the ws
      // "open" handler below flushes the banner and ends the session once
      // both have happened (it checks `agentMissing` for exactly this case).
      if (open) shutdown(1, "agent-not-installed");
      return;
    }
    if (codexPrepared === "preparing" || optionsChecked === "checking") return;
    const asked = optionsChecked === "no" ? optionsToCheck(cwd) : null;
    if (asked) {
      cachedSpawnEnv = cachedSpawnEnv || resolveSpawnEnv();
      void checkOptions(cwd, asked);
      return;
    }
    if (codexPrepared === "no" && codexNeedsPreparing()) {
      void prepareCodex(cwd);
      return;
    }
    ensureAntigravityConnector(cachedSpawnEnv); // after the session folder exists, right before the spawn
    log("info", "spawning PTY", {
      file,
      args: cmdArgs,
      cwd,
      promptChars: PROMPT.length,
      cols: SPAWN_COLS,
      rows: SPAWN_ROWS,
    });
    // Never silent when the Antigravity session folder couldn't go inside the project.
    if (AGENT === "antigravity" && agentNotice) writeLines(agentNotice);
    let spawned;
    try {
      const target = ptySpawnTarget(file, spawnArgs, cachedSpawnEnv.PATH);
      spawned = pty.spawn(target.file, target.args, {
        name: "xterm-color",
        cols: SPAWN_COLS,
        rows: SPAWN_ROWS,
        cwd,
        env: cachedSpawnEnv,
      });
    } catch (e) {
      log("error", "PTY spawn failed", { err: String(e?.message || e) });
      if (open) shutdown(1, "spawn-failed");
      else process.exit(1);
      return;
    }
    term = spawned;
    const spawnedAt = Date.now();
    if (typeRemoteControl) {
      remoteControlTyper = createAgyRemoteControl({
        writePty: (d) => { if (term) term.write(d); },
        screenSize: () => (term ? { cols: term.cols, rows: term.rows } : null),
        // Peer messages (Mac app only) wait while the command goes in.
        hold: () => (peerBridge ? peerBridge.holdTyping() : () => {}),
        boxEmptied: () => peerBridge?.boxEmptied(),
        log,
      });
      // With no session folder the conversation can never be found.
      if (!privateFiles.dir) remoteControlTyper.leaveOff("no-session-folder");
    }
    startAgyConversationWatch(spawnedAt);
    if (AGENT === "claude" && !explicitCmd && !SETUP) {
      const main = stripClaudeWorktreeSuffix(CWD ?? cwd);
      if (CONV) {
        sessionCopies().noteClaude({ sessionId: CONV, project: main });
        sessionCopies().seen(CONV);
      }
      if (claudeCopyWanted) sessionCopies().watchClaudeCopy(main, CONV_ID);
    }
    if (USAGE_CONVERSATION_ID && !usageTimer) {
      usageTimer = setInterval(() => void usageReporter.send(), USAGE_SEND_INTERVAL_MS);
      usageTimer.unref();
    }

    // Tell the supervising helper (if any) which pid to verify-kill should WE
    // die uncleanly (a SIGKILL'd bridge can run no cleanup — matrix row c).
    // Standalone CLI runs have no IPC channel; this is a guarded no-op there.
    if (process.send && process.channel) {
      try {
        process.send({ type: "pty-pid", pid: spawned.pid });
      } catch { /* channel already closing */ }
    }

    // PTY -> relay (binary, verbatim). Coalesced (MITIGATION 2) — see
    // outputBatcher above; a quiet line still goes out immediately. Terminal
    // P2 (E2EE) encrypts in the batcher's own `send` callback below, NOT
    // here — encrypting per-onData-chunk would let the batcher's coalescing
    // concatenate several independent AEAD frames into one WS message, which
    // the one-frame-per-message wire format can't represent.
    // Task 5b8a3865: the "your sessions share this folder" note goes out FIRST,
    // through the same batcher (so it's coalesced/encrypted like any other
    // output and buffered pre-open like a startup banner), ahead of whatever
    // Claude Code prints. Written once, only on a fallback launch.
    if (WORKTREE_FALLBACK_BANNER) {
      const banner = Buffer.from(WORKTREE_FALLBACK_BANNER, "utf8");
      bytesOut += banner.length;
      outputBatcher.queueBinary(banner);
    }

    term.onData((data) => {
      const buf = Buffer.from(data, "utf8");
      bytesOut += buf.length;
      busyTracker.output(Date.now());
      peerBridge?.noteOutput(data);
      remoteControlTyper?.noteOutput(data);
      outputBatcher.queueBinary(buf);
    });

    term.onExit(({ exitCode, signal }) => {
      ptyExited = true; // lets an in-flight kill escalation confirm instantly
      remoteControlTyper?.end();
      log("info", "PTY exited", { exitCode, signal });
      stopAgyConversationWatch(true);
      if (usageTimer) clearInterval(usageTimer);
      usageFinal = usageReporter.send({ final: true });
      // Card 6b2cb8ac: an agent that quits within seconds, without saying why
      // on screen, gets a plain line and its own end reason, so the page shows
      // "stopped on your Mac straight away" (with no Resume) instead of a
      // generic end.
      if (!shuttingDown && codexRemote?.stopped) {
        writeLines(codexRemoteStoppedLine());
        shutdown(0, ptyExitReason({ exitCode, signal }));
        return;
      }
      if (!shuttingDown && Date.now() - spawnedAt < EARLY_EXIT_MS) {
        const code = Number.isInteger(exitCode) ? exitCode : 0;
        const line = Buffer.from(earlyExitLine(AGENT, code), "utf8");
        bytesOut += line.length;
        outputBatcher.queueBinary(line);
        shutdown(0, `agent-stopped-early:${code}`);
        return;
      }
      // Card 4cd8270f: say how the agent ended — in the close reason (the
      // relay passes it on and the app records it) and, when it was killed or
      // quit with an error, in one plain line on screen. A clean quit stays a
      // bare "pty-exit".
      if (!shuttingDown) {
        const endLine = agentEndLine(AGENT, { exitCode, signal });
        if (endLine) {
          const line = Buffer.from(endLine, "utf8");
          bytesOut += line.length;
          outputBatcher.queueBinary(line);
        }
      }
      shutdown(0, ptyExitReason({ exitCode, signal }));
    });

    // Apply the browser's size if it resized while the spawn was deferred.
    if (pendingResize) {
      try { term.resize(pendingResize.cols, pendingResize.rows); } catch { /* best effort */ }
      pendingResize = null;
    }
  }

  // The relay requires an app-minted `bridge`-role token (slice 2). It binds this
  // leg to its owning user; the matching `browser` token must carry the same owner.
  // Checked BEFORE any spawn — a doomed launch must never create a child process.
  if (!TOKEN) {
    log("error", "missing bridge token — set --token or BRIDGE_TOKEN (minted by the app)");
    process.exit(1);
  }

  // Helper-fork parent-death detection: the helper forks us with an IPC channel.
  // If the helper dies uncleanly (crash/SIGKILL) the channel drops — tear down
  // instead of running parentless forever. Standalone CLI runs have no channel,
  // so this never arms outside a helper fork.
  if (process.channel) {
    process.on("disconnect", () => {
      log("warn", "IPC channel to parent dropped — supervising helper is gone");
      shutdown(1, "helper-gone");
    });
  }

  // Clean teardown on Ctrl-C / kill. Registered BEFORE the first await below:
  // with no handler a SIGTERM kills the process outright (no exit handlers), so
  // the Codex role-file folder written right after the agents fetch would be
  // left behind if it landed during the login-shell PATH lookup that follows.
  // shutdown() is safe this early: every binding it reads is declared above, and
  // with no PTY yet it just closes up and exits.
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      log("info", "received signal", { sig });
      shutdown(0, sig);
    });
  }

  // R1 SEQUENCING. Only a "direct" launch (an explicit --cmd, dev/test only —
  // a launch link can't carry one) spawns before the relay link. Everything a
  // link can start — a fresh launch AND a resume — must NEVER reach a child
  // process unless the relay has accepted the owner-bound token, and the relay
  // REJECTS bad legs by accept()ing then immediately closing (4005/4006/…) —
  // so `open` alone proves nothing. The spawn is therefore gated on the relay's
  // explicit `attached` control frame, sent only after authorizeAttach +
  // decideAttach pass. No frame → exit, zero spawn. (A resume used to spawn
  // as soon as the agents fetch below finished, before the relay had checked
  // anything — card 9efc01c3 stage 2.)
  if (MODE === "direct" && !WANTS_AGENTS) spawnPty();
  // E2EE key collection (FR-1/FR-5): a bounded, best-effort fetch BEFORE the
  // relay connect URL is built, so a successful fetch can announce `e2ee=1`
  // on THIS attach (and every reconnect reuses the SAME key — see
  // E2EE_KEY/E2EE_ENC/E2EE_DEC below, refreshed per attach in openRelay()).
  // Never blocks/gates the PTY spawn above (a resume spawns after, below) — only
  // delays this bridge's OWN relay connect by at most E2EE_KEY_FETCH_TIMEOUT_MS, and any output
  // produced meanwhile is safely queued in preOpenBuffer, not lost.
  // Fetched in parallel; the agents must land before the child spawns. A
  // prompt-carrying launch hasn't spawned yet (it waits for the relay's
  // `attached` frame); a resume is held until the fetch finishes (bounded by
  // SESSION_AGENTS_FETCH_TIMEOUT_MS, no agents on any failure).
  // Card 6b2cb8ac: a fresh launch also asks the app where this board's
  // project lives on this Mac, in parallel (bounded, null on any failure).
  // Task 5e654dd1: for Claude, `claude --version` is read in the same wait
  // (the memory-limit flag needs 2.1.221 or newer). The spawn env is computed
  // once and shared with the install check below.
  const [E2EE_KEY, SESSION_AGENTS_BODY, WORKSPACE, CLAUDE_VERSION_TEXT] = await Promise.all([
    fetchE2eeSessionKey(),
    fetchSessionAgents(),
    MODE === "fresh" ? fetchWorkspace() : Promise.resolve(null),
    AGENT === "claude" && !explicitCmd && MODE !== "setup"
      ? probeClaudeVersion((cachedSpawnEnv = cachedSpawnEnv || resolveSpawnEnv()))
      : Promise.resolve(null),
  ]);
  // A signal or helper-gone shutdown landed during the fetch: write no role
  // files, spawn nothing and don't dial the relay.
  if (shuttingDown) return;
  // Card 5e654dd1 (stage 2b): the app serves the step-usage script once; save
  // it where the short hand-off command reads it. Claude only, never with an
  // explicit --cmd. Validated and written by step-usage-script.js; never throws
  // and never delays the launch beyond a tiny local file write.
  if (AGENT === "claude" && !explicitCmd) {
    const usageScript = parseStepUsageScript(SESSION_AGENTS_BODY);
    if (usageScript) {
      const outcome = saveStepUsageScript(
        usageScript,
        stepUsageScriptDir((cachedSpawnEnv = cachedSpawnEnv || resolveSpawnEnv())),
      );
      log("info", "step usage script", { outcome, file: usageScript.file });
    }
  }
  // The memory limit, whether or not any agents came back. Resumes wait for
  // this fetch before spawning, so a resumed session carries it too.
  if (!term) {
    const window = parseAutoCompactWindow(SESSION_AGENTS_BODY);
    const { flags, skipped } = autoCompactArgs({
      agent: AGENT,
      explicitCmd,
      window,
      claudeVersionText: CLAUDE_VERSION_TEXT,
    });
    autoCompactFlags = flags;
    if (AGENT === "codex" && flags.length > 0) codexSettings.autoCompactWindow = window;
    if (flags.length > 0) {
      spawnArgs = buildLaunchArgs();
      log("info", "auto-compact applied", { agent: AGENT, window });
    } else if (window !== null || skipped === "claude-too-old-or-unknown") {
      log("info", "auto-compact skipped", { agent: AGENT, reason: skipped });
    }
  }
  if (SESSION_AGENTS_BODY && !term) {
    // An older (or unreadable) Claude Code might reject the memory-limit key
    // inside --agents, so it is stripped unless the version check passed.
    const agentsBody =
      AGENT === "claude" ? agentsForClaudeVersion(SESSION_AGENTS_BODY, CLAUDE_VERSION_TEXT) : SESSION_AGENTS_BODY;
    const agentArgs = sessionAgentArgs(agentsBody);
    if (AGENT === "antigravity") {
      spawnArgs = buildLaunchArgs();
      log("info", "session agents collected", { agent: AGENT });
    } else if (agentArgs.length > 0) {
      sessionAgentFlags = agentArgs;
      spawnArgs = buildLaunchArgs();
      log("info", "session agents collected", { agent: AGENT, flags: agentArgs.length });
      if (agentNotice) writeLines(agentNotice);
    }
  }
  // The session proof (VIBECODES_SESSION=<sid>.<proof>) lets offer_next_card
  // and the workflow tools tell which session is calling. Made from the session key.
  const envValue = E2EE_KEY && !term ? buildSessionEnvValue(E2EE_KEY, SESSION) : null;
  if (envValue) cachedSpawnEnv = { ...(cachedSpawnEnv || resolveSpawnEnv()), VIBECODES_SESSION: envValue };
  if (envValue) codexSettings.sessionVars.VIBECODES_SESSION = envValue;
  // Session-to-session messages (card f0a13bde), only inside the Mac app: it
  // passes messages between its own sessions, never over the network. Claude
  // and Codex get hooks that report their state (so a message is never typed
  // into a yes/no prompt; Codex's arrive pre-approved, see codexHookArgs), a
  // mailbox command for sending, and a launch note saying how to use it.
  // (`peerBridge` itself is declared above spawnPty: output can arrive before this point.)
  // Card 8d85be83: how many messages from other sessions have reached this
  // session. Sent to the browser as a count only (never the text), so its tab
  // can show a "message" label while it is not the one being viewed.
  let messagesReached = 0;
  const sendMessagesReached = () => {
    try { outputBatcher.sendControl(encodeMsgCountFrame(messagesReached)); } catch { /* best effort */ }
  };
  // Card 1145: progress of a carry-on request (held / delivered / ...), sent to the browser.
  const sendCarryOnStatus = (f) => {
    try { outputBatcher.sendControl(encodeCarryOnStatusFrame(f)); } catch { /* best effort */ }
  };
  // Card 1145: the page's keystroke frames. ONE whole frame in the private carry-on
  // envelope is a request (never written to the terminal); anything else is typed as before.
  // A malformed envelope is dropped, not typed.
  const handleKeystrokes = (typed) => {
    const write = (s) => { if (term) term.write(s); };
    // The typer sees the person's keys first, and holds them while its own command goes in.
    const writeTerm = remoteControlTyper ? (s) => remoteControlTyper.personInput(s, write) : write;
    return routeKeystrokes({ typed, peerBridge, writeTerm, sendStatus: sendCarryOnStatus, log });
  };
  const toApp = (m) => {
    if (!process.send || !process.channel) return false;
    try { process.send(m); return true; } catch { return false; }
  };
  if (process.send && process.channel && !term && sameMachineMessagesSupported() && wantsSessionAgents({ agent: AGENT, explicitCmd })) {
    /** @type {ReturnType<typeof createSessionNamer> | null} */
    let sessionNamer = null;
    try {
      // The command keeps one address across resumes (card 94302f0c); the agent finds this session's
      // folder in its own environment, set here before it starts.
      // Card 1162 stage 3: `picture` is handled here, with this session's own token. No sender
      // without a token, so the command then says it can't send pictures.
      const pictureSender = TOKEN && SESSION
        ? createPictureSender({
            log,
            post: async (body, { timeoutMs }) => {
              try {
                const res = await fetch(`${APP_URL.replace(/\/$/, "")}/api/terminal/session/chat-picture`, {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ sid: SESSION, token: TOKEN, ...body }),
                  signal: AbortSignal.timeout(timeoutMs),
                });
                return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
              } catch {
                return { ok: false, status: 0, json: null };
              }
            },
            put: async (url, bytes, contentType, { timeoutMs }) => {
              const res = await fetch(url, { method: "PUT", headers: { "content-type": contentType }, body: bytes, signal: AbortSignal.timeout(timeoutMs) });
              return { ok: res.ok, status: res.status };
            },
          })
        : null;
      mailbox = createMailbox({
        send: toApp,
        log,
        stableDir: path.join(os.homedir(), ".vibecodes", "bin"),
        ...(pictureSender ? { picture: (req) => pictureSender.send(req) } : {}),
        // Card e90cd22f: `name` is handled here too, by the namer made just below.
        ...(TOKEN && SESSION ? { name: (words) => sessionNamer.save(words) } : {}),
      });
      if (TOKEN && SESSION) {
        sessionNamer = createSessionNamer({
          log,
          command: shellPath(mailbox.scriptPath),
          runNote: AGENT === "antigravity" ? ANTIGRAVITY_SANDBOX_NOTE : "",
          agent: AGENT,
          launchedWithPrompt: Boolean(PROMPT),
          // The page is told only that a name was saved, never the name.
          onNamed: () => { outputBatcher.sendControl(encodeSessionNamedFrame()); },
          post: async (body) => {
            try {
              const res = await fetch(`${APP_URL.replace(/\/$/, "")}/api/terminal/session/name`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ sid: SESSION, token: TOKEN, ...body }),
                signal: AbortSignal.timeout(8000),
              });
              return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
            } catch {
              return { ok: false, status: 0, json: null };
            }
          },
        });
        sessionNamer.check();
      }
      cachedSpawnEnv = { ...(cachedSpawnEnv || resolveSpawnEnv()), ...mailbox.env };
      Object.assign(codexSettings.sessionVars, mailbox.env);
    } catch (e) {
      log("warn", "session mailbox unavailable — this session cannot send messages", { err: String(e?.message || e) });
    }
    // Card 1138: tell the app which board agent made a board call, so an Antigravity step can show
    // "ran in its own agent". Best effort; a failed report only leaves the line at "not confirmed".
    const agyAttestor = AGENT === "antigravity"
      ? createAgyAttestor({
          post: (body) => {
            fetch(`${APP_URL.replace(/\/+$/, "")}/api/workflow/attest`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(5000),
            }).catch((e) => log("warn", "own-agent report failed", { err: String(e?.message || e) }));
          },
        })
      : null;
    peerBridge = createPeerBridge({
      agent: AGENT,
      attestAgy: agyAttestor ? (j) => agyAttestor.handle(j) : undefined,
      startNote: AGENT === "antigravity" && mailbox ? agentInstructions(mailbox.scriptPath, AGENT) : null,
      explicitCmd: Boolean(explicitCmd),
      envValue,
      writePty: (d) => { if (term) term.write(d); },
      screenSize: () => (term ? { cols: term.cols, rows: term.rows } : null),
      replyCommand: mailbox ? mailbox.scriptPath : "vibecodes-msg",
      log,
      startsIdle: !PROMPT,
      nameReminder: () => sessionNamer?.onPrompt() ?? null,
      sendCarryOnStatus,
      // Codex's team chat post names the session with a short-lived pass, never the session value.
      chatPassFor: () => (E2EE_KEY ? buildChatPass(E2EE_KEY, SESSION) : null),
      sendOwnerSpoke: () => { chatHandover?.ownerSpoke(); },
      onConversation: (id, hook) => { codexConversationSeen(id, hook); chatHandover?.poke(); },
      onReached: (n) => {
        messagesReached += n;
        log("info", "session message count sent", { n: messagesReached });
        sendMessagesReached();
      },
    });
    if (AGENT === "claude" || AGENT === "codex" || AGENT === "antigravity") {
      try {
        const secret = newHookSecret();
        let firstHook = true;
        let claudeConversation = CONV;
        const hooks = await startHookServer({
          secret,
          onEvent: (j) => {
            // Session record: proof the agent is reporting its state at all.
            if (firstHook) {
              firstHook = false;
              log("info", "peer message hooks reporting", { event: typeof j?.hook_event_name === "string" ? j.hook_event_name : typeof j?.hookEventName === "string" ? j.hookEventName : null });
            }
            const answer = peerBridge.handleHook(j);
            // `/clear` and `/resume` move Claude to another conversation in the same folder.
            if (AGENT === "claude" && typeof j?.session_id === "string") {
              const id = sanitizeConversationId(j.session_id);
              if (id && id !== claudeConversation) {
                claudeConversation = id;
                sessionCopies().noteClaude({ sessionId: id, project: stripClaudeWorktreeSuffix(CWD ?? "") });
                sessionCopies().seen(id);
              }
            }
            // A turn ended: once the screen has been quiet a moment, a waiting chat message may go in.
            const ev = j?.hook_event_name ?? j?.hookEventName;
            if (ev === "Stop") setTimeout(() => chatHandover?.poke(), CHAT_QUIET_MS + 200).unref?.();
            return answer;
          },
          log,
        });
        const note = mailbox ? agentInstructions(mailbox.scriptPath, AGENT) : null;
        if (AGENT === "antigravity") {
          // Command hooks, like Codex, in the session folder's .agents/hooks.json. The curl config holds the
          // secret address, so it goes in its own owner-only folder OUTSIDE the project (Antigravity reads the session folder).
          const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibecodes-hook-"));
          try { fs.chmodSync(cfgDir, 0o700); } catch { /* not supported on Windows */ }
          agyHookDir = cfgDir;
          const curlCfg = path.join(cfgDir, "peer-hook.curlrc");
          fs.writeFileSync(curlCfg, codexHookCurlConfig(hooks.port, secret), { mode: 0o600 });
          cachedSpawnEnv = { ...(cachedSpawnEnv || resolveSpawnEnv()), [CODEX_HOOK_ENV]: curlCfg };
          const hooksFile = privateFiles.writeNested(".agents/hooks.json", antigravityHooksJson({ guardCommand: antigravityGuard }));
          const rule = mailbox ? antigravityMailboxAllowRule(mailbox.scriptPath) : null;
          antigravityExtraAllow = rule ? [rule] : [];
          log("info", "antigravity peer hooks file written", { exists: fs.existsSync(hooksFile) });
        } else if (AGENT === "codex") {
          // Codex hooks are commands; the env holds the PATH of an owner-only curl config with the secret address, never the address.
          const curlCfg = privateFiles.write("peer-hook.curlrc", codexHookCurlConfig(hooks.port, secret));
          cachedSpawnEnv = { ...(cachedSpawnEnv || resolveSpawnEnv()), [CODEX_HOOK_ENV]: curlCfg };
          Object.assign(codexSettings, { curlrcPath: curlCfg, note });
          // The note is written as \uXXXX escapes: Codex reads the same text, the command line holds none of it.
          peerHookFlags = [...codexHookArgs(), ...(note ? ["-c", `developer_instructions=${tomlEscapedString(note)}`] : [])];
        } else {
          // The settings hold the hook secret and the note is readable text: both go in owner-only files.
          const settingsPath = privateFiles.write("peer-hooks.json", hookSettingsText(hooks.port, secret, sessionNamer && mailbox ? shellPath(mailbox.scriptPath) : null));
          const notePath = note ? privateFiles.write("peer-note.txt", note) : null;
          peerHookFlags = [...hookSettingsArgs(settingsPath), ...(notePath ? ["--append-system-prompt-file", notePath] : [])];
        }
        spawnArgs = buildLaunchArgs();
        log("info", "peer message hooks listening", { port: hooks.port, mailbox: Boolean(mailbox) });
      } catch (e) {
        log("warn", "peer message hooks unavailable — this session cannot receive messages", { err: String(e?.message || e) });
        peerBridge = null;
      }
    }
    const receiving = peerBridge;
    // The hand-over only runs when the hooks started (the agent reports its state) and a session key exists.
    chatHandover = createChatHandover({
      post: async (body) => {
        if (!TOKEN || !SESSION) return { ok: false, status: 0, json: null };
        try {
          const res = await fetch(`${APP_URL.replace(/\/$/, "")}/api/terminal/session/chat`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sid: SESSION, token: TOKEN, ...body }),
            signal: AbortSignal.timeout(8000),
          });
          return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
        } catch (e) {
          log("warn", "chat hand-over request failed", { err: String(e?.message || e) });
          return { ok: false, status: 0, json: null };
        }
      },
      peer: receiving
        ? receiving
        : { chatReady: () => ({ ok: false, why: "not_ready" }), typeChat: async () => ({ outcome: "not_typed", why: "not_ready" }) },
      appVersion: HELPER_VERSION || "0.0.0",
      machine: () => HOST || null,
      conversationId: () => CONV || discoveredConv || receiving?.codexConversationId || null,
      resumed: IS_RESUME,
      log,
    });
    if (!receiving || !envValue) chatHandover.notReady();
    else setTimeout(() => chatHandover?.poke(), 3_000).unref?.();
    sayPeerHello = () => {
      toApp({
        type: "peer-hello",
        sid: SESSION,
        agent: AGENT,
        folder: CWD ? path.basename(CWD) : null,
        canReceive: Boolean(receiving?.canReceive),
        canSend: Boolean(mailbox),
      });
    };
    process.on("message", (m) => {
      if (!m || typeof m !== "object") return;
      if (m.type === "peer-result") {
        mailbox?.handleResult(m);
      } else if (m.type === "peer-deliver") {
        const rid = typeof m.rid === "string" ? m.rid : "";
        const done = (outcome) => toApp({ type: "peer-outcome", rid, outcome });
        if (!receiving) {
          done("cannot-receive");
          return;
        }
        receiving
          .deliver({ id: rid, from: m.from, text: m.text })
          .then(done, (e) => {
            log("warn", "peer message delivery failed", { err: String(e?.message || e) });
            done("unconfirmed");
          });
      }
    });
    sayPeerHello();
    // Every tick also notices a wake from sleep (a long gap) and asks the hand-over to look again;
    // otherwise it looks every 5 minutes.
    let lastTickAt = Date.now();
    let lastChatPokeAt = Date.now();
    const peerTick = setInterval(() => {
      peerBridge?.tick();
      chatHandover?.tick();
      const t = Date.now();
      if (t - lastTickAt > 30_000 || t - lastChatPokeAt >= 5 * 60_000) {
        lastChatPokeAt = t;
        chatHandover?.poke();
      }
      lastTickAt = t;
    }, 5_000);
    peerTick.unref?.();
  }
  if (MODE === "direct" && WANTS_AGENTS && !term) spawnPty();
  if (E2EE_KEY) log("info", "e2ee key collected — this session will be encrypted");
  // Say it in the terminal when a start-up fetch failed for good, instead of
  // the session quietly running without encryption, messages or agents.
  {
    const line = startupFailureLine({ keyFailed: startupFetchFailed.key, agentsFailed: startupFetchFailed.agents });
    if (line) writeLines(line);
  }

  /**
   * FRESH LAUNCH (card 6b2cb8ac), run once on the relay's `attached` frame:
   * is the agent installed (no point downloading a project for a missing
   * CLI) → wait for the browser to be paired so the progress lines are seen →
   * resolve the folder on this Mac (saved → search → clone → new) → record it
   * for this Mac → tell the page → spawn there. Any failure writes its line(s)
   * first, then ends the session with its reason — never a silent death.
   */
  let freshStarted = false;
  async function startFreshLaunch() {
    if (freshStarted || term || shuttingDown) return;
    freshStarted = true;
    if (!checkAgentInstalled()) {
      shutdown(1, "agent-not-installed");
      return;
    }
    await waitForPeer(PEER_WAIT_MS);
    if (shuttingDown) return;
    const home = os.homedir();
    const progress = (event) => writeLines(progressLine(event, { home, agent: AGENT }));
    if (FRESH_INSTEAD_OF_RESUME) {
      // Never silent: the earlier conversation isn't on this Mac.
      writeLines(freshInsteadOfResumeLine(AGENT));
      log("warn", "resume asked for a conversation with no transcript here — starting fresh", {});
    }
    const res = await resolveWorkspaceFolder({
      hint: HINT,
      workspace: WORKSPACE,
      isResume: false,
      deps: {
        fs,
        homedir: home,
        now: () => Date.now(),
        onProgress: progress,
        log: (msg, extra) => log("info", msg, extra),
        clone: (cloneArgs) =>
          cloneRepo({
            ...cloneArgs,
            home,
            env: cachedSpawnEnv || resolveSpawnEnv(),
            run: runProbeSync,
            spawn: require("node:child_process").spawn,
            fs,
            onProgress: progress,
            log: (msg, extra) => log("info", msg, extra),
          }),
      },
    });
    if (shuttingDown) return;
    if (!res.ok) {
      const newFolder = WORKSPACE
        ? path.join(home, "projects", (WORKSPACE.repo ? WORKSPACE.repoFolderName : WORKSPACE.newFolderName) || "")
        : null;
      writeLines(failureLines(res, { home, agent: AGENT, folder: HINT, newFolder, platform: process.platform }).join(""));
      log("warn", "project folder not ready — not spawning", { reason: res.reason });
      shutdown(1, res.reason);
      return;
    }
    if (res.how === "cloned") progress({ kind: "clone-done" });
    CWD = res.path;
    sayPeerHello();
    log("info", "project folder ready", { how: res.how, cwd: res.path, alsoFound: res.alsoFound.length });
    const folderSaved = WORKSPACE ? await recordFolder(res.path, res.how) : false;
    if (shuttingDown) return;
    // The helper saved the folder itself, so the agent's own "record the
    // project folder" step is redundant (card 5e654dd1, stage 15). If the save
    // failed, the step stays in the prompt as the backup.
    if (folderSaved && PROMPT) {
      const trimmed = withoutFolderRecordStep(PROMPT);
      if (trimmed !== PROMPT) {
        PROMPT = trimmed;
        log("info", "folder step dropped from the start-up message");
      }
    }
    // The page learns the folder from the bridge (plaintext metadata, like
    // host/conv). Text frames are never buffered, so only when the link is up.
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { outputBatcher.sendControl(encodeBridgeCwdFrame(res.path)); } catch { /* best effort */ }
    }
    const copy = decideCopy(res.path, {
      isolateHere: WORKSPACE ? WORKSPACE.otherLiveSessionsOnThisMac > 0 : true,
      localPeers: scanLocalPeers(res.path),
    });
    // Made before the notes below, which name the folder the agent is in.
    const own = await makeOwnCopy(res.path, copy);
    if (shuttingDown) return;
    // The page's prompt may still say "cd into your clone, or git clone…";
    // tell the agent it is already in the right place (local argv only).
    if (PROMPT && own) PROMPT = `${ownCopyNote({ copy: own.runDir, branch: own.branch, project: res.path })}\n\n${PROMPT}`;
    else if (PROMPT && res.path !== realHint()) PROMPT = `${promptFolderNote(res)}\n\n${PROMPT}`;
    // Goes into the start-prompt file (promptOffCommandLine), not onto the command line.
    if (PROMPT && AGENT === "antigravity" && !explicitCmd) PROMPT = `${antigravityProjectNote(RUN_DIR ?? res.path)}\n\n${PROMPT}`;
    prepareLaunch(res.path, copy);
    spawnPty();
  }
  /**
   * SETUP SESSION (card 63a60792), run once on the relay's `attached` frame
   * (the same owner-bound gate as a prompt launch): run ONLY the fixed
   * installer or the agent's own sign-in in the PTY, show its output live, then
   * check the result and end with a `setup-*` reason the page turns into the
   * next screen. No folder is resolved or recorded, no transcript is tracked,
   * and the command output is never logged (only action, agent, exit code and
   * duration).
   */
  let setupStarted = false;
  /** Runs a status command for checkSignedIn: never throws, bounded by timeoutMs. */
  function runStatusCheck(file, checkArgs, opts) {
    const r = require("node:child_process").spawnSync(file, checkArgs, {
      env: opts.env,
      timeout: opts.timeoutMs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { status: r.status, stdout: r.stdout, error: r.error, timedOut: r.error?.code === "ETIMEDOUT" };
  }
  async function startSetup() {
    if (setupStarted || term || shuttingDown) return;
    setupStarted = true;
    const action = SETUP === "install" ? "install" : "signin";
    let env = (cachedSpawnEnv = cachedSpawnEnv || resolveSpawnEnv());
    const found = resolveBinaryOnPath(AGENT, env.PATH);
    log("info", "setup session starting", { action: SETUP, agent: AGENT, found: !!found });
    const finish = (code, why) => {
      writeLines(setupOutroLines(AGENT, why));
      shutdown(code, why);
    };
    if (action === "install" && found) {
      // Already installed (e.g. from another window): skip the installer.
      const signedIn = checkSignedIn(AGENT, { binary: found, env, run: runStatusCheck });
      finish(0, setupEndReason({ action, found: true, signedIn, exitCode: 0 }));
      return;
    }
    if (action === "signin" && !found) {
      writeLines(agentNotInstalledBanner(AGENT));
      shutdown(1, "agent-not-installed");
      return;
    }
    const cmd = setupCommand(AGENT, SETUP, found);
    if (!cmd) {
      log("error", "setup command refused", { action: SETUP, agent: AGENT });
      shutdown(1, "setup-refused");
      return;
    }
    await waitForPeer(PEER_WAIT_MS);
    if (shuttingDown) return;
    writeLines(setupIntroLines(AGENT, SETUP));
    log("info", "spawning setup PTY", { action: SETUP, agent: AGENT, cols: SPAWN_COLS, rows: SPAWN_ROWS });
    let spawned;
    try {
      const target = ptySpawnTarget(cmd.file, cmd.args, env.PATH);
      spawned = pty.spawn(target.file, target.args, {
        name: "xterm-color",
        cols: SPAWN_COLS,
        rows: SPAWN_ROWS,
        cwd: os.homedir(),
        env,
      });
    } catch (e) {
      log("error", "setup PTY spawn failed", { err: String(e?.message || e) });
      shutdown(1, "spawn-failed");
      return;
    }
    term = spawned;
    const spawnedAt = Date.now();
    if (process.send && process.channel) {
      try { process.send({ type: "pty-pid", pid: spawned.pid }); } catch { /* channel already closing */ }
    }
    term.onData((data) => {
      const buf = Buffer.from(data, "utf8");
      bytesOut += buf.length;
      outputBatcher.queueBinary(buf);
    });
    term.onExit(({ exitCode }) => {
      ptyExited = true;
      if (shuttingDown) return;
      // A fresh install changes where the agent is: look again with a fresh PATH.
      if (action === "install") env = cachedSpawnEnv = resolveSpawnEnv();
      const foundNow = resolveBinaryOnPath(AGENT, env.PATH);
      const signedIn = foundNow ? checkSignedIn(AGENT, { binary: foundNow, env, run: runStatusCheck }) : null;
      const why = setupEndReason({ action, found: !!foundNow, signedIn, exitCode });
      log("info", "setup session finished", {
        action: SETUP,
        agent: AGENT,
        exitCode,
        ms: Date.now() - spawnedAt,
        reason: why,
      });
      finish(why.includes("failed") ? 1 : 0, why);
    });
    if (pendingResize) {
      try { term.resize(pendingResize.cols, pendingResize.rows); } catch { /* best effort */ }
      pendingResize = null;
    }
  }
  const url =
    `${RELAY.replace(/\/$/, "")}/?session=${encodeURIComponent(SESSION)}` +
    `&role=bridge&token=${encodeURIComponent(TOKEN)}` +
    (HELPER_VERSION ? `&helperVersion=${encodeURIComponent(HELPER_VERSION)}` : "") +
    (HOST ? `&host=${encodeURIComponent(HOST)}` : "") +
    // Exact-conversation Resume (rework 5): announce the id of the claude
    // conversation this launch just spawned/resumed, alongside
    // helperVersion/host — same query-param path, same skew-safe shape (see
    // terminal/shared/control-frames.mjs's EXACT-CONVERSATION RESUME header
    // comment). Absent for an explicit --cmd override or a legacy --continue
    // launch (CONV is null there — nothing honest to announce).
    ((CONV || discoveredConv) ? `&conv=${encodeURIComponent(CONV || discoveredConv)}` : "") +
    // Terminal P2 (E2EE, FR-3/FR-5): announce capability alongside the other
    // metadata, reusing this exact mechanism — see control-frames.mjs.
    (E2EE_KEY ? `&e2ee=1` : "") +
    // Card f4be2981: this bridge keeps reconnecting for as long as its agent runs,
    // so the relay may hold the session with no 90s limit. Old relays ignore it.
    `&hold=1`;
  const redactedUrl = url.replace(/token=[^&]*/, "token=***");

  // The absolute max-duration cap is armed ONCE and spans reconnects (a link drop
  // must never reset it). BRIDGE_MAX_SECONDS is preserved exactly. Its default
  // (25h) sits 1h above the relay's own 24h backstop so the bridge is never the
  // one to end a long-running session first — the relay's alarm fires, tells the
  // bridge honestly via a real close, and this timer only matters if that somehow
  // doesn't happen.
  // Wake detection (card f4be2981): a 5s timer that finds a big gap between ticks
  // means the Mac slept. Reconnect at once instead of waiting out a stale socket or
  // a long backoff.
  function onWake() {
    if (shuttingDown || !claudeAlive()) return;
    log("info", "wake detected — checking the relay link");
    if (!open) {
      const dead = !ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING;
      if (reconnectDeadline !== 0 && dead) {
        clearTimeout(reconnectTimer);
        reconnectAttempt = 0;
        openRelay();
      }
      return;
    }
    // Looks open but may be dead after the sleep: ping now, and drop it if no pong.
    wakePongPending = true;
    try { ws.ping(); } catch { /* ignore */ }
    const t = setTimeout(() => {
      if (wakePongPending && open && !shuttingDown) {
        log("warn", "no pong after wake — terminating stale relay link");
        reconnectAttempt = 0;
        try { ws.terminate(); } catch { /* ignore */ }
      }
    }, 6000);
    t.unref?.();
  }
  let lastWakeTick = Date.now();
  wakeTimer = setInterval(() => {
    const now = Date.now();
    const woke = isWake(lastWakeTick, now);
    lastWakeTick = now;
    if (woke) onWake();
  }, WAKE_TICK_MS);
  wakeTimer.unref?.();

  maxTimer = setTimeout(() => {
    log("warn", "max-duration cap reached — ending session", { seconds: MAX_SECONDS });
    shutdown(0, "max-duration");
  }, MAX_SECONDS * 1000);

  /** True while the PTY child (`claude`) is alive — the gate for reconnecting. */
  function claudeAlive() {
    return !!term && !ptyExited;
  }

  /**
   * Decide what a relay close means. Only an ABNORMAL close (code 1006 — sleep, Wi-Fi
   * drop, or the keepalive's own missed-pong ws.terminate(); i.e. NO close frame was
   * received) is TRANSIENT: while claude is alive AND within the reconnect budget it
   * RECONNECTS to the same session, keeping the child running. Every DELIBERATE relay
   * close frame is terminal — the relay is ending the session, so reap, never retry:
   *   - 1000                    → a clean end (idle / max / user).
   *   - PEER_GONE 4004          → the relay's grace window elapsed (or an old relay's
   *                               peer-gone) — the session is over.
   *   - 4002 / 4005 / 4006      → duplicate / owner-mismatch / bad-token — cannot
   *                               succeed on retry.
   * (claude already gone, or the budget spent, also reap — see below.)
   */
  function handleRelayClose(code, reason) {
    if (shuttingDown) return; // a real shutdown is already tearing down
    stopKeepalive();
    open = false;
    const transient = code === 1006; // abnormal close = no deliberate frame from the relay
    if (!transient) {
      if (TERMINAL_CLOSE_CODES.has(code)) {
        log("warn", "relay closed with a terminal code — not reconnecting", { code, reason });
        shutdown(1, "ws-close-terminal");
        return;
      }
      // 1000 (clean end) or PEER_GONE 4004 (grace elapsed) — a deliberate session end.
      shutdown(openedAtLeastOnce && !((MODE === "fresh" || MODE === "setup") && !term) ? 0 : 1, "ws-close");
      return;
    }
    // Transient drop. Only worth reconnecting if there's a live child to preserve.
    if (!claudeAlive()) {
      shutdown(openedAtLeastOnce && !((MODE === "fresh" || MODE === "setup") && !term) ? 0 : 1, "ws-close");
      return;
    }
    const now = Date.now();
    if (reconnectDeadline === 0) reconnectDeadline = BRIDGE_RECONNECT_MS > 0 ? now + BRIDGE_RECONNECT_MS : NO_DEADLINE;
    if (now >= reconnectDeadline) {
      log("warn", "reconnect budget exhausted — ending session", { budgetMs: BRIDGE_RECONNECT_MS });
      shutdown(0, "reconnect-exhausted");
      return;
    }
    scheduleReconnect(code);
  }

  /** Schedule the next reconnect attempt with jittered exponential backoff, bounded
   *  by the reconnect budget. */
  function scheduleReconnect(code) {
    const attempt = reconnectAttempt++;
    const delay = reconnectDelay(attempt); // 1s → 2s → 4s … capped at 30s, plus jitter
    log("warn", "relay link dropped — will reconnect", {
      code, attempt, delayMs: delay, budgetMsLeft: Math.max(0, reconnectDeadline - Date.now()),
    });
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (shuttingDown) return;
      if (Date.now() >= reconnectDeadline) {
        log("warn", "reconnect budget exhausted — ending session", { budgetMs: BRIDGE_RECONNECT_MS });
        shutdown(0, "reconnect-exhausted");
        return;
      }
      openRelay();
    }, delay);
    reconnectTimer.unref?.();
  }

  /**
   * Open (or RE-open) the bridge leg to the relay and wire its handlers. Called once
   * initially and again for each reconnect attempt — the SAME url (relay + sid +
   * token), which is why no re-mint is needed and the relay-allowlist gate (asserted
   * once at startup on this exact RELAY) still holds for every attempt.
   */
  function openRelay() {
    const reconnecting = reconnectDeadline !== 0;
    log("info", reconnecting ? "reconnecting to relay" : "connecting to relay", {
      url: redactedUrl, host: os.hostname(), attempt: reconnectAttempt,
    });
    ws = new WebSocket(url);
    // Terminal P2 (E2EE, FR-4): fresh encryptor/decryptor EVERY attach — a
    // fresh random attachId per FrameEncryptor construction, so the HKDF
    // subkey (and therefore the whole nonce space) is unique to this
    // connection even on a reconnect that reuses the same session key. `null`
    // when this session never collected a key (Phase A plaintext fallback).
    if (E2EE_KEY) {
      e2eeEnc = new FrameEncryptor(E2EE_KEY, "b2w", SESSION);
      e2eeDec = new FrameDecryptor(E2EE_KEY, "w2b", SESSION);
    }

    // Per-attempt open timeout. The FIRST connect failing is fatal; a RECONNECT
    // attempt that won't open just cycles (terminate → close → next attempt/budget).
    clearTimeout(connectTimer);
    connectTimer = setTimeout(() => {
      if (open) return;
      if (reconnecting) {
        log("warn", "reconnect attempt did not open in time — retrying", { ms: RECONNECT_ATTEMPT_TIMEOUT_MS });
        try { ws.terminate(); } catch { /* ignore */ }
      } else {
        log("error", "connect timeout — relay never opened", { ms: CONNECT_TIMEOUT_MS });
        shutdown(1, "connect-timeout");
      }
    }, reconnecting ? RECONNECT_ATTEMPT_TIMEOUT_MS : CONNECT_TIMEOUT_MS);

    // relay -> PTY
    ws.on("message", (data, isBinary) => {
      // Any inbound traffic proves the link is healthy again → reconnect complete.
      if (reconnectDeadline !== 0) {
        log("info", "relay link healthy again — reconnect complete", { attempts: reconnectAttempt });
        reconnectDeadline = 0;
        reconnectAttempt = 0;
      }
      if (isBinary) {
        // opaque keystroke bytes -> PTY stdin. While a prompt spawn is still
        // gated there is no PTY; pre-auth keystrokes are dropped, never buffered.
        // Terminal P2 (E2EE, FR-5): when this attach has a decryptor, EVERY
        // binary frame must decrypt cleanly before it's trusted — a failure
        // (tamper, replay, wrong key, cross-direction reflection) fails
        // closed: the session ends distinctly, and the bytes are NEVER
        // written to the PTY, buffered, or otherwise trusted as input.
        if (e2eeDec) {
          let plaintext;
          try {
            plaintext = e2eeDec.decrypt(Buffer.isBuffer(data) ? data : Buffer.from(data));
          } catch (e) {
            log("error", "e2ee frame verification failed — ending session", {
              err: e instanceof PtyCryptoError ? e.message : String(e?.message || e),
            });
            shutdown(1, "e2ee-verify-failed");
            return;
          }
          // `null` = an in-flight frame from a browser attach we have since
          // moved past (the browser re-attached and rekeyed; this frame was
          // encrypted under its previous attach). Not input — drop it.
          if (plaintext === null) {
            log("debug", "dropped stale-attach e2ee frame");
            return;
          }
          bytesIn += plaintext.length;
          handleKeystrokes(plaintext.toString("utf8"));
          return;
        }
        bytesIn += data.length;
        handleKeystrokes(data.toString("utf8"));
        return;
      }
      const text = data.toString("utf8");
      // R1: the relay's post-auth confirmation — the ONLY signal that releases a
      // prompt-carrying spawn. Also sent on every (re)attach, so it doubles as the
      // reconnect-complete proof above. For an already-spawned PTY it's a no-op.
      if (isAttachedFrame(text)) {
        clearTimeout(attachTimer);
        attachTimer = null;
        log("info", "relay confirmed attach", { session: SESSION });
        if (resumeFolderForPage) {
          try { outputBatcher.sendControl(encodeBridgeCwdFrame(resumeFolderForPage)); } catch { /* best effort */ }
        }
        if (messagesReached > 0) sendMessagesReached();
        peerBridge?.reannounceCarryOn();
        chatHandover?.poke();
        // A resume starts here, once the relay has accepted the token (no-op
        // when it's already running, e.g. on a reconnect).
        if (MODE === "resume") {
          // Without an id there is no copy to look for.
          if (!RESUME_ID) spawnPty();
          else {
            startResume().catch((e) => {
              log("error", "resume failed", { err: String(e?.stack || e) });
              shutdown(1, "fatal");
            });
          }
        }
        if (MODE === "setup") {
          startSetup().catch((e) => {
            log("error", "setup session failed", { err: String(e?.stack || e) });
            shutdown(1, "fatal");
          });
        }
        if (MODE === "fresh") {
          startFreshLaunch().catch((e) => {
            log("error", "fresh launch failed", { err: String(e?.stack || e) });
            shutdown(1, "fatal");
          });
        }
        return;
      }
      // Grace-window notices (relay holding / pair restored). Informational for the
      // bridge — the child keeps running regardless; recognised so they don't log as
      // "unknown". Skew-safe: an old relay simply never sends them.
      // Card 943aeb0f: the update flow's end call carries "close the helper
      // after this". Pass it to the helper that started this bridge (its own
      // clean-quit path); the relay closes this leg right after. Without a
      // helper parent (a bridge run by hand) there is nobody to tell.
      if (isQuitHelperFrame(text)) {
        if (process.send && process.channel) {
          try { process.send({ type: "quit-helper" }); } catch { /* channel already closing */ }
        }
        log("info", "relay asked the helper to close for an update");
        return;
      }
      // The relay says a team chat message may be waiting. It carries nothing: the app asks the site.
      if (isChatNudgeFrame(text)) {
        chatHandover?.poke();
        return;
      }
      if (isPeerDegradedFrame(text)) {
        peerPaired = false;
        log("debug", "relay reports peer degraded (holding session)");
        return;
      }
      if (isPeerReattachedFrame(text)) {
        peerPaired = true;
        for (const w of [...peerWaiters]) w();
        // Terminal P2 (E2EE) reconnect fix (1–2 Sep 2026 incident): the pair
        // is whole again — which includes the BROWSER having re-attached on
        // its own (tab wake, watchdog, Wi-Fi blip, hard refresh) while this
        // bridge kept running. The browser builds a fresh decryptor per
        // attach, so our OUTBOUND stream must restart at a fresh attachId +
        // counter 0 or every frame we send from here is rejected as out of
        // order. Our INBOUND decryptor is rebuilt too: the browser's new
        // encryptor starts a new attach, and a fresh decryptor follows it
        // cleanly (frames still in flight under its previous attach are
        // dropped by FrameDecryptor, never fatal). No-op when this session
        // never collected a key (Phase A plaintext).
        if (E2EE_KEY) {
          e2eeEnc = new FrameEncryptor(E2EE_KEY, "b2w", SESSION);
          e2eeDec = new FrameDecryptor(E2EE_KEY, "w2b", SESSION);
          log("info", "relay reports pair reattached — e2ee rekeyed for the new attach");
        } else {
          log("debug", "relay reports pair reattached");
        }
        // The browser is back (maybe a fresh page): resend the running count.
        if (messagesReached > 0) sendMessagesReached();
        peerBridge?.reannounceCarryOn();
        // The relay's own replay of the hello doesn't carry what was left out.
        sendDroppedOptions();
        return;
      }
      // An old-style session message frame (card f0a13bde). Messages now pass
      // only inside the Mac app, so one arriving from the network is dropped,
      // never typed.
      if (isPeerBridgeFrameType(text)) {
        log("warn", "old-style session message frame from the network dropped");
        return;
      }
      // TEXT control frame (resize). Never written to the PTY as input.
      const ctrl = parseControlMessage(text);
      if (ctrl?.type === "resize") {
        if (!term) {
          pendingResize = ctrl; // applied right after the gated spawn
          return;
        }
        try {
          term.resize(ctrl.cols, ctrl.rows);
          log("debug", "resized PTY", { cols: ctrl.cols, rows: ctrl.rows });
        } catch (e) {
          log("warn", "resize failed", { err: String(e?.message || e) });
        }
      } else {
        log("warn", "ignored unknown control frame");
      }
    });

    // Keepalive: protocol-level ping every PING_INTERVAL_MS; the ws server (and
    // Cloudflare's edge) auto-answers with pongs. A link that misses PING_MAX_MISSED
    // pongs in a row is dead (sleep/network drop with no FIN) — terminate it so
    // `close` fires and handleRelayClose() decides reconnect-vs-reap (within budget
    // it now RECONNECTS rather than immediately reaping the child).
    ws.on("pong", () => {
      missedPongs = 0;
      wakePongPending = false;
    });

    ws.on("open", () => {
      open = true;
      openedAtLeastOnce = true;
      clearTimeout(connectTimer);
      log("info", "relay connected (bridge leg)", { session: SESSION });
      sendDroppedOptions();
      missedPongs = 0;
      pingTimer = setInterval(() => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        if (missedPongs >= PING_MAX_MISSED) {
          log("warn", "keepalive: pongs missed — terminating dead relay link", { missed: missedPongs });
          try { ws.terminate(); } catch { /* ignore */ }
          return;
        }
        missedPongs += 1;
        try { ws.ping(); } catch { /* ignore */ }
      }, PING_INTERVAL_MS);
      pingTimer.unref?.();
      // Fresh launches and resumes: arm the attach-confirmation window. An OLD
      // relay never sends the frame → clean exit with NOTHING spawned (graceful
      // skew; the dock's existing ~8s fallback covers the UX). Reconnects always
      // have a live PTY (term set), so this never arms on a reconnect.
      if ((MODE === "fresh" || MODE === "resume" || MODE === "setup") && !term && !freshStarted && !setupStarted && !attachTimer) {
        attachTimer = setTimeout(() => {
          log("error", "no attach confirmation from relay — exiting without spawning", {
            ms: ATTACH_CONFIRM_TIMEOUT_MS,
          });
          shutdown(1, "attach-confirm-timeout");
        }, ATTACH_CONFIRM_TIMEOUT_MS);
      }
      // Flush any PTY output produced before the socket opened (incl. bytes buffered
      // during a reconnect gap) — the pipe resumes seamlessly on re-attach. Routed
      // through the same coalescing batcher (MITIGATION 2) so a catch-up burst
      // after a reconnect gap doesn't turn into one relay message per chunk.
      while (preOpenBuffer.length > 0) {
        outputBatcher.queueBinary(preOpenBuffer.shift());
      }
      // FR-3, promptless-launch case: checkAgentInstalled() ran (and queued
      // its banner into preOpenBuffer, just flushed above) BEFORE the socket
      // ever opened, so the session could only be ended here — now that the
      // banner has actually reached the wire.
      if (agentMissing) {
        shutdown(1, "agent-not-installed");
        return;
      }
      // Card 6b2cb8ac: same for a resume whose folder isn't on this Mac.
      if (folderFailure) {
        shutdown(1, folderFailure.reason);
        return;
      }
    });

    ws.on("close", (code, reasonBuf) => {
      const reason = reasonBuf?.toString?.() || "";
      log("info", "relay closed", { code, reason });
      // Any bytes still coalescing when the link drops must not be silently
      // dropped — attempt the flush now (falls back to preOpenBuffer via
      // outputBatcher's send() if the socket is already unusable, so they
      // replay on the next open/reconnect).
      outputBatcher.flush();
      handleRelayClose(code, reason);
    });

    ws.on("error", (e) => {
      log("error", "relay ws error", { err: String(e?.message || e) });
      // 'close' will follow; handleRelayClose there.
    });
  }

  openRelay();

}

let shutdownRef = null; // set by main() once its shutdown() closure exists

main().catch((e) => {
  log("error", "fatal", { err: String(e?.stack || e) });
  if (shutdownRef) shutdownRef(1, "fatal");
  else process.exit(1);
});
