"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { validateBio, validateAvatarUrl } from "@/lib/validation";
import { encrypt } from "@/lib/encryption";
import { MODEL_ALIASES, modelTierLabel, capitalizeModelName, type ModelTierMap, type ModelAlias } from "@/lib/constants";
import { MACHINE_DEFAULT_TERMINAL_MODEL, validateTerminalModelValue } from "@/lib/terminal/model-resolution";
import { isAutoCompactStep } from "@/lib/terminal/auto-compact";
import { normalizeAgent, type LaunchAgent } from "@/lib/terminal/agent-launch";
import {
  normalizeUserModelTierMap,
  isEffortForAgent,
  type AgentAwareUserModelTierMap,
  type AgentKind,
  type AgentTierEntry,
} from "@/lib/platform-model-defaults";
import { validateCodexModelValue } from "@/lib/codex-models";
import { ANTIGRAVITY_TIER_MODELS, antigravityModelLabel, validateAntigravityPair } from "@/lib/antigravity-models";

export async function updateProfile(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Not authenticated");
  }

  const fullName = (formData.get("full_name") as string)?.trim() || null;
  const bio = validateBio((formData.get("bio") as string) || null);
  const githubUsername = (formData.get("github_username") as string)?.trim() || null;
  const contactInfo = (formData.get("contact_info") as string)?.trim() || null;

  const updates: Record<string, unknown> = {
    full_name: fullName,
    bio,
    github_username: githubUsername,
    contact_info: contactInfo,
  };

  if (formData.has("avatar_url")) {
    updates.avatar_url = validateAvatarUrl(
      (formData.get("avatar_url") as string) || null
    );
  }

  const { error } = await supabase
    .from("users")
    .update(updates)
    .eq("id", user.id);

  if (error) {
    throw new Error(error.message);
  }

  revalidatePath(`/profile/${user.id}`);
}

export async function updateDefaultBoardColumns(
  columns: { title: string; is_done_column: boolean }[] | null
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  // Validate: at least 1 column, max 10, at least 1 done column if set
  if (columns !== null) {
    if (columns.length === 0) throw new Error("At least one column is required");
    if (columns.length > 10) throw new Error("Maximum 10 columns allowed");
    if (!columns.some((c) => c.is_done_column)) {
      throw new Error("At least one column must be marked as done");
    }
    for (const col of columns) {
      if (!col.title.trim()) throw new Error("Column titles cannot be empty");
      if (col.title.length > 100) throw new Error("Column titles must be under 100 characters");
    }
  }

  const { error } = await supabase
    .from("users")
    .update({ default_board_columns: columns })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
}

// ── API Key Management (BYOK) ──────────────────────────────────────────

export async function saveApiKey(apiKey: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error("API key cannot be empty");
  if (!trimmed.startsWith("sk-ant-")) {
    throw new Error("Invalid Anthropic API key format (should start with sk-ant-)");
  }

  const encrypted = encrypt(trimmed);

  const { error } = await supabase
    .from("users")
    .update({ encrypted_anthropic_key: encrypted })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
}

export async function removeApiKey() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { error } = await supabase
    .from("users")
    .update({ encrypted_anthropic_key: null })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
}

// ── Model Tier Mapping (P2b) ────────────────────────────────────────────
// Per-user override of the platform model-tier defaults (users.model_tier_map).
// Self-only: both actions operate on the authenticated user's own row.

const ModelTierMapSchema = z
  .object({
    frontier: z.enum(MODEL_ALIASES).optional(),
    standard: z.enum(MODEL_ALIASES).optional(),
    cheap: z.enum(MODEL_ALIASES).optional(),
  })
  .strict();

/**
 * Agent-aware read (Codex model-tier task, FR-7 UI slice) — routes the raw
 * `users.model_tier_map` column through normalizeUserModelTierMap so a
 * legacy flat row (a bare model alias string per tier), an already
 * agent-aware row, and a malformed/empty value all resolve consistently: the
 * legacy shape upgrades to a Claude-only override with no stored effort, an
 * agent-aware row passes through, and garbage degrades to "no override" ({}).
 * Never throws on shape — the DB round-trip itself can still throw/propagate.
 */
export async function getAgentAwareModelTierMap(): Promise<AgentAwareUserModelTierMap> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("model_tier_map")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return normalizeUserModelTierMap(data?.model_tier_map ?? null);
}

/**
 * Legacy flat read (QA Bug 2 fix) — now derived from the agent-aware read
 * above instead of a narrow cast of the raw column, so a genuinely
 * agent-aware row (Codex-only override, or an override missing its effort)
 * degrades correctly to "no Claude override for this tier" instead of
 * surfacing raw agent-aware JSON through the legacy flat type. Kept for
 * existing flat-shape consumers (updateModelTierMap below still writes this
 * shape) — new UI should read getAgentAwareModelTierMap directly.
 */
export async function getModelTierMap(): Promise<ModelTierMap | null> {
  const agentAware = await getAgentAwareModelTierMap();
  const flat: ModelTierMap = {};

  for (const tier of ["frontier", "standard", "cheap"] as const) {
    const claudeModel = agentAware[tier]?.claude?.model;
    if (claudeModel) flat[tier] = claudeModel;
  }

  return Object.keys(flat).length > 0 ? flat : null;
}

export async function updateModelTierMap(map: ModelTierMap): Promise<ModelTierMap | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const parsed = ModelTierMapSchema.safeParse(map);
  if (!parsed.success) {
    throw new Error("Invalid model tier map — keys must be frontier/standard/cheap and values fable/opus/sonnet/haiku");
  }

  // Empty map (all tiers reset to platform default) is stored as NULL, not "{}".
  const toStore = Object.keys(parsed.data).length > 0 ? parsed.data : null;

  const { error } = await supabase
    .from("users")
    .update({ model_tier_map: toStore })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
  return toStore;
}

const TIER_AGENT_LABELS: Record<AgentKind, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/**
 * The one check for a user's own workflow levels, used by both saves below.
 * Never trusts the client: a Claude model must be one of MODEL_ALIASES, a
 * Codex model must pass validateCodexModelValue (it's later passed to
 * `codex -m`), an Antigravity model must be one a helper can be started on
 * with an effort it has, and a model without an effort (or the reverse) is
 * rejected naming the tier and agent. A tier/agent with neither is left out.
 */
function tierMapToStore(map: AgentAwareUserModelTierMap): AgentAwareUserModelTierMap {
  const toStore: AgentAwareUserModelTierMap = {};

  for (const tier of ["frontier", "standard", "cheap"] as const) {
    const tierEntry = map[tier];
    if (tierEntry === undefined) continue;
    if (typeof tierEntry !== "object" || tierEntry === null || Array.isArray(tierEntry)) {
      throw new Error(`Invalid model tier map — the ${modelTierLabel(tier)} entry must be an object`);
    }

    const storedTier: Partial<Record<AgentKind, AgentTierEntry>> = {};

    for (const agent of ["claude", "codex", "antigravity"] as const) {
      const agentEntry = tierEntry[agent];
      if (agentEntry === undefined) continue;
      if (typeof agentEntry !== "object" || agentEntry === null || Array.isArray(agentEntry)) {
        throw new Error(`Invalid model tier map — the ${modelTierLabel(tier)} (${agent}) entry must be an object`);
      }

      const model = typeof agentEntry.model === "string" ? agentEntry.model.trim() : "";
      const effort = agentEntry.effort;

      // Neither field set for this agent — nothing to store, equivalent to
      // "platform default". Not an error: this is the staged-but-untouched state.
      if (!model && effort === undefined) continue;

      const agentLabel = TIER_AGENT_LABELS[agent];

      if (!model) {
        throw new Error(
          `Invalid model tier map — ${modelTierLabel(tier)} (${agentLabel}) has a reasoning effort but no model. Choose a model, or clear the effort to use the platform default.`
        );
      }

      if (agent === "claude") {
        if (!(MODEL_ALIASES as readonly string[]).includes(model)) {
          throw new Error(
            `Invalid model tier map — ${modelTierLabel(tier)} (Claude) must be one of: ${MODEL_ALIASES.join(", ")}`
          );
        }
      } else if (agent === "codex") {
        const validation = validateCodexModelValue(model);
        if (!validation.ok) {
          throw new Error(`Invalid model tier map — ${modelTierLabel(tier)} (Codex): ${validation.reason}`);
        }
      } else if (!ANTIGRAVITY_TIER_MODELS.includes(model)) {
        throw new Error(
          `Invalid model tier map — ${modelTierLabel(tier)} (Antigravity) must be one of: ${ANTIGRAVITY_TIER_MODELS.map(antigravityModelLabel).join(", ")}`
        );
      }

      if (effort === undefined || !isEffortForAgent(agent, effort)) {
        const modelDisplay =
          agent === "claude" ? capitalizeModelName(model) : agent === "antigravity" ? antigravityModelLabel(model) : model;
        throw new Error(`Choose a reasoning effort for ${modelDisplay} — ${modelTierLabel(tier)} (${agentLabel}).`);
      }

      if (agent === "antigravity") {
        const validation = validateAntigravityPair(model, effort);
        if (!validation.ok) {
          throw new Error(`Invalid model tier map — ${modelTierLabel(tier)} (Antigravity): ${validation.reason}`);
        }
      }

      storedTier[agent] = { model: agent === "claude" ? (model as ModelAlias) : model, effort };
    }

    if (Object.keys(storedTier).length > 0) {
      toStore[tier] = storedTier;
    }
  }

  return toStore;
}

/**
 * Agent-aware save (Codex model-tier task, FR-7 UI slice) — the Model Tiers
 * dialog's Save button calls this, not updateModelTierMap above. Every
 * model+effort is checked server-side (tierMapToStore). Empty result (every
 * tier reset) is stored as NULL, matching updateModelTierMap's convention
 * above.
 */
export async function updateAgentAwareModelTierMap(
  map: AgentAwareUserModelTierMap
): Promise<AgentAwareUserModelTierMap | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  if (typeof map !== "object" || map === null || Array.isArray(map)) {
    throw new Error("Invalid model tier map");
  }

  const toStore = tierMapToStore(map);

  const hasAnyOverride = Object.keys(toStore).length > 0;
  const valueToSave = hasAnyOverride ? toStore : null;

  const { error } = await supabase
    .from("users")
    .update({ model_tier_map: valueToSave })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
  return valueToSave;
}

export interface TerminalPreferencesInput {
  agentAwareModelTierMap: AgentAwareUserModelTierMap;
  terminalModel: string | null;
  terminalCodexModel: string | null;
  terminalCodexEffort: string | null;
  terminalAntigravityModel: string | null;
  terminalAntigravityEffort: string | null;
  /** Claude starting effort (users.terminal_effort); null = Default (site level, else Claude's own). */
  terminalEffort: string | null;
  /** Claude memory limit (users.terminal_auto_compact); null = Default. */
  terminalAutoCompact: number | null;
  /** Codex memory limit (users.terminal_codex_auto_compact); null = Default. */
  terminalCodexAutoCompact: number | null;
  terminalAutoAccept: boolean;
  terminalRemoteControl: boolean;
}

export interface TerminalPreferences {
  agentAwareModelTierMap: AgentAwareUserModelTierMap | null;
  terminalModel: string | null;
  terminalCodexModel: string | null;
  terminalCodexEffort: string | null;
  terminalAntigravityModel: string | null;
  terminalAntigravityEffort: string | null;
  /** Claude starting effort (users.terminal_effort); null = Default (site level, else Claude's own). */
  terminalEffort: string | null;
  /** Claude memory limit (users.terminal_auto_compact); null = Default. */
  terminalAutoCompact: number | null;
  /** Codex memory limit (users.terminal_codex_auto_compact); null = Default. */
  terminalCodexAutoCompact: number | null;
  terminalAutoAccept: boolean;
  terminalRemoteControl: boolean;
}

/**
 * Saves every value owned by the Model Tiers dialog in one row update. The
 * dialog has independent Claude, Codex and Antigravity preferences, but its Save affordance
 * is one transaction boundary: validate all values before mutating so a failed
 * save never leaves a subset of the dialog persisted.
 */
export async function updateTerminalPreferences(input: TerminalPreferencesInput): Promise<TerminalPreferences> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  if (
    typeof input !== "object" ||
    input === null ||
    typeof input.terminalAutoAccept !== "boolean" ||
    typeof input.terminalRemoteControl !== "boolean"
  ) {
    throw new Error("Invalid terminal preferences");
  }

  // Reuse the public actions' validators before the single write. Keeping the
  // normalisation here local also avoids a partially-written dialog when one
  // independent setting is malformed.
  const map = input.agentAwareModelTierMap;
  if (typeof map !== "object" || map === null || Array.isArray(map)) {
    throw new Error("Invalid model tier map");
  }
  const normalizedMap = tierMapToStore(map);

  let terminalModel: string | null = null;
  if (input.terminalModel !== null) {
    const model = input.terminalModel.trim();
    if (model !== MACHINE_DEFAULT_TERMINAL_MODEL) {
      const validation = validateTerminalModelValue(model);
      if (!validation.ok) throw new Error(validation.reason);
    }
    terminalModel = model;
  }

  let terminalCodexModel: string | null = null;
  let terminalCodexEffort: string | null = null;
  if (input.terminalCodexModel !== null) {
    const model = input.terminalCodexModel.trim();
    if (model === MACHINE_DEFAULT_TERMINAL_MODEL) {
      if (input.terminalCodexEffort !== null) throw new Error("Machine default cannot include a reasoning effort");
      terminalCodexModel = model;
    } else {
      if (input.terminalCodexEffort === null || !validateCodexModelValue(model).ok || !isEffortForAgent("codex", input.terminalCodexEffort)) {
        throw new Error("Choose a valid Codex model and reasoning effort");
      }
      terminalCodexModel = model;
      terminalCodexEffort = input.terminalCodexEffort;
    }
  } else if (input.terminalCodexEffort !== null) {
    throw new Error("Choose a Codex model with its reasoning effort");
  }

  // Antigravity's pair. A model that sets its own effort is saved without one.
  let terminalAntigravityModel: string | null = null;
  let terminalAntigravityEffort: string | null = null;
  if (input.terminalAntigravityModel !== null) {
    const model = input.terminalAntigravityModel.trim();
    if (model === MACHINE_DEFAULT_TERMINAL_MODEL) {
      if (input.terminalAntigravityEffort !== null) throw new Error("Machine default cannot include a reasoning effort");
    } else {
      const validation = validateAntigravityPair(model, input.terminalAntigravityEffort);
      if (!validation.ok) throw new Error(validation.reason);
      terminalAntigravityEffort = input.terminalAntigravityEffort;
    }
    terminalAntigravityModel = model;
  } else if (input.terminalAntigravityEffort !== null) {
    throw new Error("Choose an Antigravity model with its reasoning effort");
  }

  // Task 18a37612: Claude's starting effort. Whitelisted to Claude's ladder
  // (never Codex-only "minimal"); null = Default.
  const terminalEffort = input.terminalEffort ?? null;
  if (terminalEffort !== null && !isEffortForAgent("claude", terminalEffort)) {
    throw new Error("Choose a valid Claude effort");
  }

  // Task 5e654dd1: memory limits, each whitelisted to its agent's steps.
  const terminalAutoCompact = input.terminalAutoCompact ?? null;
  if (terminalAutoCompact !== null && !isAutoCompactStep("claude", terminalAutoCompact)) {
    throw new Error("Choose a valid Claude memory limit");
  }
  const terminalCodexAutoCompact = input.terminalCodexAutoCompact ?? null;
  if (terminalCodexAutoCompact !== null && !isAutoCompactStep("codex", terminalCodexAutoCompact)) {
    throw new Error("Choose a valid Codex memory limit");
  }

  const agentAwareModelTierMap = Object.keys(normalizedMap).length > 0 ? normalizedMap : null;
  const { error } = await supabase.from("users").update({
    model_tier_map: agentAwareModelTierMap,
    terminal_model: terminalModel,
    terminal_codex_model: terminalCodexModel,
    terminal_codex_effort: terminalCodexEffort,
    terminal_antigravity_model: terminalAntigravityModel,
    terminal_antigravity_effort: terminalAntigravityEffort,
    terminal_effort: terminalEffort,
    terminal_auto_compact: terminalAutoCompact,
    terminal_codex_auto_compact: terminalCodexAutoCompact,
    terminal_auto_accept: input.terminalAutoAccept,
    terminal_remote_control: input.terminalRemoteControl,
  }).eq("id", user.id);
  if (error) throw new Error(error.message);
  revalidatePath(`/profile/${user.id}`);
  return {
    agentAwareModelTierMap,
    terminalModel,
    terminalCodexModel,
    terminalCodexEffort,
    terminalAntigravityModel,
    terminalAntigravityEffort,
    terminalEffort,
    terminalAutoCompact,
    terminalCodexAutoCompact,
    terminalAutoAccept: input.terminalAutoAccept,
    terminalRemoteControl: input.terminalRemoteControl,
  };
}

// ── Terminal starting model (task c4ca2d95) ─────────────────────────────
// Per-user override of the in-app terminal's starting model (users.terminal_model).
// Self-only: both actions operate on the authenticated user's own row. Lives
// alongside the model-tier actions above per Nick's binding approval-gate
// note: the setting stays inside the (unrenamed) Model Tiers dialog as a
// "Terminal sessions" group, not a separate settings surface.

export async function getTerminalModel(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_model")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return data?.terminal_model ?? null;
}

/** The viewer's own Claude starting effort (users.terminal_effort), null = Default. */
export async function getTerminalEffort(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_effort")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return data?.terminal_effort ?? null;
}

/** The viewer's own memory limits (users.terminal_auto_compact / terminal_codex_auto_compact), null = Default. */
export async function getTerminalAutoCompact(): Promise<{ claude: number | null; codex: number | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_auto_compact, terminal_codex_auto_compact")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return {
    claude: data?.terminal_auto_compact ?? null,
    codex: data?.terminal_codex_auto_compact ?? null,
  };
}

/**
 * `model: null` clears the override back to "platform default" (AC-6).
 * `model: MACHINE_DEFAULT_TERMINAL_MODEL` is the explicit opt-out sentinel
 * (AC-5) and is stored verbatim — it deliberately bypasses
 * validateTerminalModelValue below since it's a fixed, code-controlled
 * constant, never user-typed text.
 */
export async function updateTerminalModel(model: string | null): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  let toStore: string | null = null;
  if (model !== null) {
    const trimmed = model.trim();
    if (trimmed !== MACHINE_DEFAULT_TERMINAL_MODEL) {
      const validation = validateTerminalModelValue(trimmed);
      if (!validation.ok) throw new Error(validation.reason);
    }
    toStore = trimmed;
  }

  const { error } = await supabase
    .from("users")
    .update({ terminal_model: toStore })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
  return toStore;
}

/** Save Codex's independent terminal pair without touching Claude's setting. */
export async function updateTerminalCodexModel(
  model: string | null,
  effort: string | null
): Promise<{ model: string | null; effort: string | null }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  let modelToStore: string | null = null;
  let effortToStore: string | null = null;
  if (model !== null) {
    const trimmed = model.trim();
    if (trimmed === MACHINE_DEFAULT_TERMINAL_MODEL) {
      if (effort !== null) throw new Error("Machine default cannot include a reasoning effort");
      modelToStore = trimmed;
    } else {
      if (effort === null || !validateCodexModelValue(trimmed).ok || !isEffortForAgent("codex", effort)) {
        throw new Error("Choose a valid Codex model and reasoning effort");
      }
      modelToStore = trimmed;
      effortToStore = effort;
    }
  } else if (effort !== null) {
    throw new Error("Choose a Codex model with its reasoning effort");
  }

  const { error } = await supabase
    .from("users")
    .update({ terminal_codex_model: modelToStore, terminal_codex_effort: effortToStore })
    .eq("id", user.id);
  if (error) throw new Error(error.message);
  revalidatePath(`/profile/${user.id}`);
  return { model: modelToStore, effort: effortToStore };
}

// ── Terminal auto-accept mode (task d3de150c "Terminal mode") ──────────────
// Per-user opt-in: fresh in-app terminal sessions launch with
// `claude --permission-mode auto` when true. Self-only, same "lives
// inside the Model Tiers dialog's Terminal sessions group" posture as the
// starting-model actions above. Deliberately NO platform-wide default and
// NO admin action mirroring updatePlatformTerminalModelDefault — a safety
// toggle stays per-user only.

export async function getTerminalAutoAccept(): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_auto_accept")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return data?.terminal_auto_accept ?? false;
}

export async function updateTerminalAutoAccept(autoAccept: boolean): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { error } = await supabase
    .from("users")
    .update({ terminal_auto_accept: autoAccept })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
  return autoAccept;
}

// ── Terminal Remote Control (task 5c8969cc) ────────────────────────────────
// Per-user opt-in: in-app terminal Claude Code sessions launch with
// `claude --remote-control`. Saved only through updateTerminalPreferences (the
// Model Tiers dialog's single Save); this getter feeds the launch label's
// cached hook (use-viewer-terminal-remote-control.ts).

export async function getTerminalRemoteControl(): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_remote_control")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return data?.terminal_remote_control ?? false;
}

// ── Terminal remembered agent (docs/codex-terminal-requirements.md FR-4a,
// implementation slice 2) ───────────────────────────────────────────────────
// Per-account remembered pick for the in-app terminal's agent picker
// (users.terminal_agent, migration 00170) — mirrors terminal_model's exact
// storage mechanism above: self-only, read/write the caller's own row,
// revalidate the same path. `normalizeAgent` (agent-launch.ts) is the single
// whitelist for "codex" vs. everything-else-means-"claude", so a malformed
// value can never even reach the CHECK-constrained column.

export async function getTerminalAgent(): Promise<LaunchAgent> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_agent")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return normalizeAgent(data?.terminal_agent);
}

export async function updateTerminalAgent(agent: LaunchAgent): Promise<LaunchAgent> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const toStore = normalizeAgent(agent);

  const { error } = await supabase
    .from("users")
    .update({ terminal_agent: toStore })
    .eq("id", user.id);

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
  return toStore;
}

// ── Terminal agent switch — one-time toast "seen" flag (card c4c27987,
// docs/launch-button-remembered-agent-option-a-spec.html §3) ───────────────
// Per-account, write-once (never cleared, including by Undo). See migration
// 00193 for why this is its own column rather than reusing
// notification_preferences/feed_preferences.

export async function getTerminalAgentToastSeen(): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("users")
    .select("terminal_agent_toast_seen_at")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw new Error(error.message);

  return data?.terminal_agent_toast_seen_at != null;
}

export async function markTerminalAgentToastSeen(): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  // `.is(..., null)` guard: never overwrite an existing timestamp — a second
  // concurrent call (e.g. two picker writes racing) must not disturb the
  // FIRST time it was shown.
  const { error } = await supabase
    .from("users")
    .update({ terminal_agent_toast_seen_at: new Date().toISOString() })
    .eq("id", user.id)
    .is("terminal_agent_toast_seen_at", null);

  if (error) throw new Error(error.message);
}
