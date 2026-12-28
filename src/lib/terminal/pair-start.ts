// The model and effort a fresh Codex or Antigravity terminal starts on, as the
// start panel words it (card 1187). Same precedence as the session mint, which
// calls the same two resolvers.

import { antigravityModelLabel } from "@/lib/antigravity-models";
import { validateCodexModelValue, validateReasoningEffort } from "@/lib/codex-models";
import { EFFORT_LABELS } from "@/lib/terminal/claude-effort";
import { isReasoningEffort } from "@/lib/platform-model-defaults";
import {
  resolveEffectiveTerminalAntigravityModelWithSource,
  resolveEffectiveTerminalCodexModelWithSource,
  type TerminalAntigravityModelPair,
  type TerminalCodexModelPair,
  type TerminalCodexModelSource,
} from "@/lib/terminal/model-resolution";

/** A person's saved starting pair for one agent, as their row holds it. */
export interface ViewerTerminalPair {
  model: string | null;
  effort: string | null;
}

export interface ViewerTerminalPairs {
  codex: ViewerTerminalPair;
  antigravity: ViewerTerminalPair;
}

export interface TerminalPairStart {
  modelLabel: string | null;
  effort: string | null;
  source: TerminalCodexModelSource;
}

export function resolveTerminalPairStarts(input: {
  viewer: ViewerTerminalPairs;
  platformCodex: TerminalCodexModelPair | null;
  platformAntigravity: TerminalAntigravityModelPair | null;
  standard: { codex: TerminalCodexModelPair; antigravity: TerminalAntigravityModelPair };
}): { codex: TerminalPairStart; antigravity: TerminalPairStart } {
  const codex = resolveEffectiveTerminalCodexModelWithSource({
    userModel: input.viewer.codex.model,
    userEffort: input.viewer.codex.effort,
    platformPair: input.platformCodex,
    fallbackPair: input.standard.codex,
    isValidModel: (value) => validateCodexModelValue(value).ok,
    isValidEffort: (value) => validateReasoningEffort(value).ok,
  });
  const antigravity = resolveEffectiveTerminalAntigravityModelWithSource({
    userModel: input.viewer.antigravity.model,
    userEffort: input.viewer.antigravity.effort,
    platformPair: input.platformAntigravity,
    fallbackPair: input.standard.antigravity,
  });
  return {
    codex: { modelLabel: codex.pair?.model ?? null, effort: codex.pair?.effort ?? null, source: codex.source },
    antigravity: {
      modelLabel: antigravity.pair ? antigravityModelLabel(antigravity.pair.model) : null,
      effort: antigravity.pair?.effort ?? null,
      source: antigravity.source,
    },
  };
}

/** The start panel's line ("chooser") or the per-task dialog's ("dialog"), worded like Claude's. */
export function terminalPairModelLine(start: TerminalPairStart, variant: "chooser" | "dialog"): string | null {
  const lead = variant === "chooser" ? "New sessions start on" : "Starts on";
  if (start.source === "machine") {
    return variant === "chooser"
      ? "New sessions use your machine's default model."
      : "Starts on your machine's default model.";
  }
  if (!start.modelLabel) return null;
  const who = start.source === "user" ? "your setting" : "platform default";
  const effort = isReasoningEffort(start.effort) ? ` · ${EFFORT_LABELS[start.effort]} effort` : "";
  return `${lead} ${start.modelLabel} · ${who}${effort}.`;
}
