import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";
import { validateAntigravityPair } from "@/lib/antigravity-models";
import type { TerminalAntigravityModelPair } from "@/lib/terminal/model-resolution";

export const TERMINAL_ANTIGRAVITY_MODEL_DEFAULT_KEY = "terminal_antigravity_model_default";

export function isValidPlatformTerminalAntigravityModelDefault(
  value: unknown
): value is TerminalAntigravityModelPair {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { model, effort } = value as Record<string, unknown>;
  return (
    typeof model === "string" &&
    (effort === null || typeof effort === "string") &&
    validateAntigravityPair(model, effort).ok
  );
}

/** Reads the site's starting model for fresh Antigravity terminals. */
export async function getPlatformTerminalAntigravityModelDefault(
  supabase: SupabaseClient<Database>
): Promise<TerminalAntigravityModelPair | null> {
  try {
    const { data, error } = await supabase
      .from("platform_settings")
      .select("value")
      .eq("key", TERMINAL_ANTIGRAVITY_MODEL_DEFAULT_KEY)
      .maybeSingle();

    if (error) {
      logger.warn("Failed to read platform Antigravity terminal default — using Standard fallback", {
        error: error.message,
      });
      return null;
    }
    if (!data) return null;
    if (!isValidPlatformTerminalAntigravityModelDefault(data.value)) {
      logger.warn("Invalid platform Antigravity terminal default — using Standard fallback", { value: data.value });
      return null;
    }
    return { model: data.value.model, effort: data.value.effort };
  } catch (err) {
    logger.warn("Unexpected error reading platform Antigravity terminal default — using Standard fallback", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
