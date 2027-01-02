import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  ANTIGRAVITY_TIER_MODELS,
  antigravityEffortWithin,
  isAntigravityEffort,
} from "@/lib/antigravity-models";
import { replaceRetiredCodexModel } from "@/lib/retired-codex-models";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";

/**
 * Admin-configurable platform model-tier defaults (frontier -> Opus now —
 * stop hard-coding tier models). Shared by both the Next.js app (SSR mirror
 * for the profile / step-detail / admin UI) and mcp-server (claim-time
 * resolution in both MCP modes — stdio service-role and remote per-user RLS).
 *
 * This module is imported by mcp-server via a relative path
 * ("../../../src/lib/platform-model-defaults"), same convention as
 * workflow-helpers.ts and ai-helpers.ts — keep it framework-agnostic (no
 * "use server", no Next.js-only imports) so it works in both runtimes.
 */

export type ModelTierKey = "frontier" | "standard" | "cheap";

export interface PlatformModelDefaults {
  /** Platform-wide Task-tool `model` alias for each tier, e.g. { frontier: "opus", standard: "sonnet", cheap: "haiku" }. Free text — a new model family needs no schema change. */
  defaults: Record<ModelTierKey, string>;
  /** Single-hop alias->alias fallback chain used when the resolved model is unavailable on the caller's plan/session. */
  fallback: Record<string, string>;
}

export const PLATFORM_MODEL_DEFAULTS_KEY = "model_tier_defaults";

/**
 * Seed / typed fallback — the safe floor "Reset to seed" restores, and what
 * getPlatformModelDefaults() returns when the platform_settings row is
 * missing or malformed. The LIVE, admin-editable value lives in the
 * platform_settings table; this constant is never mutated at runtime.
 *
 * Immediate required outcome (frontier -> Opus): frontier's default is the
 * "opus" family alias (resolves to Opus 5 today, and to whatever Opus ships
 * next). standard/cheap and the fallback chain are unchanged from the
 * pre-existing hard-coded MODEL_TIER_TO_SUBAGENT_MODEL / MODEL_TIER_FALLBACK
 * constants they replace.
 */
export const SEED_PLATFORM_MODEL_DEFAULTS: PlatformModelDefaults = {
  defaults: { frontier: "opus", standard: "sonnet", cheap: "haiku" },
  fallback: { fable: "opus", opus: "fable", sonnet: "opus", haiku: "sonnet" },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Structural validation only — free-text model families are allowed by
 * design (AC: new model families need no schema change), so this checks
 * *shape*, never the model strings' contents. Invalid shape -> caller falls
 * back to the seed constants and logs a warning; it never throws.
 */
export function isValidPlatformModelDefaults(value: unknown): value is PlatformModelDefaults {
  if (!isPlainObject(value)) return false;
  const { defaults, fallback } = value;
  if (!isPlainObject(defaults) || !isPlainObject(fallback)) return false;

  for (const tier of ["frontier", "standard", "cheap"] as const) {
    if (typeof defaults[tier] !== "string" || defaults[tier].trim().length === 0) return false;
  }
  for (const [key, val] of Object.entries(fallback)) {
    if (typeof key !== "string" || typeof val !== "string" || val.trim().length === 0) return false;
  }
  return true;
}

/**
 * The Claude models and backups in a saved row, whichever way it was saved: the
 * old flat shape, or one block per agent (what the admin "Platform" tab writes).
 * Null when it is neither.
 */
export function claudePlatformModelDefaults(value: unknown): PlatformModelDefaults | null {
  if (isValidPlatformModelDefaults(value)) return value;
  if (!isValidTierShape(value, ["claude"])) return null;
  const { defaults, fallback } = value as AgentAwarePlatformModelDefaults;
  return {
    defaults: {
      frontier: defaults.frontier.claude.model,
      standard: defaults.standard.claude.model,
      cheap: defaults.cheap.claude.model,
    },
    fallback: fallback.claude,
  };
}

/**
 * Reads the platform-wide model-tier defaults (super-admin configurable via
 * the admin "Platform" tab). Missing row, malformed value, or a query error
 * ALL degrade to the seed constants + a logger.warn — this is read on the
 * claim_next_step/complete_step/fail_step hot path and must never throw or
 * crash a claim. Per-request, no cache (correctness over staleness — a
 * super-admin's edit must apply on the very next claim).
 */
export async function getPlatformModelDefaults(
  supabase: SupabaseClient<Database>
): Promise<PlatformModelDefaults> {
  try {
    const { data, error } = await supabase
      .from("platform_settings")
      .select("value")
      .eq("key", PLATFORM_MODEL_DEFAULTS_KEY)
      .maybeSingle();

    if (error) {
      logger.warn("Failed to read platform_settings.model_tier_defaults — using seed defaults", {
        error: error.message,
      });
      return SEED_PLATFORM_MODEL_DEFAULTS;
    }

    if (!data) {
      // Missing row (first boot / not yet saved) -> seed constants, no warning
      // (this is an expected, documented state, not an error).
      return SEED_PLATFORM_MODEL_DEFAULTS;
    }

    const saved = claudePlatformModelDefaults(data.value);
    if (!saved) {
      logger.warn("Invalid platform_settings.model_tier_defaults value — using seed defaults", {
        value: data.value,
      });
      return SEED_PLATFORM_MODEL_DEFAULTS;
    }

    return saved;
  } catch (err) {
    logger.warn("Unexpected error reading platform_settings.model_tier_defaults — using seed defaults", {
      error: err instanceof Error ? err.message : String(err),
    });
    return SEED_PLATFORM_MODEL_DEFAULTS;
  }
}

// ============================================================
// Agent-aware model tiers (Codex model-tier task, FR-1/FR-2/FR-6)
//
// "Make Codex run each workflow step at its configured model, not just
// Claude." A step's tier now resolves to BOTH a Claude entry (Task-tool
// alias + effort) and a Codex entry (model id + effort) — this section adds
// that agent-aware representation ON TOP of the flat PlatformModelDefaults
// above rather than replacing it. The admin "Platform" tab has written the
// agent-aware shape since it was rebuilt for it; getPlatformModelDefaults reads
// the Claude half of either shape (claudePlatformModelDefaults). Since
// platform_settings.value and users.model_tier_map are both JSONB, the same
// column transparently accepts either shape: normalizeToAgentAwarePlatformModelDefaults
// / normalizeUserModelTierMap upgrade an old flat row into the Claude block
// of the agent-aware shape, and pass an already-agent-aware row through
// unchanged. Read here at claim/complete/fail time
// (mcp-server/src/tools/workflows.ts); never throws — malformed input
// degrades to the seed, same posture as getPlatformModelDefaults above.
// ============================================================

export type AgentKind = "claude" | "codex" | "antigravity";
const AGENT_KINDS = ["claude", "codex", "antigravity"] as const;

/**
 * Reasoning-effort ladders — one per agent (Nick, 8 Oct 2026: "I need to be
 * able to set ALL effort levels", replacing the earlier low/medium/high
 * placeholder). Each agent's list is exactly what its own CLI accepts:
 * Claude Code's effort slider is low/medium/high/xhigh/max; Codex's
 * `-c model_reasoning_effort=` is minimal/low/medium/high/xhigh (no "max");
 * Antigravity's `--effort` is low/medium/high/xhigh, and some of its models
 * stop at high (see antigravity-models.ts).
 * Effort is a separate stored field for every agent (Nick's approval-gate
 * note 2). Widening a list is never a breaking change to a stored value.
 */
export const CLAUDE_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export const CODEX_EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh"] as const;

/** Every level any agent accepts, lowest to highest — the shape of stored
 *  and self-reported values. Use {@link isEffortForAgent} wherever the agent
 *  is known, so Claude is never given "minimal" nor Codex "max". */
export const REASONING_EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORT_LEVELS)[number];

export const EFFORT_LEVELS_BY_AGENT: Record<AgentKind, readonly ReasoningEffort[]> = {
  claude: CLAUDE_EFFORT_LEVELS,
  codex: CODEX_EFFORT_LEVELS,
  antigravity: ANTIGRAVITY_EFFORT_LEVELS,
};

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (REASONING_EFFORT_LEVELS as readonly string[]).includes(value);
}

/** True when `value` is an effort level this agent's CLI accepts. */
export function isEffortForAgent(agent: AgentKind, value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (EFFORT_LEVELS_BY_AGENT[agent] as readonly string[]).includes(value);
}

/** One agent's resolved model + effort for a tier. Both fields are required
 *  once resolved — FR-6: "a tier entry with a model but no effort is invalid." */
export interface AgentTierEntry {
  model: string;
  effort: ReasoningEffort;
}

export interface AgentAwareTierEntry {
  claude: AgentTierEntry;
  codex: AgentTierEntry;
  antigravity: AgentTierEntry;
}

export interface AgentAwarePlatformModelDefaults {
  defaults: Record<ModelTierKey, AgentAwareTierEntry>;
  fallback: {
    claude: Record<string, string>;
    codex: Record<string, string>;
    antigravity: Record<string, string>;
  };
}

/**
 * Seed Codex model ids — approved by Nick on card #1128 (10 Dec 2026). Current
 * Codex lineup: GPT-6.2 Astra (Frontier), GPT-6.1 Terra (Standard), GPT-6 Luna
 * (Cheap) and GPT-6.2 Sol (the backup). GPT-5.6 Terra and Sol retire on 23 Dec
 * 2026. Effort levels are unchanged by that approval. Free text is always
 * accepted (FR-1), so any user can override.
 *
 * The Antigravity values were approved by Nick on card #1187 (29 Dec 2026).
 * This is the one place they are set: the workflow levels, their backups, and
 * the model a session starts on when nothing else is chosen (the Standard
 * level).
 */
export const SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS: AgentAwarePlatformModelDefaults = {
  defaults: {
    frontier: {
      claude: { model: SEED_PLATFORM_MODEL_DEFAULTS.defaults.frontier, effort: "medium" },
      codex: { model: "gpt-6.2-astra", effort: "high" },
      antigravity: { model: "gemini-4-neon", effort: "high" },
    },
    standard: {
      claude: { model: SEED_PLATFORM_MODEL_DEFAULTS.defaults.standard, effort: "medium" },
      codex: { model: "gpt-6.1-terra", effort: "medium" },
      antigravity: { model: "gemini-helium", effort: "medium" },
    },
    cheap: {
      claude: { model: SEED_PLATFORM_MODEL_DEFAULTS.defaults.cheap, effort: "low" },
      codex: { model: "gpt-6-luna", effort: "low" },
      antigravity: { model: "gemini-4-hydrogen", effort: "low" },
    },
  },
  fallback: {
    claude: SEED_PLATFORM_MODEL_DEFAULTS.fallback,
    // Every model backs up to Sol; Sol itself backs up to Astra.
    codex: {
      "gpt-6.2-astra": "gpt-6.2-sol",
      "gpt-6.2-sol": "gpt-6.2-astra",
      "gpt-6.1-terra": "gpt-6.2-sol",
      "gpt-6-luna": "gpt-6.2-sol",
    },
    antigravity: {
      "gemini-4-neon": "gemini-4-carbon",
      "gemini-4-carbon": "gemini-4-neon",
      "gemini-helium": "gemini-4-neon",
      "gemini-4-hydrogen": "gemini-helium",
    },
  },
};

function isValidAgentTierEntry(agent: AgentKind, value: unknown): value is AgentTierEntry {
  if (!isPlainObject(value)) return false;
  if (typeof value.model !== "string" || value.model.trim().length === 0 || !isEffortForAgent(agent, value.effort)) {
    return false;
  }
  // A level hands work to a helper by the model's exact name, so only the known
  // Gemini models can run, each at an effort it has.
  if (agent !== "antigravity") return true;
  return (
    ANTIGRAVITY_TIER_MODELS.includes(value.model) &&
    isAntigravityEffort(value.effort) &&
    antigravityEffortWithin(value.model, value.effort) === value.effort
  );
}

function isValidFallbackMap(value: unknown): value is Record<string, string> {
  return isPlainObject(value) && Object.values(value).every((v) => typeof v === "string" && v.trim().length > 0);
}

function isValidTierShape(value: unknown, agents: readonly AgentKind[]): boolean {
  if (!isPlainObject(value)) return false;
  const { defaults, fallback } = value;
  if (!isPlainObject(defaults) || !isPlainObject(fallback)) return false;

  for (const tier of ["frontier", "standard", "cheap"] as const) {
    const entry = defaults[tier];
    if (!isPlainObject(entry)) return false;
    if (!agents.every((agent) => isValidAgentTierEntry(agent, entry[agent]))) return false;
  }
  return agents.every((agent) => isValidFallbackMap(fallback[agent]));
}

/** Structural validation of the full agent-aware shape (every agent, all 3 tiers, effort required). */
export function isValidAgentAwarePlatformModelDefaults(value: unknown): value is AgentAwarePlatformModelDefaults {
  return isValidTierShape(value, AGENT_KINDS);
}

/** A row saved with Claude and Codex but no (or an unusable) Antigravity block:
 *  fill only what Antigravity is missing, from the seed. */
function withAntigravity(row: AgentAwarePlatformModelDefaults): AgentAwarePlatformModelDefaults {
  const seed = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
  const entry = (tier: ModelTierKey): AgentAwareTierEntry => {
    const saved: unknown = row.defaults[tier].antigravity;
    return {
      ...row.defaults[tier],
      antigravity: isValidAgentTierEntry("antigravity", saved) ? saved : seed.defaults[tier].antigravity,
    };
  };
  const savedFallback: unknown = row.fallback.antigravity;
  return {
    defaults: { frontier: entry("frontier"), standard: entry("standard"), cheap: entry("cheap") },
    fallback: {
      ...row.fallback,
      antigravity: isValidFallbackMap(savedFallback) ? savedFallback : seed.fallback.antigravity,
    },
  };
}

/**
 * Upgrades a stored `model_tier_defaults` row to the agent-aware shape.
 * BACKWARD-COMPATIBLE (FR-2): an already agent-aware row passes through
 * unchanged; a row saved before Antigravity had levels keeps its Claude and
 * Codex values and takes Antigravity's from the seed; an old flat row
 * (isValidPlatformModelDefaults) reads as the Claude block, with the seed
 * effort per tier and the seed Codex and Antigravity blocks (nothing else is
 * knowable about them from such a row); anything else
 * malformed degrades to the full seed. Never throws — read on the claim hot
 * path.
 */
export function normalizeToAgentAwarePlatformModelDefaults(value: unknown): AgentAwarePlatformModelDefaults {
  if (isValidAgentAwarePlatformModelDefaults(value)) return value;
  if (isValidTierShape(value, ["claude", "codex"])) return withAntigravity(value as AgentAwarePlatformModelDefaults);

  if (isValidPlatformModelDefaults(value)) {
    const upgraded: AgentAwarePlatformModelDefaults = {
      defaults: {
        frontier: {
          claude: { model: value.defaults.frontier, effort: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.claude.effort },
          codex: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.codex,
          antigravity: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.antigravity,
        },
        standard: {
          claude: { model: value.defaults.standard, effort: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard.claude.effort },
          codex: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard.codex,
          antigravity: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard.antigravity,
        },
        cheap: {
          claude: { model: value.defaults.cheap, effort: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap.claude.effort },
          codex: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap.codex,
          antigravity: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap.antigravity,
        },
      },
      fallback: {
        claude: value.fallback,
        codex: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback.codex,
        antigravity: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback.antigravity,
      },
    };
    return upgraded;
  }

  return SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
}

/**
 * Agent-aware counterpart of getPlatformModelDefaults — same read (single
 * `platform_settings` row, key `model_tier_defaults`), normalized to the
 * agent-aware shape. This is what mcp-server/src/tools/workflows.ts reads at
 * claim/complete/fail time going forward; getPlatformModelDefaults above is
 * for callers that only need Claude's half. Never throws.
 */
export async function getAgentAwarePlatformModelDefaults(
  supabase: SupabaseClient<Database>
): Promise<AgentAwarePlatformModelDefaults> {
  try {
    const { data, error } = await supabase
      .from("platform_settings")
      .select("value")
      .eq("key", PLATFORM_MODEL_DEFAULTS_KEY)
      .maybeSingle();

    if (error) {
      logger.warn("Failed to read platform_settings.model_tier_defaults (agent-aware) — using seed defaults", {
        error: error.message,
      });
      return SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
    }
    if (!data) return SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;

    return normalizeToAgentAwarePlatformModelDefaults(data.value);
  } catch (err) {
    logger.warn("Unexpected error reading platform_settings.model_tier_defaults (agent-aware) — using seed defaults", {
      error: err instanceof Error ? err.message : String(err),
    });
    return SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
  }
}

/** One tier's per-agent user override — every field optional; a user may
 *  override just the model, just the effort, one agent only, etc. */
export type AgentAwareUserModelTierMap = Partial<
  Record<ModelTierKey, Partial<Record<AgentKind, Partial<AgentTierEntry>>>>
>;

/**
 * Normalizes a raw `users.model_tier_map` value (old flat `{frontier?: string,
 * standard?: string, cheap?: string}` shape, the new agent-aware shape, or
 * anything malformed) into the agent-aware shape. A legacy flat value's
 * string is a Claude-only model override with no stored effort (the
 * platform default's effort for that tier applies — see resolveModelTier).
 * Never throws; unrecognised shapes degrade to "no override" ({}).
 */
export function normalizeUserModelTierMap(raw: unknown): AgentAwareUserModelTierMap {
  if (!isPlainObject(raw)) return {};
  const result: AgentAwareUserModelTierMap = {};

  for (const tier of ["frontier", "standard", "cheap"] as const) {
    const tierValue = raw[tier];
    if (typeof tierValue === "string" && tierValue.trim().length > 0) {
      // Legacy flat shape: a bare model alias string is a Claude-only override.
      result[tier] = { claude: { model: tierValue } };
      continue;
    }
    if (!isPlainObject(tierValue)) continue;

    const entry: Partial<Record<AgentKind, Partial<AgentTierEntry>>> = {};
    for (const agent of AGENT_KINDS) {
      const agentValue = tierValue[agent];
      if (!isPlainObject(agentValue)) continue;
      const model = typeof agentValue.model === "string" && agentValue.model.trim().length > 0 ? agentValue.model : undefined;
      const effort = isEffortForAgent(agent, agentValue.effort) ? agentValue.effort : undefined;
      if (model !== undefined || effort !== undefined) {
        entry[agent] = { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
      }
    }
    if (Object.keys(entry).length > 0) result[tier] = entry;
  }

  return result;
}

export type ModelTierAgentResolution = { resolved: string; effort: ReasoningEffort; fallback: string };

/** Levels a single workflow step may carry (the Claude ladder). */
export const STEP_EFFORT_LEVELS = CLAUDE_EFFORT_LEVELS;

/** True when `value` is a level a workflow step may carry on its own. */
export function isStepEffort(value: unknown): value is (typeof STEP_EFFORT_LEVELS)[number] {
  return isEffortForAgent("claude", value);
}

/**
 * A step's own level as one agent runs it. Claude takes it as is. Codex and
 * Antigravity have no "max", so max runs as xhigh there (resolveModelTier then
 * lowers it for an Antigravity model that stops at high). Returns null when the
 * step has no valid level of its own (the tier's setting then applies).
 */
export function stepEffortForAgent(agent: AgentKind, stepEffort: unknown): ReasoningEffort | null {
  if (!isStepEffort(stepEffort)) return null;
  if (agent === "claude") return stepEffort;
  const mapped: ReasoningEffort = stepEffort === "max" ? "xhigh" : stepEffort;
  return isEffortForAgent(agent, mapped) ? mapped : null;
}

/**
 * Resolves a step's tier + agent to a concrete model + its fallback + its
 * required reasoning effort: the caller's model_tier_map override for this
 * tier/agent if set and valid, else the platform default (from
 * `platformDefaults`, defaulting to the agent-aware seed); fallback is
 * `platformDefaults.fallback[agent][resolved]`, falling back to the seed
 * fallback chain, and finally to the resolved model itself if neither knows
 * it (never a broken/undefined directive). `stepEffort` is the step's own
 * level (workflow step "Effort" setting); when valid it wins over the tier's
 * effort for any agent (Codex and Antigravity run max as xhigh). An
 * Antigravity effort is lowered to one the model has. Returns null for an unrecognised
 * tier (defensive — the enum already constrains stored values).
 *
 * `userModelTierMap` is the RAW `users.model_tier_map` value (either the
 * legacy flat shape or the new agent-aware shape) — normalized internally
 * via `normalizeUserModelTierMap`, so callers never need to know which shape
 * a given row is in.
 *
 * Claude override validity is checked against the SEED fallback chain's keys
 * (the fixed 4-alias set the per-user Models dialog offers) — this is
 * deliberately independent of `platformDefaults`, so a super-admin adding a
 * novel platform-default family never silently changes what counts as a
 * "valid" user override (per-user override precedence is preserved exactly).
 * Codex overrides are free text (FR-1: no fixed catalogue) — any non-empty
 * string the user configured is honored as-is; the catalogue in
 * src/lib/codex-models.ts drives UI advisories only, never acceptance.
 * Antigravity overrides must be one of the Gemini models a helper can be
 * started on.
 */
export function resolveModelTier(
  tier: "frontier" | "standard" | "cheap",
  agent: AgentKind = "claude",
  userModelTierMap?: unknown,
  platformDefaults: AgentAwarePlatformModelDefaults = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  stepEffort?: string | null
): ModelTierAgentResolution | null {
  const tierDefaults = platformDefaults.defaults[tier] ?? SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults[tier];
  if (!tierDefaults) return null;
  const platformAgentDefault = tierDefaults[agent];
  if (!platformAgentDefault) return null;

  const overrideEntry = normalizeUserModelTierMap(userModelTierMap)[tier]?.[agent];

  let resolvedModel = platformAgentDefault.model;
  if (overrideEntry?.model) {
    const validOverride =
      agent === "claude"
        ? overrideEntry.model in SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback.claude
        : agent === "antigravity"
          ? ANTIGRAVITY_TIER_MODELS.includes(overrideEntry.model)
          : true;
    if (validOverride) resolvedModel = overrideEntry.model;
  }
  // Safety net: a saved choice that still names a retiring Codex model is
  // swapped for its successor (see retired-codex-models.ts).
  if (agent === "codex") resolvedModel = replaceRetiredCodexModel(resolvedModel);
  const stepLevel = stepEffortForAgent(agent, stepEffort);
  const wantedEffort = stepLevel ?? overrideEntry?.effort ?? platformAgentDefault.effort;
  const resolvedEffort =
    agent === "antigravity" && isAntigravityEffort(wantedEffort)
      ? antigravityEffortWithin(resolvedModel, wantedEffort)
      : wantedEffort;

  const fallbackMap = platformDefaults.fallback[agent] ?? SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback[agent];
  const rawFallback =
    fallbackMap[resolvedModel] ??
    SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback[agent][resolvedModel] ??
    resolvedModel;
  const fallback = agent === "codex" ? replaceRetiredCodexModel(rawFallback) : rawFallback;

  return { resolved: resolvedModel, effort: resolvedEffort, fallback };
}
