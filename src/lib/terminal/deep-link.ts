// In-app terminal — `vibecodes://launch?…` deep-link builder (SLICE 4, app side).
//
// The TYPED mirror of terminal/shared/deep-link.mjs. The app picks "In the browser",
// mints a session, and fires this link; the OS routes it to the installed helper
// (slice 7) which parses the IDENTICAL string back via the shared .mjs and attaches
// as the bridge leg. The two implementations are kept in lock-step by a drift test
// (deep-link.test.ts) that builds with THIS module and parses with the shared one —
// mirroring how connection.ts duplicates the relay close codes for the same reason
// (the .mjs is outside the app's TS build graph).
//
// `token` here is the app-minted, HMAC-signed BRIDGE-role token — the launch's only
// credential (the relay verifies it). It is a SECRET: never log a raw link, always
// redactDeepLinkToken() first.

import { isValidPermissionModeValue } from "./auto-accept-mode";
import { isAntigravityEffort } from "@/lib/antigravity-models";
import { CLAUDE_EFFORT_LEVELS, CODEX_EFFORT_LEVELS } from "@/lib/platform-model-defaults";

/** Agent-aware effort whitelist: Codex keeps its own ladder (minimal...xhigh),
 *  Antigravity its own (low...xhigh), anything else is Claude (low...max). Mirrors terminal/shared/deep-link.mjs. */
function isValidEffortValue(value: string, agent: string | undefined): boolean {
  if (agent === "antigravity") return isAntigravityEffort(value);
  const ladder = agent === "codex" ? CODEX_EFFORT_LEVELS : CLAUDE_EFFORT_LEVELS;
  return (ladder as readonly string[]).includes(value);
}

/** Custom URL scheme the packaged helper registers (slice 7 OS bit). */
export const LAUNCH_SCHEME = "vibecodes";
/** The original action this scheme exposes: `vibecodes://launch?…`. */
export const LAUNCH_HOST = "launch";
/**
 * The SECOND action (Codex support, docs/codex-terminal-requirements.md
 * FR-11, US-10) — `vibecodes://open-terminal?…`. Opens a real Terminal.app
 * window on the user's Mac running `codex`, instead of forking the invisible
 * in-browser bridge — see terminal/shared/deep-link.mjs's matching header
 * comment and terminal/helper/main.js's handler for the full shape.
 */
export const OPEN_TERMINAL_HOST = "open-terminal";

/**
 * Hard ceiling on the FULL `vibecodes://launch` URL (the in-browser terminal
 * launch). The dock budgets the optional `prompt` param against this: budget =
 * ceiling − (base link) − "&prompt=", enforced with the shared
 * enforcePromptLength (MCP head always survives; tail gets the …(truncated)
 * marker).
 *
 * Sized for macOS, because the helper that receives this link is Mac-only.
 * Nothing on that path caps lower: Launch Services hands the whole URL to the
 * helper's `open-url` handler, which forks the bridge with it as one argv
 * element (`--launch-url`), and parseLaunchDeepLink has no length limit. It
 * was 2048 (a Windows ShellExecute ≈ 2083 margin) until task b563f4da's
 * agent-guide step made the required setup ~410 chars bigger: at 2048 the
 * optional ~300-char helperToken was dropped in 28 of 32 realistic launch
 * shapes (14 before the guide step). 2700 keeps it in all 32 (none drop from
 * 2686 up). Windows helper support (card 51d424f7) must re-check this value
 * against ShellExecute's limit before shipping. Task 5c8969cc:
 * `&remoteControl=1` (16 chars) leaves the tightest realistic Claude launch
 * 15 chars under this cap (measured 10 Oct 2026); the next new param must
 * re-measure.
 */
export const MAX_LAUNCH_URL_LENGTH = 2700;

/**
 * Hard ceiling on the FULL `vibecodes://open-terminal` URL (the Codex
 * Terminal.app launch). Kept at the original 2048 when MAX_LAUNCH_URL_LENGTH
 * was raised for the browser launch: this path carries no agent-guide step,
 * so it never needed the extra room. Custom-scheme URLs past an OS limit can
 * silently fail to launch (Windows ShellExecute ≈ 2083; macOS is higher but
 * finite — same failure mode as MAX_DEEP_LINK_URL_LENGTH in
 * launch-claude-code.ts).
 */
export const MAX_OPEN_TERMINAL_URL_LENGTH = 2048;

/** Card 63a60792 (in-app setup): the only values the `setup` param may carry.
 *  The link never carries a command, URL or folder: the bridge owns a fixed
 *  command table. Mirrors terminal/shared/deep-link.mjs (drift-tested). */
export const SETUP_ACTIONS = ["install", "signin", "signin-code"] as const;
export type SetupAction = (typeof SETUP_ACTIONS)[number];

function isSetupSafe(v: string, agent: "claude" | "codex" | "antigravity"): v is SetupAction {
  if (!(SETUP_ACTIONS as readonly string[]).includes(v)) return false;
  return v === "signin-code" ? agent === "codex" : true;
}

export interface LaunchDeepLinkParams {
  /** Relay base ws URL the helper should dial out to. */
  relay: string;
  /** Relay session id (sid) both legs pair on. */
  session: string;
  /** App-minted, HMAC-signed BRIDGE-role token (secret — keep out of logs). */
  token: string;
  /**
   * Optional app-minted HELPER-role token (card cc74a067), carried alongside
   * the bridge token on every launch so the same click (re)establishes the
   * helper's persistent control connection to the relay — see
   * terminal/helper/main.js. A helper that's already connected treats a
   * redundant one as a no-op. Secret — elided by redactDeepLinkToken.
   */
  helperToken?: string;
  /** Optional working directory for the spawned `claude`. */
  cwd?: string;
  /**
   * Optional compact bootstrap prompt for the spawned `claude`. Rides the link
   * as an INERT string: the bridge passes it to claude as ONE argv element and
   * NEVER executes, shell-splits, or logs it — and only spawns at all after the
   * relay has accepted the owner-bound token (R1). Elided from logs by
   * redactDeepLinkToken (it can contain user task/idea content).
   */
  prompt?: string;
  /**
   * Session entry chooser — Resume (card cbe60db5, design item 7/F4), LEGACY
   * path for a row with no tracked conversation id: when true, the bridge
   * spawns `claude --continue` in `cwd` instead of `claude "<prompt>"` —
   * continuing whatever's most recent ON DISK in that folder, not
   * necessarily the row the user clicked. `prompt` is ignored (and normally
   * absent) on a resume link. Superseded by `resumeId` when present — see
   * that field's doc.
   */
  resume?: boolean;
  /**
   * EXACT-CONVERSATION Resume (rework 5, card cbe60db5 — the proper fix for
   * Nick's field test: a `resume` link resumed the wrong conversation
   * because `--continue` doesn't know which row was clicked). A validated
   * UUID naming the SPECIFIC claude conversation to resume
   * (`terminal_sessions.claude_session_id`) — the bridge runs
   * `claude --resume <id>` instead of `--continue`. Wins over `resume` when
   * both are somehow set (see buildLaunchDeepLink).
   */
  resumeId?: string;
  /**
   * Bug B (card cbe60db5, Nick's field test 2026-08-15): the browser's real
   * panel size, computed via the SAME fit-addon call `sendResize()` already
   * uses (see use-terminal-session.ts's `currentLaunchDims`). Carrying it on
   * the launch link lets the bridge spawn the PTY at the correct size
   * instead of a hardcoded default — a promptless (Resume) launch spawns its
   * PTY before the relay socket opens (straight after the board's agents are
   * fetched — task f4bbd75c), before the browser's own resize can ever reach a
   * not-yet-existent process (resize send is gated on status "connected",
   * which itself can't flip before something spawns and streams a byte).
   * Only meaningful as a pair; a caller that hasn't mounted xterm yet (an
   * unlikely fast-click race) omits both and the bridge falls back to its
   * pre-existing hardcoded default, exactly like before this field existed.
   */
  cols?: number;
  rows?: number;
  /**
   * Task c4ca2d95 ("Terminal starting model") — the resolved starting model
   * (user override -> platform default -> omit; resolved server-side at
   * mint time, see src/app/api/terminal/session/route.ts) for a FRESH
   * session only. Callers must never set this on a resume/resumeId launch
   * (AC-8: a resumed conversation keeps its own model) — the fresh-launch
   * call site in use-terminal-session.ts is the only one that threads it
   * through. Rides as one argv element (`claude --model <value>`), never
   * shell-split — see terminal/bridge/src/resume-cmd.js. Not a secret or
   * user-free-text like `prompt`: redactDeepLinkToken leaves it untouched
   * (AC-10).
   */
  model?: string;
  /**
   * FR-4 (agent-aware model tiers) — the Codex reasoning effort a FRESH Codex
   * launch opens on (`codex -c model_reasoning_effort=<effort>`). Resolved
   * server-side at mint time alongside `model` (which, for a Codex launch, is
   * the Codex model id). Hard whitelist of Codex's ladder (minimal…xhigh); a Claude launch never
   * sets it. Fresh-launch only, same constraint as `model`. Mirrors
   * terminal/shared/deep-link.mjs (drift-tested).
   */
  effort?: string;
  /**
   * Task d3de150c ("Terminal mode") — set ONLY when the launching user's
   * `terminal_auto_accept` preference is on, resolved server-side at mint
   * time (see src/app/api/terminal/session/route.ts). The single valid
   * value is the literal "auto" (isValidPermissionModeValue in
   * src/lib/terminal/auto-accept-mode.ts) — anything else is a programmer
   * error and is dropped by buildLaunchDeepLink below rather than sent.
   * Callers must never set this on a resume/resumeId launch (mirrors
   * `model`'s AC-8 constraint exactly) — the fresh-launch call site in
   * use-terminal-session.ts is the only one that threads it through. Rides
   * as one argv element (`claude --permission-mode auto`), never
   * shell-split — see terminal/bridge/src/resume-cmd.js. Not a secret or
   * user-free-text like `prompt`: redactDeepLinkToken leaves it untouched.
   */
  permissionMode?: string;
  /**
   * Concurrent-terminal isolation — formerly an advisory text protocol baked
   * into `prompt` (buildWorktreeIsolationProtocol in launch-claude-code.ts,
   * removed); now a plain boolean that maps to Claude Code's own NATIVE
   * `--worktree <name>` CLI flag (see terminal/bridge/src/resume-cmd.js and
   * https://code.claude.com/docs/en/worktrees). Set from
   * `CompactPromptEssentials.isolate` (launch-claude-code.ts) — existing-mode
   * launches with a known/possibly-shared folder, repo-backed or not. Callers
   * must never set this on a resume/resumeId launch: Claude Code's own
   * `--resume`/`--continue` already reopens the worktree a session was
   * originally spawned in, so there's nothing to (re-)pass — same posture as
   * `model`/`permissionMode`'s fresh-launch-only constraint. The bridge
   * mints the worktree name itself (reusing the same id it mints for
   * `--session-id`); this flag only says WHETHER to isolate, not a name.
   */
  worktree?: boolean;
  /**
   * Task 5c8969cc ("Start with Remote Control on") — set only when the
   * launching user's terminal_remote_control preference is on. Only ever the
   * literal `1` on the wire, omitted entirely when false, and sent for every
   * agent. Unlike `model`/`permissionMode`/`worktree` it
   * may ride fresh AND resume links: the bridge inserts `--remote-control`
   * immediately after `claude` on every Claude branch, and puts it last on
   * every Antigravity one (see terminal/bridge/src/resume-cmd.js); a Codex session
   * is shared through the bridge's own Codex server. An old helper ignores it for
   * Codex and starts without Remote Control. Not secret, so redactDeepLinkToken leaves it
   * alone.
   */
  remoteControl?: boolean;
  /**
   * Codex support (docs/codex-terminal-requirements.md FR-1/AC-1/AC-2,
   * implementation slice 1) — which agent the bridge should spawn. The ONLY
   * value ever put on the wire is the literal "codex"; "claude" (the
   * default) and anything else is OMITTED entirely, not encoded as
   * `agent=claude` — so a launch with this absent or set to "claude"
   * produces a byte-identical link to before this field existed (AC-1).
   * Inserted before `prompt`, alongside the other optional non-secret
   * params, so it never eats into the prompt's length budget. An old
   * bridge/helper that doesn't know this param simply never reads it and
   * spawns Claude as always — no version-skew risk (mirrors `model`'s own
   * posture; skew is instead handled by the app refusing a Codex launch
   * against an old helper, FR-7 — not this builder's concern).
   */
  agent?: "claude" | "codex" | "antigravity";
  /**
   * Card 63a60792 — a setup session: the helper runs only its own fixed
   * installer or sign-in for `agent`, with no folder, prompt or resume.
   * `signin-code` is valid only with agent=codex. Not secret.
   */
  setup?: SetupAction;
}

/**
 * Build a `vibecodes://launch?relay=…&session=…&token=…[&helperToken=…]
 * [&cwd=…][&resume=1][&cols=…&rows=…][&model=…][&worktree=1][&remoteControl=1]
 * [&agent=codex][&prompt=…]` deep link. Throws when a required field is missing so a
 * malformed link is never fired. `prompt` is always the LAST param so the
 * base-link length (and therefore the prompt budget) is stable — every other
 * optional param, including `cols`/`rows`, `model`, `worktree`,
 * `remoteControl` and `agent`,
 * is inserted before it, alongside the other credentials.
 */
export function buildLaunchDeepLink({
  relay,
  session,
  token,
  helperToken,
  cwd,
  prompt,
  resume,
  resumeId,
  cols,
  rows,
  model,
  effort,
  permissionMode,
  worktree,
  remoteControl,
  agent,
  setup,
}: LaunchDeepLinkParams): string {
  if (!relay || !session || !token) {
    throw new Error("buildLaunchDeepLink requires relay, session and token");
  }
  const parts = [
    `relay=${encodeURIComponent(relay)}`,
    `session=${encodeURIComponent(session)}`,
    `token=${encodeURIComponent(token)}`,
  ];
  if (helperToken) parts.push(`helperToken=${encodeURIComponent(helperToken)}`);
  if (cwd) parts.push(`cwd=${encodeURIComponent(cwd)}`);
  // resumeId (exact-conversation) wins over the legacy resume=1 flag — mirrors
  // terminal/shared/deep-link.mjs's precedence exactly (drift-tested).
  if (resumeId) {
    parts.push(`resume_id=${encodeURIComponent(resumeId)}`);
  } else if (resume) {
    parts.push(`resume=1`);
  }
  // Only ever sent as a pair — a lone dimension is useless to the bridge's
  // pty.spawn call. Mirrors terminal/shared/deep-link.mjs's `isValidLaunchDim`
  // guard exactly (drift-tested).
  if (isValidLaunchDim(cols) && isValidLaunchDim(rows)) {
    parts.push(`cols=${cols}`, `rows=${rows}`);
  }
  // Task c4ca2d95: inserted before `prompt` (which stays LAST — see the
  // class doc comment) alongside the other optional non-secret params.
  if (model) parts.push(`model=${encodeURIComponent(model)}`);
  // The reasoning effort, alongside `model` — same insertion point. Hard
  // whitelist per agent (Codex minimal...xhigh, Claude low...max); anything
  // else is never fired.
  if (effort && isValidEffortValue(effort, agent)) {
    parts.push(`effort=${encodeURIComponent(effort)}`);
  }
  // Task d3de150c: same insertion point as `model` — before `prompt`,
  // alongside the other optional non-secret params. Whitelist-checked here
  // too (not just at parse time) so a malformed/forbidden value passed by a
  // future caller is never even fired in a link.
  if (permissionMode && isValidPermissionModeValue(permissionMode)) {
    parts.push(`permissionMode=${encodeURIComponent(permissionMode)}`);
  }
  // Concurrent-terminal isolation — same insertion point as model/
  // permissionMode. Only ever the literal "1"; omitted entirely when falsy
  // (no version-skew risk for an old bridge/helper).
  if (worktree) parts.push(`worktree=1`);
  // Task 5c8969cc: only ever the literal "1", for every agent (card 1187).
  if (remoteControl === true) parts.push(`remoteControl=1`);
  // Codex support (FR-1): only ever the literal "codex" is put on the wire —
  // "claude" (the default) is OMITTED, not encoded, so an absent/"claude"
  // launch is byte-identical to before this field existed (AC-1).
  if (agent === "codex") parts.push(`agent=codex`);
  if (agent === "antigravity") parts.push(`agent=antigravity`);
  if (setup && isSetupSafe(setup, agent ?? "claude")) parts.push(`setup=${setup}`);
  if (prompt) parts.push(`prompt=${encodePromptParam(prompt)}`);
  return `${LAUNCH_SCHEME}://${LAUNCH_HOST}?${parts.join("&")}`;
}

/**
 * Encode the `prompt` param value. Identical to encodeURIComponent EXCEPT that
 * spaces ride as `+` (one char) instead of `%20` (three) — the
 * application/x-www-form-urlencoded convention, which `URLSearchParams.get`
 * (what parseLaunchDeepLink in terminal/shared/deep-link.mjs, and therefore
 * every installed helper/bridge, decodes with) already turns back into a
 * space. A literal `+` in the prompt is still `%2B`, so decoding is
 * unambiguous. Nick, 3 Sep 2026: the bootstrap prompt is ~170 spaces, so this
 * frees ~340 chars of a 2048-char cap that was so tight a task-card launch
 * lost its "work this task" step entirely (see launch-claude-code.ts's
 * assembleAtomicTail ladder). Mirrored byte-for-byte in the shared .mjs
 * builder (drift-tested in deep-link.test.ts).
 *
 * `/`, `:`, `,` and `;` also ride raw (task b563f4da, 25 Sep 2026): all four
 * are legal unescaped in a URL query (RFC 3986 pchar), and the WHATWG URL parser
 * + URLSearchParams every helper decodes with pass them through untouched —
 * so no helper release is needed. The bootstrap prompt carries ~50 of them
 * (the MCP URL, `read/follow`, tool lists, commas), worth ~110 chars: part of
 * the room the agent-guide step needs. `&`, `+`, `#`, `%`, `=` and every
 * other reserved or unsafe character stay percent-encoded.
 */
export function encodePromptParam(prompt: string): string {
  return encodeURIComponent(prompt)
    .replace(/%20/g, "+")
    .replace(/%2F/g, "/")
    .replace(/%3A/g, ":")
    .replace(/%2C/g, ",")
    .replace(/%3B/g, ";");
}

/** A terminal dimension must be a positive, finite, sane integer — mirrors
 * connection.ts's `isValidDim` (duplicated, not imported, to keep this
 * builder dependency-free — same posture as its shared .mjs counterpart). */
function isValidLaunchDim(n: number | undefined): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 1000;
}

/**
 * Redact the secret/user-content params from a launch link so it is safe to
 * log: the `token` and `helperToken` (both credentials) and the `prompt`
 * (user task/idea content — log only its length via a separate field if
 * needed) all become `***` while relay/session survive for debugging.
 */
export function redactDeepLinkToken(url: string): string {
  return url
    .replace(/([?&]token=)[^&]*/g, "$1***")
    .replace(/([?&]helperToken=)[^&]*/g, "$1***")
    .replace(/([?&]prompt=)[^&]*/g, "$1***");
}

// ── `vibecodes://open-terminal?…` — desktop Codex (FR-11/FR-12) ─────────────
//
// A different shape from `launch`: no `session`/`token` (no relay session is
// ever minted for this path — "No session record", requirements §2.3), but
// `helperToken` IS required here (not optional like on `launch`) — a
// desktop-only user, who has never fired a browser `launch` link, would
// otherwise have a helper with no way to open its standing control
// connection at all. `agent` is required and the ONLY legal value is the
// literal `"codex"` — Claude keeps its own `claude-cli://` desktop path
// untouched. Mirrors terminal/shared/deep-link.mjs's build/parse exactly
// (drift-tested in deep-link.test.ts).

export interface OpenTerminalDeepLinkParams {
  /** Relay base ws URL — needed so the helper's control connection has
   *  somewhere to dial, exactly like `launch`'s `relay`. */
  relay: string;
  /** App-minted, HMAC-signed HELPER-role token (secret — keep out of logs).
   *  REQUIRED on this action (unlike `launch`, where it's optional). */
  helperToken: string;
  /** The folder Terminal should open in — required; the helper's launch
   *  script `cd`s into it and shows its OWN `pwd`, never trusting this
   *  string for display (security note). */
  cwd: string;
  /** The ONLY legal value is the literal `"codex"` — Claude has no
   *  equivalent on this action (FR-11). */
  agent: "codex";
  /** Optional compact bootstrap prompt, same INERT-DATA posture as
   *  `launch`'s `prompt` — rides as Codex's one positional argument, never
   *  shell-split or executed by the helper itself. Always LAST. */
  prompt?: string;
}

/**
 * Build a `vibecodes://open-terminal?relay=…&helperToken=…&cwd=…&agent=codex[&prompt=…]`
 * deep link. Throws when a required field is missing — there is no implicit
 * default for `agent` on this action (unlike `launch`), so a malformed call
 * is refused outright rather than silently firing a broken link.
 */
export function buildOpenTerminalDeepLink({
  relay,
  helperToken,
  cwd,
  agent,
  prompt,
}: OpenTerminalDeepLinkParams): string {
  if (!relay || !helperToken || !cwd) {
    throw new Error("buildOpenTerminalDeepLink requires relay, helperToken and cwd");
  }
  if (agent !== "codex") {
    throw new Error('buildOpenTerminalDeepLink requires agent to be exactly "codex"');
  }
  const parts = [
    `relay=${encodeURIComponent(relay)}`,
    `helperToken=${encodeURIComponent(helperToken)}`,
    `cwd=${encodeURIComponent(cwd)}`,
    `agent=codex`,
  ];
  if (prompt) parts.push(`prompt=${encodePromptParam(prompt)}`);
  return `${LAUNCH_SCHEME}://${OPEN_TERMINAL_HOST}?${parts.join("&")}`;
}
