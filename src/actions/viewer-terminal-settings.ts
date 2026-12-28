"use server";

import { createClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import type { ModelTierMap } from "@/lib/constants";
import { normalizeAgent, type LaunchAgent } from "@/lib/terminal/agent-launch";
import {
  getPlatformModelDefaults,
  getAgentAwarePlatformModelDefaults,
  normalizeUserModelTierMap,
  type PlatformModelDefaults,
  type AgentAwarePlatformModelDefaults,
  type AgentAwareUserModelTierMap,
} from "@/lib/platform-model-defaults";
import { getPlatformTerminalModelDefault } from "@/lib/terminal/platform-terminal-model";
import { getPlatformTerminalEffortDefault } from "@/lib/terminal/platform-terminal-effort";
import { getPlatformTerminalAutoCompactDefault } from "@/lib/terminal/platform-terminal-auto-compact";
import {
  getPlatformTerminalCodexModelDefault,
  type PlatformTerminalCodexModelDefault,
} from "@/lib/terminal/platform-terminal-codex-model";
import { getPlatformTerminalAntigravityModelDefault } from "@/lib/terminal/platform-terminal-antigravity-model";
import type { ViewerTerminalPairs } from "@/lib/terminal/pair-start";
import type { TerminalAntigravityModelPair } from "@/lib/terminal/model-resolution";

/**
 * One read-only server action that returns every per-viewer and platform
 * terminal setting the board's hooks need. Next.js runs a client's server
 * actions one at a time, so ~14 separate lookups used to queue up for ~12s
 * every time a board opened (card 1174). Each hook now reads its own slice
 * from this single shared fetch (see src/lib/viewer-terminal-settings-client.ts).
 *
 * Each field is settled on its own: `{ ok: false }` means that one read failed
 * and the hook should use its own fallback, without affecting the others.
 */
export type SettingResult<T> = { ok: true; value: T } | { ok: false };

export type ViewerTerminalSettings = {
  viewerTierMap: SettingResult<ModelTierMap | null>;
  viewerAgentAwareTierMap: SettingResult<AgentAwareUserModelTierMap>;
  viewerModel: SettingResult<string | null>;
  viewerEffort: SettingResult<string | null>;
  viewerAutoCompact: SettingResult<{ claude: number | null; codex: number | null }>;
  viewerAutoAccept: SettingResult<boolean>;
  viewerRemoteControl: SettingResult<boolean>;
  viewerAgent: SettingResult<LaunchAgent>;
  platformModelDefaults: SettingResult<PlatformModelDefaults>;
  platformAgentAwareDefaults: SettingResult<AgentAwarePlatformModelDefaults>;
  platformModel: SettingResult<string | null>;
  platformEffort: SettingResult<string | null>;
  platformAutoCompactClaude: SettingResult<number | null>;
  platformAutoCompactCodex: SettingResult<number | null>;
  platformCodexModel: SettingResult<PlatformTerminalCodexModelDefault | null>;
  viewerPairs: SettingResult<ViewerTerminalPairs>;
  platformAntigravityModel: SettingResult<TerminalAntigravityModelPair | null>;
};

function ok<T>(value: T): SettingResult<T> {
  return { ok: true, value };
}

async function settle<T>(name: string, run: () => Promise<T>): Promise<SettingResult<T>> {
  try {
    return ok(await run());
  } catch (error) {
    logger.warn("Viewer terminal settings: one read failed", {
      name,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false };
  }
}

export async function getViewerTerminalSettings(): Promise<ViewerTerminalSettings> {
  const supabase = await createClient();

  // Viewer rows: one sign-in check and one users read for all the settings.
  const viewerRow = (async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new Error("Not authenticated");

    const { data, error } = await supabase
      .from("users")
      .select(
        "model_tier_map, terminal_model, terminal_effort, terminal_auto_compact, terminal_codex_auto_compact, terminal_auto_accept, terminal_remote_control, terminal_agent, terminal_codex_model, terminal_codex_effort, terminal_antigravity_model, terminal_antigravity_effort"
      )
      .eq("id", user.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  })();
  // Avoid an unhandled-rejection warning; each field below handles it.
  viewerRow.catch(() => {});

  const [
    viewerAgentAwareTierMap,
    viewerModel,
    viewerEffort,
    viewerAutoCompact,
    viewerAutoAccept,
    viewerRemoteControl,
    viewerAgent,
    platformModelDefaults,
    platformAgentAwareDefaults,
    platformModel,
    platformEffort,
    platformAutoCompactClaude,
    platformAutoCompactCodex,
    platformCodexModel,
    viewerPairs,
    platformAntigravityModel,
  ] = await Promise.all([
    settle("viewerAgentAwareTierMap", async () =>
      normalizeUserModelTierMap((await viewerRow)?.model_tier_map ?? null)
    ),
    settle("viewerModel", async () => (await viewerRow)?.terminal_model ?? null),
    settle("viewerEffort", async () => (await viewerRow)?.terminal_effort ?? null),
    settle("viewerAutoCompact", async () => {
      const row = await viewerRow;
      return {
        claude: row?.terminal_auto_compact ?? null,
        codex: row?.terminal_codex_auto_compact ?? null,
      };
    }),
    settle("viewerAutoAccept", async () => (await viewerRow)?.terminal_auto_accept ?? false),
    settle("viewerRemoteControl", async () => (await viewerRow)?.terminal_remote_control ?? false),
    settle("viewerAgent", async () => normalizeAgent((await viewerRow)?.terminal_agent)),
    settle("platformModelDefaults", () => getPlatformModelDefaults(supabase)),
    settle("platformAgentAwareDefaults", () => getAgentAwarePlatformModelDefaults(supabase)),
    settle("platformModel", () => getPlatformTerminalModelDefault(supabase)),
    settle("platformEffort", () => getPlatformTerminalEffortDefault(supabase)),
    settle("platformAutoCompactClaude", () => getPlatformTerminalAutoCompactDefault(supabase, "claude")),
    settle("platformAutoCompactCodex", () => getPlatformTerminalAutoCompactDefault(supabase, "codex")),
    settle("platformCodexModel", () =>
      getPlatformTerminalCodexModelDefault(supabase) as Promise<PlatformTerminalCodexModelDefault | null>
    ),
    settle("viewerPairs", async () => {
      const row = await viewerRow;
      return {
        codex: { model: row?.terminal_codex_model ?? null, effort: row?.terminal_codex_effort ?? null },
        antigravity: {
          model: row?.terminal_antigravity_model ?? null,
          effort: row?.terminal_antigravity_effort ?? null,
        },
      };
    }),
    settle("platformAntigravityModel", () => getPlatformTerminalAntigravityModelDefault(supabase)),
  ]);

  // Same flattening as getModelTierMap() in profile.ts: Claude-only override per tier.
  const viewerTierMap: SettingResult<ModelTierMap | null> = viewerAgentAwareTierMap.ok
    ? ok(flattenClaudeTierMap(viewerAgentAwareTierMap.value))
    : { ok: false };

  return {
    viewerTierMap,
    viewerAgentAwareTierMap,
    viewerModel,
    viewerEffort,
    viewerAutoCompact,
    viewerAutoAccept,
    viewerRemoteControl,
    viewerAgent,
    platformModelDefaults,
    platformAgentAwareDefaults,
    platformModel,
    platformEffort,
    platformAutoCompactClaude,
    platformAutoCompactCodex,
    platformCodexModel,
    viewerPairs,
    platformAntigravityModel,
  };
}

function flattenClaudeTierMap(agentAware: AgentAwareUserModelTierMap): ModelTierMap | null {
  const flat: ModelTierMap = {};
  for (const tier of ["frontier", "standard", "cheap"] as const) {
    const claudeModel = agentAware[tier]?.claude?.model;
    if (claudeModel) flat[tier] = claudeModel;
  }
  return Object.keys(flat).length > 0 ? flat : null;
}
