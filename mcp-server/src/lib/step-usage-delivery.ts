// Which step-cost command a claim carries (card 5e654dd1, stage 2b).
//
// The long command (about 3,000 characters) always works. The short one
// (about 200) only works on a Mac whose helper has saved the script file, which
// needs helper 0.3.27 or newer. The server can't see a session's helper, so the
// short form is behind an env switch that stays OFF until the helper is out:
// STEP_USAGE_SHORT_COMMAND=1. Release order: ship the helper, wait for it to
// reach Nick's Mac, then switch this on. Off, every claim is unchanged.
//
// Even switched on, a session without the file (not launched by the helper)
// prints "NO_TRANSCRIPT no-script <marker>". complete_step/fail_step answer
// that once with the full command to run instead (step-usage.ts); nothing is
// ever saved to the machine. The older marker-less line is still accepted as
// "couldn't measure".

import { antigravityUsageCommand, codexUsageCommand } from "../../../src/lib/step-cost/usage-command-other-tools";
import { stepUsageCommand, stepUsageListScriptsCommand, stepUsageNewestScriptCommand, stepUsagePlainCommand, stepUsageScript, stepUsageShortCommand } from "../../../src/lib/step-cost/usage-command";

/** Blank values count as off (Vercel can store a sensitive var as ""). */
export function shortUsageCommandEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.STEP_USAGE_SHORT_COMMAND ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on";
}

export function stepUsageCommandForClaim(marker: string, env: Record<string, string | undefined> = process.env): string {
  // Card 730f2549: the wrapper is refused inside a worktree, so the plain command leads.
  return shortUsageCommandEnabled(env) ? stepUsagePlainCommand(marker, stepUsageScript().file) : stepUsageCommand(marker);
}

/** The wrapper, for a machine with no saved script (it hands back the full command). Short mode only. */
export function stepUsageFallbackCommandForClaim(marker: string, env: Record<string, string | undefined> = process.env): string | undefined {
  return shortUsageCommandEnabled(env) ? stepUsageShortCommand(marker) : undefined;
}

/**
 * Card 1133: the usage field(s) of any claim. Claude gets its transcript
 * command (maybe the short form); Codex and Antigravity get a command that
 * reads their own session records. All carry the one marker.
 */
export function usageFieldsForClaim(
  agent: "claude" | "codex" | "antigravity",
  marker: string,
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  if (agent === "codex") return { usage_command: codexUsageCommand(marker) };
  if (agent === "antigravity") return { usage_command: antigravityUsageCommand(marker) };
  return usageCommandFields(marker, env);
}

/** The claim response's usage fields: one marker in both commands. */
export function usageCommandFields(marker: string, env: Record<string, string | undefined> = process.env): {
  usage_command: string;
  usage_command_list_scripts?: string;
  usage_command_newest_script?: string;
  usage_command_if_script_missing?: string;
} {
  const fallback = stepUsageFallbackCommandForClaim(marker, env);
  return {
    usage_command: stepUsageCommandForClaim(marker, env),
    ...(shortUsageCommandEnabled(env) ? { usage_command_list_scripts: stepUsageListScriptsCommand(), usage_command_newest_script: stepUsageNewestScriptCommand(marker) } : {}),
    ...(fallback ? { usage_command_if_script_missing: fallback } : {}),
  };
}
