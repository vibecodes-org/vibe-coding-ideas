// Card ea6519ad: what an older VibeCodes helper app leaves out of a Codex or
// Antigravity launch. The helper ignores launch-link words it doesn't know, so
// only the page can say so. Claude Code's own extras are older than this and
// are covered by the usual update nudge.

import { compareHelperVersions, parseHelperVersion, AGENT_EXTRAS_MIN_HELPER_VERSION } from "./helper-version";
import { forMachine } from "./machine-words";
import type { TerminalOs } from "./platform";

/** What one launch asked the helper on this Mac to do. */
export interface LaunchAsks {
  sid: string;
  agent: "claude" | "codex" | "antigravity";
  /** Another session is live on the board, so this one should get its own copy. */
  copy: boolean;
  auto: boolean;
  remoteControl: boolean;
  /** A model was sent with the launch: not on "my machine's default", nor on a resume. */
  model: boolean;
}

/** True only for a version that was reported and is older. Nothing is claimed before the helper says. */
export function helperIsTooOldForAgentExtras(raw: string | null | undefined): boolean {
  const have = parseHelperVersion(raw);
  const min = parseHelperVersion(AGENT_EXTRAS_MIN_HELPER_VERSION);
  return have !== null && min !== null && compareHelperVersions(have, min) < 0;
}

/** One sentence per thing left out, in the order they're shown. */
export function olderHelperNotices(
  asks: LaunchAsks | null,
  helperVersion: string | null | undefined,
  opts: { copyElsewhere?: boolean; os?: TerminalOs | null } = {},
): string[] {
  if (!asks || asks.agent === "claude" || !helperIsTooOldForAgentExtras(helperVersion)) return [];
  const name = asks.agent === "codex" ? "Codex" : "Antigravity";
  const old = "Your VibeCodes Mac app is too old";
  const out: string[] = [];
  if (asks.agent === "antigravity") {
    out.push(`${old} to use Antigravity's workflow tiers, so its steps run on this session's own model.`);
  }
  // Codex's model reaches an older app; Antigravity's is dropped without a word.
  if (asks.agent === "antigravity" && asks.model) {
    out.push(`${old} to start Antigravity on the chosen model and effort, so this session is using Antigravity's own default.`);
  }
  if (asks.copy && !opts.copyElsewhere) {
    out.push(`${old} to give ${name} its own copy, so this session is sharing the project folder.`);
  }
  if (asks.auto) out.push(`${old} to use auto mode with ${name}, so this session started without it.`);
  if (asks.remoteControl) out.push(`${old} to turn on Remote Control for ${name}, so this session started without it.`);
  return out.map((text) => forMachine(text, opts.os));
}

/**
 * Is every other live session on this board known to be on another Mac? Then
 * nothing on this Mac is shared. False whenever that can't be told.
 */
export function copyIsElsewhere(
  rows: ReadonlyArray<{ sid: string; ideaId: string; status: string; machineLabel: string | null }>,
  where: { sid: string; ideaId: string; myMachines: readonly string[] },
): boolean {
  if (where.myMachines.length === 0) return false;
  const others = rows.filter((r) => r.sid !== where.sid && r.ideaId === where.ideaId && r.status === "active");
  return others.length > 0 && others.every((r) => r.machineLabel !== null && !where.myMachines.includes(r.machineLabel));
}
