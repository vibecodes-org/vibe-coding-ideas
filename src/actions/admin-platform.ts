"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import {
  getPlatformModelDefaults,
  isValidPlatformModelDefaults,
  SEED_PLATFORM_MODEL_DEFAULTS,
  PLATFORM_MODEL_DEFAULTS_KEY,
  getAgentAwarePlatformModelDefaults,
  normalizeToAgentAwarePlatformModelDefaults,
  SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  CLAUDE_EFFORT_LEVELS,
  CODEX_EFFORT_LEVELS,
  isEffortForAgent,
  type PlatformModelDefaults,
  type AgentAwarePlatformModelDefaults,
} from "@/lib/platform-model-defaults";
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  ANTIGRAVITY_TIER_MODELS,
  antigravityEffortsFor,
  validateAntigravityPair,
} from "@/lib/antigravity-models";
import {
  getPlatformTerminalModelDefault,
  isValidPlatformTerminalModelDefault,
  TERMINAL_MODEL_DEFAULT_KEY,
} from "@/lib/terminal/platform-terminal-model";
import {
  getPlatformTerminalEffortDefault,
  isValidPlatformTerminalEffortDefault,
  TERMINAL_EFFORT_DEFAULT_KEY,
} from "@/lib/terminal/platform-terminal-effort";
import {
  getPlatformTerminalAutoCompactDefault,
  isValidPlatformAutoCompactDefault,
  TERMINAL_AUTO_COMPACT_DEFAULT_KEYS,
} from "@/lib/terminal/platform-terminal-auto-compact";
import { isAutoCompactStep, type AutoCompactAgent } from "@/lib/terminal/auto-compact";
import { validateTerminalModelValue, type TerminalAntigravityModelPair } from "@/lib/terminal/model-resolution";
import {
  getPlatformTerminalAntigravityModelDefault,
  isValidPlatformTerminalAntigravityModelDefault,
  TERMINAL_ANTIGRAVITY_MODEL_DEFAULT_KEY,
} from "@/lib/terminal/platform-terminal-antigravity-model";
import { validateCodexModelValue } from "@/lib/codex-models";
import {
  getPlatformTerminalCodexModelDefault,
  isValidPlatformTerminalCodexModelDefault,
  TERMINAL_CODEX_MODEL_DEFAULT_KEY,
  type PlatformTerminalCodexModelDefault,
} from "@/lib/terminal/platform-terminal-codex-model";

// ── Admin-configurable platform model-tier defaults ─────────────────────
// Super-admin-only read-for-admin / write. Any authenticated user can read
// platform_settings via RLS (needed at claim time in both MCP modes), but
// only the admin "Platform" tab surfaces it, and only this action's explicit
// is_super_admin check (mirroring src/actions/admin.ts:19-26) — defence in
// depth alongside the RLS write policy — allows a save.

// Free text throughout (AC: a novel model family needs no schema change) —
// bounded only by length, never restricted to a known enum.
const modelAliasSchema = z.string().trim().min(1).max(40);

const platformModelDefaultsInputSchema = z.object({
  defaults: z.object({
    frontier: modelAliasSchema,
    standard: modelAliasSchema,
    cheap: modelAliasSchema,
  }),
  fallback: z.record(modelAliasSchema, modelAliasSchema),
});

export type PlatformModelDefaultsInput = z.infer<typeof platformModelDefaultsInputSchema>;

export type PlatformModelDefaultsAudit = {
  value: PlatformModelDefaults;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
  /** True when there is no saved row yet — the UI shows the seed values with a "seed" pill. */
  isSeed: boolean;
};

async function requireSuperAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data: profile } = await supabase
    .from("users")
    .select("is_super_admin")
    .eq("id", user.id)
    .single();

  if (!profile?.is_super_admin) throw new Error("Super admin access required");

  return { supabase, userId: user.id };
}

/** Any authenticated user can call this (client hook mirror for the profile /
 *  step-detail / model-tier-select UI surfaces) — read is allowed for
 *  everyone per RLS; only the write path is super-admin gated. */
export async function getPlatformModelDefaultsAction(): Promise<PlatformModelDefaults> {
  const supabase = await createClient();
  return getPlatformModelDefaults(supabase);
}

/** Admin "Platform" tab read — includes the audit line (who/when) and whether
 *  the row is unsaved (still on the seed). Super-admin-only surface, but the
 *  read itself doesn't need to be gated (RLS already allows any authenticated
 *  read, and getPlatformModelDefaultsAction() above proves that's intentional). */
export async function getPlatformModelDefaultsForAdmin(): Promise<PlatformModelDefaultsAudit> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", PLATFORM_MODEL_DEFAULTS_KEY)
    .maybeSingle();

  if (!data) {
    return { value: SEED_PLATFORM_MODEL_DEFAULTS, updatedBy: null, updatedAt: null, isSeed: true };
  }

  const value = isValidPlatformModelDefaults(data.value) ? data.value : SEED_PLATFORM_MODEL_DEFAULTS;
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;

  return { value, updatedBy, updatedAt: data.updated_at, isSeed: false };
}

/**
 * Save the platform model-tier defaults. Super-admin-only (checked here
 * AND by the platform_settings RLS write policy — defence in depth). Audit
 * fields (updated_by/updated_at) are always stamped server-side, never
 * trusted from the client.
 */
export async function updatePlatformModelDefaults(
  input: PlatformModelDefaultsInput
): Promise<PlatformModelDefaults> {
  const parsed = platformModelDefaultsInputSchema.parse(input);
  const { supabase, userId } = await requireSuperAdmin();

  const { error } = await supabase.from("platform_settings").upsert({
    key: PLATFORM_MODEL_DEFAULTS_KEY,
    value: parsed,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    logger.error("Failed to save platform model tier defaults", { error: error.message, userId });
    throw new Error("Failed to save platform model defaults — try again");
  }

  return parsed;
}

// ── Agent-aware platform model-tier defaults (Codex model-tier task, FR-7 UI
// slice) ─────────────────────────────────────────────────────────────────
// Same super-admin-only read-for-admin / write posture as the flat action
// above, on the SAME platform_settings row (key model_tier_defaults — the
// column is JSONB and transparently accepts either shape, see
// platform-model-defaults.ts's module comment). This is what the admin
// "Platform" tab now reads and writes; updatePlatformModelDefaults above is
// kept only for any lingering flat-shape caller and its own tests — it is no
// longer called by the UI.

const claudeTierEntryInputSchema = z.object({
  model: z.string().trim().min(1).max(100),
  effort: z.enum(CLAUDE_EFFORT_LEVELS),
});

const codexTierEntryInputSchema = z.object({
  model: z.string().trim().min(1).max(100),
  effort: z.enum(CODEX_EFFORT_LEVELS),
});

const antigravityTierEntryInputSchema = z
  .object({ model: z.enum(ANTIGRAVITY_TIER_MODELS as [string, ...string[]]), effort: z.enum(ANTIGRAVITY_EFFORT_LEVELS) })
  .refine((entry) => antigravityEffortsFor(entry.model).includes(entry.effort), {
    message: "That Antigravity model doesn't have that effort",
    path: ["effort"],
  });

const tierInputSchema = z.object({
  claude: claudeTierEntryInputSchema,
  codex: codexTierEntryInputSchema,
  antigravity: antigravityTierEntryInputSchema,
});

const agentAwarePlatformModelDefaultsInputSchema = z.object({
  defaults: z.object({
    frontier: tierInputSchema,
    standard: tierInputSchema,
    cheap: tierInputSchema,
  }),
  fallback: z.object({
    claude: z.record(z.string(), z.string().trim().min(1).max(100)),
    codex: z.record(z.string(), z.string().trim().min(1).max(100)),
    antigravity: z.record(z.string(), z.enum(ANTIGRAVITY_TIER_MODELS as [string, ...string[]])),
  }),
});

// Callers pass the shared shape (effort typed as either agent's level); the
// schema above is what rejects a level the agent doesn't accept, server-side.
export type AgentAwarePlatformModelDefaultsInput = AgentAwarePlatformModelDefaults;

export type AgentAwarePlatformModelDefaultsAudit = {
  value: AgentAwarePlatformModelDefaults;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
  isSeed: boolean;
};

/** Any authenticated user can call this — same read-for-everyone posture as
 *  getPlatformModelDefaultsAction above. Used by usePlatformAgentAwareModelDefaults(). */
export async function getAgentAwarePlatformModelDefaultsAction(): Promise<AgentAwarePlatformModelDefaults> {
  const supabase = await createClient();
  return getAgentAwarePlatformModelDefaults(supabase);
}

/** Admin "Platform" tab read — audit line + isSeed, normalized so a legacy
 *  flat row (or one saved before this slice existed) upgrades transparently
 *  instead of showing raw/invalid JSON. */
export async function getAgentAwarePlatformModelDefaultsForAdmin(): Promise<AgentAwarePlatformModelDefaultsAudit> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", PLATFORM_MODEL_DEFAULTS_KEY)
    .maybeSingle();

  if (!data) {
    return { value: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS, updatedBy: null, updatedAt: null, isSeed: true };
  }

  const value = normalizeToAgentAwarePlatformModelDefaults(data.value);
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;

  return { value, updatedBy, updatedAt: data.updated_at, isSeed: false };
}

/**
 * Save the agent-aware platform model-tier defaults. Super-admin-only
 * (checked here AND by RLS — defence in depth). Beyond the zod shape check
 * (every tier × agent has a non-empty model and a valid effort — AC-3's rule
 * applies here too, though the UI should never let an incomplete pair
 * reach Save), every Codex model id (both the per-tier defaults and the
 * fallback chain) is re-validated with validateCodexModelValue — it's later
 * passed to `codex -m`, so shell-safety is enforced server-side regardless of
 * what the client sent.
 */
export async function updateAgentAwarePlatformModelDefaults(
  input: AgentAwarePlatformModelDefaultsInput
): Promise<AgentAwarePlatformModelDefaults> {
  const parsed = agentAwarePlatformModelDefaultsInputSchema.parse(input);

  for (const tier of ["frontier", "standard", "cheap"] as const) {
    const validation = validateCodexModelValue(parsed.defaults[tier].codex.model);
    if (!validation.ok) {
      throw new Error(`${tier} (Codex): ${validation.reason}`);
    }
  }
  for (const [key, model] of Object.entries(parsed.fallback.codex)) {
    const validation = validateCodexModelValue(model);
    if (!validation.ok) {
      throw new Error(`Codex fallback for "${key}": ${validation.reason}`);
    }
  }

  const { supabase, userId } = await requireSuperAdmin();

  const { error } = await supabase.from("platform_settings").upsert({
    key: PLATFORM_MODEL_DEFAULTS_KEY,
    value: parsed,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    logger.error("Failed to save agent-aware platform model tier defaults", { error: error.message, userId });
    throw new Error("Failed to save platform model defaults — try again");
  }

  return parsed;
}

// ── Admin-configurable terminal starting-model default (task c4ca2d95) ─────
// Same super-admin-only read-for-admin / write posture as the model-tier
// defaults above, but a SEPARATE platform_settings key (own Save/audit/
// error boundary — design decision, docs/terminal-starting-model-design.html
// §0) and, per Nick's binding approval-gate note, NO seed: an admin can
// clear this back to "unset", at which point resolution omits the model
// entirely (see resolveEffectiveTerminalModel in
// src/lib/terminal/model-resolution.ts).

export type PlatformTerminalModelAudit = {
  /** null = no platform default set — resolution omits the model entirely. */
  value: string | null;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
};

/** Any authenticated user can call this (mirrors getPlatformModelDefaultsAction —
 *  read is allowed for everyone per RLS; only the write path is super-admin gated).
 *  Used by the session-mint route and the chooser/launch-dialog launch-surface hooks. */
export async function getPlatformTerminalModelDefaultAction(): Promise<string | null> {
  const supabase = await createClient();
  return getPlatformTerminalModelDefault(supabase);
}

/** Admin "Platform" tab read — includes the audit line (who/when). Super-admin-only
 *  surface, but (like the tier-defaults read above) the read itself doesn't need to
 *  be gated — RLS already allows any authenticated read. */
export async function getPlatformTerminalModelDefaultForAdmin(): Promise<PlatformTerminalModelAudit> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", TERMINAL_MODEL_DEFAULT_KEY)
    .maybeSingle();

  if (!data) {
    return { value: null, updatedBy: null, updatedAt: null };
  }

  const value = isValidPlatformTerminalModelDefault(data.value) ? data.value.model : null;
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;

  return { value, updatedBy, updatedAt: data.updated_at };
}

/**
 * Save (or clear) the platform terminal starting-model default. Super-admin-only
 * (checked here AND by the platform_settings RLS write policy — defence in depth).
 * `model: null` clears the platform default back to unset (DELETEs the row) — this
 * is a legitimate, meaningful choice here (unlike the tier defaults, which always
 * have a seed to fall back to), not an error case.
 */
export async function updatePlatformTerminalModelDefault(model: string | null): Promise<string | null> {
  const { supabase, userId } = await requireSuperAdmin();

  if (model === null) {
    const { error } = await supabase.from("platform_settings").delete().eq("key", TERMINAL_MODEL_DEFAULT_KEY);
    if (error) {
      logger.error("Failed to clear platform terminal model default", { error: error.message, userId });
      throw new Error("Failed to clear the terminal starting model — try again");
    }
    return null;
  }

  const trimmed = model.trim();
  const validation = validateTerminalModelValue(trimmed);
  if (!validation.ok) {
    throw new Error(validation.reason);
  }

  const { error } = await supabase.from("platform_settings").upsert({
    key: TERMINAL_MODEL_DEFAULT_KEY,
    value: { model: trimmed },
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    logger.error("Failed to save platform terminal model default", { error: error.message, userId });
    throw new Error("Failed to save the terminal starting model — try again");
  }

  return trimmed;
}

// ── Admin-configurable terminal starting-effort default (task 18a37612) ─────
// Site-wide Claude starting effort. A SEPARATE platform_settings key from the
// model default (own Save/audit; the model card's Clear must not wipe it),
// no seed: cleared = nothing is sent. A user's own setting overrides it.

export type PlatformTerminalEffortAudit = {
  /** null = no site default: Claude Code decides. */
  value: string | null;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
};

/** Any authenticated user can call this (RLS read is open). */
export async function getPlatformTerminalEffortDefaultAction(): Promise<string | null> {
  const supabase = await createClient();
  return getPlatformTerminalEffortDefault(supabase);
}

/** Admin "Platform" tab read, with the who/when audit line. */
export async function getPlatformTerminalEffortDefaultForAdmin(): Promise<PlatformTerminalEffortAudit> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", TERMINAL_EFFORT_DEFAULT_KEY)
    .maybeSingle();

  if (!data) {
    return { value: null, updatedBy: null, updatedAt: null };
  }

  const value = isValidPlatformTerminalEffortDefault(data.value) ? data.value.effort : null;
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;

  return { value, updatedBy, updatedAt: data.updated_at };
}

/**
 * Save (or clear) the site-wide Claude starting effort. Super-admin-only
 * (here AND by the platform_settings RLS write policy). `null` DELETEs the row.
 */
export async function updatePlatformTerminalEffortDefault(effort: string | null): Promise<string | null> {
  const { supabase, userId } = await requireSuperAdmin();

  if (effort === null) {
    const { error } = await supabase.from("platform_settings").delete().eq("key", TERMINAL_EFFORT_DEFAULT_KEY);
    if (error) {
      logger.error("Failed to clear platform terminal effort default", { error: error.message, userId });
      throw new Error("Failed to clear the terminal starting effort — try again");
    }
    return null;
  }

  if (!isEffortForAgent("claude", effort)) {
    throw new Error("Choose a valid Claude effort");
  }

  const { error } = await supabase.from("platform_settings").upsert({
    key: TERMINAL_EFFORT_DEFAULT_KEY,
    value: { effort },
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    logger.error("Failed to save platform terminal effort default", { error: error.message, userId });
    throw new Error("Failed to save the terminal starting effort — try again");
  }

  return effort;
}

// ── Admin-configurable terminal memory-limit default (task 5e654dd1) ────────
// Site-wide memory limit (auto-compact window) per agent. One platform_settings
// key per agent so Clear on one never wipes the other. Cleared = nothing is
// sent (the agent decides). A user's own setting overrides it.

export type PlatformTerminalAutoCompactAudit = {
  /** null = no site default: the agent decides. */
  value: number | null;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
};

function assertAutoCompactAgent(agent: unknown): AutoCompactAgent {
  if (agent !== "claude" && agent !== "codex") throw new Error("Choose Claude or Codex");
  return agent;
}

/** Any authenticated user can call this (RLS read is open). */
export async function getPlatformTerminalAutoCompactDefaultAction(agent: AutoCompactAgent): Promise<number | null> {
  const supabase = await createClient();
  return getPlatformTerminalAutoCompactDefault(supabase, assertAutoCompactAgent(agent));
}

/** Admin "Platform" tab read, with the who/when audit line. */
export async function getPlatformTerminalAutoCompactDefaultForAdmin(
  agent: AutoCompactAgent
): Promise<PlatformTerminalAutoCompactAudit> {
  const checked = assertAutoCompactAgent(agent);
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", TERMINAL_AUTO_COMPACT_DEFAULT_KEYS[checked])
    .maybeSingle();

  if (!data) {
    return { value: null, updatedBy: null, updatedAt: null };
  }

  const value = isValidPlatformAutoCompactDefault(data.value) ? data.value.window : null;
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;

  return { value, updatedBy, updatedAt: data.updated_at };
}

/**
 * Save (or clear) the site-wide memory limit for one agent. Super-admin-only
 * (here AND by the platform_settings RLS write policy). `null` DELETEs the
 * row. Only that agent's offered steps are accepted.
 */
export async function updatePlatformTerminalAutoCompactDefault(
  agent: AutoCompactAgent,
  window: number | null
): Promise<number | null> {
  const { supabase, userId } = await requireSuperAdmin();
  const checked = assertAutoCompactAgent(agent);
  const key = TERMINAL_AUTO_COMPACT_DEFAULT_KEYS[checked];

  if (window === null) {
    const { error } = await supabase.from("platform_settings").delete().eq("key", key);
    if (error) {
      logger.error("Failed to clear platform terminal memory limit default", { error: error.message, userId, agent: checked });
      throw new Error("Failed to clear the terminal memory limit — try again");
    }
    return null;
  }

  if (!isAutoCompactStep(checked, window)) {
    throw new Error("Choose a valid memory limit");
  }

  const { error } = await supabase.from("platform_settings").upsert({
    key,
    value: { window },
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    logger.error("Failed to save platform terminal memory limit default", { error: error.message, userId, agent: checked });
    throw new Error("Failed to save the terminal memory limit — try again");
  }

  return window;
}

export type PlatformTerminalCodexModelAudit = {
  value: PlatformTerminalCodexModelDefault | null;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
};

/** Public read used by Profile and session launch resolution. */
export async function getPlatformTerminalCodexModelDefaultAction(): Promise<PlatformTerminalCodexModelDefault | null> {
  const supabase = await createClient();
  return getPlatformTerminalCodexModelDefault(supabase) as Promise<PlatformTerminalCodexModelDefault | null>;
}

export async function getPlatformTerminalCodexModelDefaultForAdmin(): Promise<PlatformTerminalCodexModelAudit> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", TERMINAL_CODEX_MODEL_DEFAULT_KEY)
    .maybeSingle();

  if (!data) return { value: null, updatedBy: null, updatedAt: null };
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;
  return {
    value: isValidPlatformTerminalCodexModelDefault(data.value) ? data.value : null,
    updatedBy,
    updatedAt: data.updated_at,
  };
}

/** Saves model and effort as one JSON value so launch resolution never mixes sources. */
export async function updatePlatformTerminalCodexModelDefault(
  value: PlatformTerminalCodexModelDefault | null
): Promise<PlatformTerminalCodexModelDefault | null> {
  const { supabase, userId } = await requireSuperAdmin();
  if (value === null) {
    const { error } = await supabase.from("platform_settings").delete().eq("key", TERMINAL_CODEX_MODEL_DEFAULT_KEY);
    if (error) {
      logger.error("Failed to clear platform Codex terminal default", { error: error.message, userId });
      throw new Error("Failed to clear the Codex terminal starting model — try again");
    }
    return null;
  }

  const model = value.model.trim();
  const validation = validateCodexModelValue(model);
  if (!validation.ok) throw new Error(validation.reason);
  if (!(CODEX_EFFORT_LEVELS as readonly string[]).includes(value.effort)) throw new Error("Choose a valid Codex reasoning effort");

  const saved = { model, effort: value.effort };
  const { error } = await supabase.from("platform_settings").upsert({
    key: TERMINAL_CODEX_MODEL_DEFAULT_KEY,
    value: saved,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });
  if (error) {
    logger.error("Failed to save platform Codex terminal default", { error: error.message, userId });
    throw new Error("Failed to save the Codex terminal starting model — try again");
  }
  return saved;
}

export type PlatformTerminalAntigravityModelAudit = {
  value: TerminalAntigravityModelPair | null;
  updatedBy: { id: string; full_name: string | null } | null;
  updatedAt: string | null;
};

/** Public read used by Settings and session launch resolution. */
export async function getPlatformTerminalAntigravityModelDefaultAction(): Promise<TerminalAntigravityModelPair | null> {
  const supabase = await createClient();
  return getPlatformTerminalAntigravityModelDefault(supabase);
}

export async function getPlatformTerminalAntigravityModelDefaultForAdmin(): Promise<PlatformTerminalAntigravityModelAudit> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("platform_settings")
    .select("value, updated_at, updated_by:users!platform_settings_updated_by_fkey(id, full_name)")
    .eq("key", TERMINAL_ANTIGRAVITY_MODEL_DEFAULT_KEY)
    .maybeSingle();

  // Unreadable must not look like "not set": the screen would offer to overwrite it.
  if (error) {
    logger.error("Failed to read platform Antigravity terminal default", { error: error.message });
    throw new Error("Failed to load the Antigravity terminal starting model — try again");
  }
  if (!data) return { value: null, updatedBy: null, updatedAt: null };
  const updatedBy = Array.isArray(data.updated_by) ? data.updated_by[0] ?? null : data.updated_by ?? null;
  return {
    value: isValidPlatformTerminalAntigravityModelDefault(data.value) ? data.value : null,
    updatedBy,
    updatedAt: data.updated_at,
  };
}

/** Saves model and effort as one JSON value so launch resolution never mixes sources. */
export async function updatePlatformTerminalAntigravityModelDefault(
  value: TerminalAntigravityModelPair | null
): Promise<TerminalAntigravityModelPair | null> {
  const { supabase, userId } = await requireSuperAdmin();
  if (value === null) {
    const { error } = await supabase.from("platform_settings").delete().eq("key", TERMINAL_ANTIGRAVITY_MODEL_DEFAULT_KEY);
    if (error) {
      logger.error("Failed to clear platform Antigravity terminal default", { error: error.message, userId });
      throw new Error("Failed to clear the Antigravity terminal starting model — try again");
    }
    return null;
  }

  const saved = { model: value.model.trim(), effort: value.effort };
  const validation = validateAntigravityPair(saved.model, saved.effort);
  if (!validation.ok) throw new Error(validation.reason);

  const { error } = await supabase.from("platform_settings").upsert({
    key: TERMINAL_ANTIGRAVITY_MODEL_DEFAULT_KEY,
    value: saved,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });
  if (error) {
    logger.error("Failed to save platform Antigravity terminal default", { error: error.message, userId });
    throw new Error("Failed to save the Antigravity terminal starting model — try again");
  }
  return saved;
}
