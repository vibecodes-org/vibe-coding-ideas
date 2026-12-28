// Antigravity models and the effort levels each one offers, as `agy models`
// lists them (1.6.4, Dec 2026). Framework-agnostic (no "use server", no
// Supabase import) so client components, server actions and API routes share
// one list and one validator. The bridge checks the chosen pair against the
// Mac's own `agy models` again before launch, and says so if it isn't offered.

import { validateCodexModelValue, type CodexModelValidation } from "@/lib/codex-models";

export const ANTIGRAVITY_EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;
export type AntigravityEffort = (typeof ANTIGRAVITY_EFFORT_LEVELS)[number];

const FOUR = ANTIGRAVITY_EFFORT_LEVELS;
const THREE: readonly AntigravityEffort[] = ["low", "medium", "high"];
/** The Orchestrators set their own effort. */
const NONE: readonly AntigravityEffort[] = [];

export const KNOWN_ANTIGRAVITY_MODELS: readonly {
  value: string;
  label: string;
  efforts: readonly AntigravityEffort[];
}[] = [
  { value: "gemini-4-neon", label: "Gemini Neon", efforts: FOUR },
  { value: "gemini-4-carbon", label: "Gemini Carbon", efforts: THREE },
  { value: "gemini-helium", label: "Gemini Helium", efforts: FOUR },
  { value: "gemini-4-hydrogen", label: "Gemini Hydrogen", efforts: FOUR },
  { value: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", efforts: NONE },
  { value: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: NONE },
  { value: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: THREE },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: THREE },
];

const EFFORT_NAMES: Record<AntigravityEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "X-High",
};

function known(model: string) {
  return KNOWN_ANTIGRAVITY_MODELS.find((m) => m.value === model);
}

export function isKnownAntigravityModel(model: string): boolean {
  return known(model) !== undefined;
}

export function antigravityModelLabel(model: string): string {
  return known(model)?.label ?? model;
}

/** A model this list doesn't know is offered every level; the Mac has the last word. */
export function antigravityEffortsFor(model: string): readonly AntigravityEffort[] {
  return known(model)?.efforts ?? ANTIGRAVITY_EFFORT_LEVELS;
}

export function isAntigravityEffort(value: unknown): value is AntigravityEffort {
  return (ANTIGRAVITY_EFFORT_LEVELS as readonly unknown[]).includes(value);
}

export function validateAntigravityModelValue(value: string): CodexModelValidation {
  if (value.trim().length === 0) return { ok: false, reason: "Enter an Antigravity model name." };
  // The name is passed to `agy --model`, so it must not look like an option.
  if (value.startsWith("-") || !validateCodexModelValue(value).ok) {
    return { ok: false, reason: "That isn't a valid Antigravity model name." };
  }
  return { ok: true };
}

/** The one rule for a saved model and effort: Settings, Admin and the launch all use it. */
export function validateAntigravityPair(model: string, effort: string | null): CodexModelValidation {
  const name = validateAntigravityModelValue(model);
  if (!name.ok) return name;
  const levels = antigravityEffortsFor(model);
  if (levels.length === 0) {
    return effort === null
      ? { ok: true }
      : { ok: false, reason: `${antigravityModelLabel(model)} sets its own effort.` };
  }
  if (effort === null || !isAntigravityEffort(effort)) {
    return { ok: false, reason: "Choose an Antigravity model with its reasoning effort." };
  }
  return levels.includes(effort)
    ? { ok: true }
    : { ok: false, reason: `${antigravityModelLabel(model)} has no ${EFFORT_NAMES[effort]}.` };
}

/** The effort to show after picking `model`: what was chosen, else the site's level, else Medium. */
export function nextAntigravityEffort(
  model: string,
  current: AntigravityEffort | null,
  site: AntigravityEffort | null
): AntigravityEffort | null {
  const levels = antigravityEffortsFor(model);
  if (levels.length === 0) return null;
  const wanted = current ?? site ?? "medium";
  // Only the top level is ever missing, so the highest offered is the nearest.
  return levels.includes(wanted) ? wanted : levels[levels.length - 1];
}
