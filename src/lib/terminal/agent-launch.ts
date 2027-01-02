// In-app terminal — agent-aware launch command resolver (Codex support,
// docs/codex-terminal-requirements.md FR-2/AC-3, implementation slice 1).
//
// Pure mirror of the bridge's resolveClaudeLaunch (terminal/bridge/src/
// resume-cmd.js), extended with a SECOND agent. Lives on the TS side (like
// deep-link.ts mirrors deep-link.mjs) so the command-shape decision is
// unit-testable without a real PTY/bridge/CLI. This slice does NOT touch the
// bridge itself — a future change ports this same branching into
// resume-cmd.js (or has it call out to a shared module), kept in lock-step
// the same way deep-link.ts/.mjs are, once the bridge grows a real spawn path
// for Codex.
//
// Codex (v0.135.0, requirements doc §2.2, checked against the real CLI) takes
// the prompt positionally and inherits its cwd from the spawning process —
// identical mechanism to Claude's, which is why the bridge's existing
// "prompt as one argv element" / "cwd via PTY spawn opts" plumbing needs no
// change. What does NOT carry over: pre-assigned session ids and Claude's own
// flags (`--model`, `--permission-mode`, `--worktree`, `--remote-control`) —
// none of those is ever forwarded to Codex, whatever the caller passes (AC-3).
// Card ea6519ad: Codex and Antigravity have their own auto mode flag
// (`--approve-for-me`, `--mode auto`), added on a fresh session only. Separate
// copies are made by the bridge (session-copy.js), and Codex's Remote Control
// comes from the shared Codex server (codex-server.js), so neither is a flag in
// the Codex command.
//
// MODEL (FR-4, agent-aware model tiers): a FRESH Codex launch MAY open on a
// chosen Codex model + reasoning effort via `codex -m <model> -c
// model_reasoning_effort=<effort>`. This is the ONE thing FR-4 deliberately
// un-strips for Codex — but ONLY the Codex-native `codexModel`/`codexEffort`
// pair (never the Claude-only `model`/`permissionMode`/`worktree`), only on a
// fresh launch (never on `codex resume`), and ONLY after both values pass the
// shell-safe validators (validateCodexModelValue / validateReasoningEffort):
// a value that fails validation is DROPPED and the launch proceeds bare —
// never interpolated. Post-validation the values carry no whitespace or shell
// metacharacters, so they ride as their own argv elements exactly like
// Claude's `--model` (AC-8: one element per value, fixed `codex` binary).

import { isAntigravityEffort, validateAntigravityModelValue } from "@/lib/antigravity-models";
import { validateCodexModelValue, validateReasoningEffort } from "@/lib/codex-models";
import { CLAUDE_EFFORT_LEVELS } from "@/lib/platform-model-defaults";

/** The two agents VibeCodes can launch. */
export type LaunchAgent = "claude" | "codex" | "antigravity";

/**
 * Whitelist: anything other than the exact literal "codex" (absent, "claude",
 * "chatgpt", a typo, garbage) resolves to "claude" — the FR-1 default.
 * Mirrors the deep-link parser's own posture: an unrecognised value is never
 * forwarded, it just silently falls back rather than erroring.
 */
export function normalizeAgent(value: unknown): LaunchAgent {
  if (value === "codex") return "codex";
  if (value === "antigravity") return "antigravity";
  return "claude";
}

export interface AgentLaunchOptions {
  /** Absent or anything other than "codex" resolves to "claude" (FR-1). */
  agent?: LaunchAgent | string | null;
  /**
   * Explicit --cmd/BRIDGE_CMD override (dev/test seam) — wins over
   * everything, for either agent. `conv` is null: the resolver has no idea
   * what the override actually runs. Mirrors resolveClaudeLaunch's branch 1.
   */
  explicitCmd?: string | null;
  /**
   * EXACT-CONVERSATION resume — a tracked conversation id for this row.
   * Claude: `claude --resume <id>`. Codex: `codex resume <id>` (FR-2; the
   * deferred exact-resume work has to land before a real link ever carries
   * this for Codex, but the resolver supports the shape now so the deep-link
   * contract is settled — requirements doc FR-2).
   */
  resumeId?: string | null;
  /**
   * LEGACY resume — no tracked id for this row. Claude: `claude --continue`.
   * Codex: `codex resume --last` (FR-2) — the closest analogue Codex has;
   * whether it's actually folder-filtered like Claude's continue is an open
   * spike (S-2), not this resolver's concern.
   */
  resume?: boolean;
  /** Claude-only. Ignored outright for Codex — never reaches the command
   *  (AC-3), even if a caller passes one through by mistake. The Codex-native
   *  model is `codexModel` below, NOT this. */
  model?: string | null;
  /**
   * Codex-only (FR-4): the Codex model id to open a FRESH Codex session on
   * (`codex -m <model>`). Dropped unless it passes validateCodexModelValue AND
   * `codexEffort` also validates. Never emitted for Claude, never on a resume.
   */
  codexModel?: string | null;
  /**
   * Codex-only (FR-4): the reasoning effort for a fresh Codex launch
   * (`-c model_reasoning_effort=<effort>`). Required alongside `codexModel` —
   * one without the other emits neither.
   */
  codexEffort?: string | null;
  /**
   * Auto mode, only the literal "auto", on a fresh session only: each agent gets
   * its own flag (card ea6519ad). Never emitted on a resume.
   */
  permissionMode?: string | null;
  /**
   * Claude-only (native `--worktree`). Same posture as `model`. Codex and
   * Antigravity have no such flag: the bridge makes their copy and starts them
   * in it (card ea6519ad).
   */
  worktree?: boolean;
  /**
   * Claude and Antigravity (tasks 5c8969cc, ea6519ad); never in the Codex
   * command. Claude: the fixed literal `--remote-control` immediately after
   * `claude` on the fresh, `--resume` and `--continue` branches — the flag's
   * name argument is optional, so anywhere later the bootstrap prompt would be
   * read as the session name. Antigravity: the same literal as `tail`, after
   * the starting prompt. Strict `=== true`.
   */
  remoteControl?: boolean;
  /**
   * Claude-only (task 18a37612): the starting effort, `--effort <level>`, on
   * the fresh, `--resume` and `--continue` branches (a resumed conversation
   * does not keep its effort). Whitelisted to Claude's ladder (low...max);
   * anything else is dropped. Never emitted for Codex (its pair is
   * `codexEffort`) or with `explicitCmd`.
   */
  effort?: string | null;
  /**
   * Mints a fresh conversation id for a brand-new CLAUDE session (branch 4 of
   * resolveClaudeLaunch). Codex never calls this: it has no pre-assignable
   * session id (§2.2), so a fresh Codex launch's `conv` is always null.
   */
  mintId: () => string;
  /** Antigravity-only: `agy --model <model>`. The Settings pick on a fresh
   *  session; on a resume, the conversation's own, which only the bridge knows. */
  antigravityModel?: string | null;
  /** Antigravity-only: its effort. Absent for a model that sets its own, and for
   *  a full id that already names one (`…-low`). */
  antigravityEffort?: string | null;
}

export interface ResolvedAgentLaunch {
  /**
   * The shell-split command line the bridge spawns (mirrors
   * resolveClaudeLaunch's `cmd`) — the prompt itself is NEVER part of this
   * string; it rides as one separate, never-shell-split argv element, exactly
   * as today for Claude, and identically for Codex (§2.2: positional prompt,
   * same mechanism).
   */
  cmd: string;
  /** The conversation id to announce upstream, or null when none is known. */
  conv: string | null;
  /** Arguments that must come after the starting prompt; absent when none. */
  tail?: string[];
}

/**
 * FR-4: the ` -m <model> -c model_reasoning_effort=<effort>` suffix for a fresh
 * Codex launch, or "" when either value is missing or fails its shell-safe
 * validator. Both must validate TOGETHER — a valid model with an absent or
 * invalid effort emits neither (and vice versa), so a session never opens on a
 * half-specified pair. Post-validation neither value contains whitespace or a
 * shell metacharacter, so interpolating them into the shell-split command is
 * safe and each rides as its own argv element (AC-8).
 */
function codexModelFlags(
  model: string | null | undefined,
  effort: string | null | undefined
): string {
  if (!model || !effort) return "";
  if (!validateCodexModelValue(model).ok) return "";
  if (!validateReasoningEffort(effort).ok) return "";
  return ` -m ${model} -c model_reasoning_effort=${effort}`;
}

/** ` --model <model> [--effort <effort>]` or "". A bad value drops both, never half a choice. */
function antigravityModelFlags(
  model: string | null | undefined,
  effort: string | null | undefined
): string {
  if (!model || !validateAntigravityModelValue(model).ok) return "";
  if (!effort) return ` --model ${model}`;
  if (!isAntigravityEffort(effort)) return "";
  return ` --model ${model} --effort ${effort}`;
}

/**
 * Resolve the command to spawn for a launch, agent-aware. See the file header
 * for what does and doesn't carry over to Codex. Claude's own branching is
 * unchanged from resolveClaudeLaunch (terminal/bridge/src/resume-cmd.js) —
 * duplicated here (not imported) because that module lives outside the app's
 * TS build graph, same posture as deep-link.ts/.mjs.
 */
export function resolveAgentLaunch(opts: AgentLaunchOptions): ResolvedAgentLaunch {
  const { explicitCmd, resumeId, resume, model, permissionMode, worktree, mintId } = opts;
  const agent = normalizeAgent(opts.agent);

  if (explicitCmd) return { cmd: explicitCmd, conv: null };

  if (agent === "antigravity") {
    // Antigravity (`agy`): only explicit resume shapes; the starting prompt,
    // --add-dir and --settings are added by the bridge (session-agents.js).
    // Claude's model, effort and worktree options are never read.
    const rc = opts.remoteControl === true ? { tail: ["--remote-control"] } : {};
    // On a resume these are the conversation's own (agy would otherwise switch
    // to its default); the bridge reads them, so the website never passes one.
    const modelFlags = antigravityModelFlags(opts.antigravityModel, opts.antigravityEffort);
    if (resumeId) return { cmd: `agy --conversation ${resumeId}${modelFlags}`, conv: resumeId, ...rc };
    if (resume) return { cmd: `agy -c${modelFlags}`, conv: null, ...rc };
    const auto = permissionMode === "auto" ? " --mode auto" : "";
    return { cmd: `agy${modelFlags}${auto}`, conv: null, ...rc };
  }

  if (agent === "codex") {
    // Never emit the Claude-only --model / --permission-mode / --session-id /
    // --worktree / --remote-control for Codex, no matter what the caller passed in — AC-3.
    // (The Codex-native model rides codexModel; auto mode is Codex's own flag.)
    if (resumeId) return { cmd: `codex resume ${resumeId}`, conv: resumeId };
    if (resume) return { cmd: "codex resume --last", conv: null };
    // Fresh Codex launch: no pre-assignable session id (§2.2) — conv is
    // honestly null, same posture as Claude's legacy `--continue` branch.
    // FR-4: open on the chosen Codex model + effort, but ONLY when BOTH pass
    // the shell-safe validators — otherwise drop both and launch bare `codex`.
    const modelFlags = codexModelFlags(opts.codexModel, opts.codexEffort);
    const auto = permissionMode === "auto" ? " --approve-for-me" : "";
    return { cmd: `codex${modelFlags}${auto}`, conv: null };
  }

  // Claude — unchanged from resolveClaudeLaunch's four branches.
  const rc = opts.remoteControl === true ? " --remote-control" : "";
  const effortFlag =
    typeof opts.effort === "string" && (CLAUDE_EFFORT_LEVELS as readonly string[]).includes(opts.effort)
      ? ` --effort ${opts.effort}`
      : "";
  if (resumeId) return { cmd: `claude${rc} --resume ${resumeId}${effortFlag}`, conv: resumeId };
  if (resume) return { cmd: `claude${rc} --continue${effortFlag}`, conv: null };
  const conv = mintId();
  const modelFlag = model ? ` --model ${model}` : "";
  const permissionModeFlag =
    permissionMode === "auto" || permissionMode === "acceptEdits"
      ? ` --permission-mode ${permissionMode}`
      : "";
  const worktreeFlag = worktree ? ` --worktree ${conv}` : "";
  return {
    cmd: `claude${rc} --session-id ${conv}${modelFlag}${effortFlag}${permissionModeFlag}${worktreeFlag}`,
    conv,
  };
}
