import { describe, it, expect, vi } from "vitest";
import {
  getPlatformModelDefaults,
  isValidPlatformModelDefaults,
  SEED_PLATFORM_MODEL_DEFAULTS,
  PLATFORM_MODEL_DEFAULTS_KEY,
  isValidAgentAwarePlatformModelDefaults,
  normalizeToAgentAwarePlatformModelDefaults,
  getAgentAwarePlatformModelDefaults,
  SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  normalizeUserModelTierMap,
  isReasoningEffort,
  isEffortForAgent,
  CLAUDE_EFFORT_LEVELS,
  CODEX_EFFORT_LEVELS,
  resolveModelTier,
} from "./platform-model-defaults";
import { logger } from "./logger";
import { KNOWN_CODEX_MODELS } from "./codex-models";
import { RETIRED_CODEX_MODELS } from "./retired-codex-models";

/** Minimal Supabase-shaped mock: `.from(table).select().eq().maybeSingle()`. */
function makeSupabase(result: { data: unknown; error: { message: string } | null }) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
  };
  return { from: vi.fn(() => chain) } as unknown as Parameters<typeof getPlatformModelDefaults>[0];
}

describe("SEED_PLATFORM_MODEL_DEFAULTS", () => {
  it("commits the immediate required outcome: frontier -> opus, standard/cheap unchanged", () => {
    expect(SEED_PLATFORM_MODEL_DEFAULTS.defaults).toEqual({
      frontier: "opus",
      standard: "sonnet",
      cheap: "haiku",
    });
  });

  it("preserves the alias fallback chain verbatim (opus<->fable single-hop, sonnet->opus, haiku->sonnet)", () => {
    expect(SEED_PLATFORM_MODEL_DEFAULTS.fallback).toEqual({
      fable: "opus",
      opus: "fable",
      sonnet: "opus",
      haiku: "sonnet",
    });
  });
});

describe("isValidPlatformModelDefaults", () => {
  it("accepts the seed shape", () => {
    expect(isValidPlatformModelDefaults(SEED_PLATFORM_MODEL_DEFAULTS)).toBe(true);
  });

  it("accepts a novel free-text family with no schema change", () => {
    expect(
      isValidPlatformModelDefaults({
        defaults: { frontier: "opus-5.5", standard: "sonnet", cheap: "haiku" },
        fallback: { "opus-5.5": "opus" },
      })
    ).toBe(true);
  });

  it("rejects non-objects, arrays, and null", () => {
    expect(isValidPlatformModelDefaults(null)).toBe(false);
    expect(isValidPlatformModelDefaults(undefined)).toBe(false);
    expect(isValidPlatformModelDefaults("opus")).toBe(false);
    expect(isValidPlatformModelDefaults([])).toBe(false);
  });

  it("rejects a missing tier default", () => {
    expect(
      isValidPlatformModelDefaults({
        defaults: { frontier: "opus", standard: "sonnet" },
        fallback: {},
      })
    ).toBe(false);
  });

  it("rejects a non-string / empty-string default", () => {
    expect(
      isValidPlatformModelDefaults({
        defaults: { frontier: "", standard: "sonnet", cheap: "haiku" },
        fallback: {},
      })
    ).toBe(false);
    expect(
      isValidPlatformModelDefaults({
        defaults: { frontier: 5, standard: "sonnet", cheap: "haiku" },
        fallback: {},
      })
    ).toBe(false);
  });

  it("rejects a malformed fallback map", () => {
    expect(
      isValidPlatformModelDefaults({
        defaults: { frontier: "opus", standard: "sonnet", cheap: "haiku" },
        fallback: { opus: 5 },
      })
    ).toBe(false);
  });
});

describe("getPlatformModelDefaults", () => {
  it("returns the seed constants when the row is missing (first boot, not yet saved)", async () => {
    const supabase = makeSupabase({ data: null, error: null });
    const result = await getPlatformModelDefaults(supabase);
    expect(result).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
  });

  it("returns the seed constants and does not throw on a query error", async () => {
    const supabase = makeSupabase({ data: null, error: { message: "connection reset" } });
    const result = await getPlatformModelDefaults(supabase);
    expect(result).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
  });

  it("returns the seed constants when the stored value is structurally invalid, never crashes", async () => {
    const supabase = makeSupabase({ data: { value: { defaults: { frontier: "opus" } } }, error: null });
    const result = await getPlatformModelDefaults(supabase);
    expect(result).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
  });

  it("returns the live stored value when valid — including a novel model family", async () => {
    const live = {
      defaults: { frontier: "opus-5.5", standard: "sonnet", cheap: "haiku" },
      fallback: { "opus-5.5": "opus", opus: "fable", sonnet: "opus", haiku: "sonnet" },
    };
    const supabase = makeSupabase({ data: { value: live }, error: null });
    const result = await getPlatformModelDefaults(supabase);
    expect(result).toEqual(live);
  });

  // Card 00a803b6: the admin page saves one block per agent, and this reader
  // took that for a broken value: a false warning, and the seed instead of what
  // was saved. This is the production row's shape (no Antigravity block), with
  // Claude values that differ from the seed.
  const perAgentRow = {
    defaults: {
      frontier: { claude: { model: "fable", effort: "high" }, codex: { model: "gpt-6.2-astra", effort: "high" } },
      standard: { claude: { model: "opus", effort: "medium" }, codex: { model: "gpt-6.1-terra", effort: "medium" } },
      cheap: { claude: { model: "sonnet", effort: "medium" }, codex: { model: "gpt-6-luna", effort: "low" } },
    },
    fallback: { claude: { fable: "opus", opus: "sonnet" }, codex: { "gpt-6-luna": "gpt-6.2-sol" } },
  };

  it.each([
    ["without an Antigravity block", perAgentRow],
    ["with every agent", SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS],
  ])("returns the saved Claude values from a per-agent row %s, and doesn't warn", async (_what, value) => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const result = await getPlatformModelDefaults(makeSupabase({ data: { value }, error: null }));
    expect(result).toEqual({
      defaults: {
        frontier: value.defaults.frontier.claude.model,
        standard: value.defaults.standard.claude.model,
        cheap: value.defaults.cheap.claude.model,
      },
      fallback: value.fallback.claude,
    });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    ["a tier missing its Claude model", { ...perAgentRow, defaults: { ...perAgentRow.defaults, cheap: { codex: perAgentRow.defaults.cheap.codex } } }],
    ["a blank Claude model", { ...perAgentRow, defaults: { ...perAgentRow.defaults, cheap: { claude: { model: " ", effort: "low" } } } }],
    ["no Claude backups", { ...perAgentRow, fallback: { codex: {} } }],
    ["a flat row missing tiers", { defaults: { frontier: "opus" } }],
    ["not an object", "opus"],
  ])("still warns and uses the seed for a broken row: %s", async (_what, value) => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const result = await getPlatformModelDefaults(makeSupabase({ data: { value }, error: null }));
    expect(result).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Invalid platform_settings.model_tier_defaults"), { value });
    warn.mockRestore();
  });

  it("queries by the documented settings key", async () => {
    const supabase = makeSupabase({ data: null, error: null });
    await getPlatformModelDefaults(supabase);
    const chain = (supabase.from as ReturnType<typeof vi.fn>).mock.results[0].value;
    expect(supabase.from).toHaveBeenCalledWith("platform_settings");
    expect(chain.eq).toHaveBeenCalledWith("key", PLATFORM_MODEL_DEFAULTS_KEY);
  });

  it("never throws even if the client itself throws synchronously (defensive read)", async () => {
    const throwingSupabase = {
      from: () => {
        throw new Error("client not configured");
      },
    } as unknown as Parameters<typeof getPlatformModelDefaults>[0];

    await expect(getPlatformModelDefaults(throwingSupabase)).resolves.toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
  });

  // Both MCP modes (stdio service-role, remote per-user RLS) call this exact
  // same helper with their own SupabaseClient instance — parity is structural
  // (one function, no mode-specific branching), demonstrated here by getting
  // an identical result from two differently-shaped client stand-ins.
  it("resolves identically regardless of which client instance is passed (stdio vs remote MCP mode parity)", async () => {
    const live = { defaults: { frontier: "opus", standard: "sonnet", cheap: "haiku" }, fallback: {} };
    const serviceRoleClient = makeSupabase({ data: { value: live }, error: null });
    const perUserRlsClient = makeSupabase({ data: { value: live }, error: null });

    const [fromServiceRole, fromPerUser] = await Promise.all([
      getPlatformModelDefaults(serviceRoleClient),
      getPlatformModelDefaults(perUserRlsClient),
    ]);

    expect(fromServiceRole).toEqual(fromPerUser);
  });
});

// ============================================================
// Agent-aware model tiers (Codex model-tier task, FR-1/FR-2/FR-6)
// ============================================================

describe("isReasoningEffort", () => {
  it("accepts every seed ladder level", () => {
    expect(isReasoningEffort("low")).toBe(true);
    expect(isReasoningEffort("medium")).toBe(true);
    expect(isReasoningEffort("high")).toBe(true);
  });

  it("rejects anything outside the ladder, including non-strings", () => {
    expect(isReasoningEffort("extreme")).toBe(false);
    expect(isReasoningEffort("")).toBe(false);
    expect(isReasoningEffort(undefined)).toBe(false);
    expect(isReasoningEffort(5)).toBe(false);
  });
});

describe("per-agent effort ladders (Nick, 8 Oct 2026: all levels, not 3)", () => {
  it("Claude offers low through max — Claude Code's own slider", () => {
    expect(CLAUDE_EFFORT_LEVELS).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("Codex offers minimal through xhigh — no max", () => {
    expect(CODEX_EFFORT_LEVELS).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  });

  it("isReasoningEffort accepts every level either agent accepts", () => {
    for (const level of [...CLAUDE_EFFORT_LEVELS, ...CODEX_EFFORT_LEVELS]) {
      expect(isReasoningEffort(level)).toBe(true);
    }
  });

  it("isEffortForAgent never gives Claude \"minimal\" nor Codex \"max\"", () => {
    expect(isEffortForAgent("claude", "max")).toBe(true);
    expect(isEffortForAgent("claude", "xhigh")).toBe(true);
    expect(isEffortForAgent("claude", "minimal")).toBe(false);
    expect(isEffortForAgent("codex", "minimal")).toBe(true);
    expect(isEffortForAgent("codex", "xhigh")).toBe(true);
    expect(isEffortForAgent("codex", "max")).toBe(false);
    expect(isEffortForAgent("codex", undefined)).toBe(false);
  });

  it("platform defaults validation rejects a level the agent doesn't accept", () => {
    const withLevels = (claude: string, codex: string) => ({
      ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
      defaults: {
        ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults,
        frontier: {
          ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier,
          claude: { ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.claude, effort: claude },
          codex: { ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.codex, effort: codex },
        },
      },
    });
    expect(isValidAgentAwarePlatformModelDefaults(withLevels("max", "xhigh"))).toBe(true);
    expect(isValidAgentAwarePlatformModelDefaults(withLevels("minimal", "high"))).toBe(false);
    expect(isValidAgentAwarePlatformModelDefaults(withLevels("high", "max"))).toBe(false);
  });

  it("a user's override keeps a valid new level and drops one the agent doesn't accept", () => {
    const map = normalizeUserModelTierMap({
      frontier: { claude: { model: "opus", effort: "max" }, codex: { model: "gpt-6-astra", effort: "max" } },
      cheap: { claude: { model: "haiku", effort: "minimal" }, codex: { model: "gpt-5.6-luna", effort: "minimal" } },
    });
    expect(map.frontier?.claude).toEqual({ model: "opus", effort: "max" });
    expect(map.frontier?.codex).toEqual({ model: "gpt-6-astra" });
    expect(map.cheap?.claude).toEqual({ model: "haiku" });
    expect(map.cheap?.codex).toEqual({ model: "gpt-5.6-luna", effort: "minimal" });
  });
});

describe("SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS", () => {
  it("carries a Claude entry and a Codex entry, each with model+effort, for every tier", () => {
    for (const tier of ["frontier", "standard", "cheap"] as const) {
      const entry = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults[tier];
      expect(typeof entry.claude.model).toBe("string");
      expect(isReasoningEffort(entry.claude.effort)).toBe(true);
      expect(typeof entry.codex.model).toBe("string");
      expect(isReasoningEffort(entry.codex.effort)).toBe(true);
    }
  });

  it("its Claude block matches the flat SEED_PLATFORM_MODEL_DEFAULTS models exactly", () => {
    expect(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.claude.model).toBe(SEED_PLATFORM_MODEL_DEFAULTS.defaults.frontier);
    expect(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard.claude.model).toBe(SEED_PLATFORM_MODEL_DEFAULTS.defaults.standard);
    expect(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap.claude.model).toBe(SEED_PLATFORM_MODEL_DEFAULTS.defaults.cheap);
  });

  it("its Claude fallback chain is the same object shape as the flat seed's", () => {
    expect(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback.claude).toEqual(SEED_PLATFORM_MODEL_DEFAULTS.fallback);
  });
});

describe("isValidAgentAwarePlatformModelDefaults", () => {
  it("accepts the agent-aware seed shape", () => {
    expect(isValidAgentAwarePlatformModelDefaults(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS)).toBe(true);
  });

  it("rejects the OLD flat shape (it's a different shape, not upgraded here)", () => {
    expect(isValidAgentAwarePlatformModelDefaults(SEED_PLATFORM_MODEL_DEFAULTS)).toBe(false);
  });

  it("rejects a tier entry missing the codex block", () => {
    const bad = {
      defaults: {
        frontier: { claude: { model: "opus", effort: "high" } },
        standard: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard,
        cheap: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap,
      },
      fallback: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback,
    };
    expect(isValidAgentAwarePlatformModelDefaults(bad)).toBe(false);
  });

  it("rejects a tier entry with a model but no effort (FR-6)", () => {
    const bad = {
      defaults: {
        frontier: { claude: { model: "opus" }, codex: { model: "gpt-5.1-codex", effort: "high" } },
        standard: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard,
        cheap: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap,
      },
      fallback: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback,
    };
    expect(isValidAgentAwarePlatformModelDefaults(bad)).toBe(false);
  });

  it("rejects an invalid effort value", () => {
    const bad = {
      defaults: {
        frontier: { claude: { model: "opus", effort: "extreme" }, codex: { model: "gpt-5.1-codex", effort: "high" } },
        standard: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard,
        cheap: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.cheap,
      },
      fallback: SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback,
    };
    expect(isValidAgentAwarePlatformModelDefaults(bad)).toBe(false);
  });

  it("rejects non-objects, arrays, and null", () => {
    expect(isValidAgentAwarePlatformModelDefaults(null)).toBe(false);
    expect(isValidAgentAwarePlatformModelDefaults(undefined)).toBe(false);
    expect(isValidAgentAwarePlatformModelDefaults([])).toBe(false);
  });
});

describe("normalizeToAgentAwarePlatformModelDefaults", () => {
  it("passes an already agent-aware row through unchanged", () => {
    expect(normalizeToAgentAwarePlatformModelDefaults(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS)).toEqual(
      SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS
    );
  });

  it("BACKWARD-COMPATIBLE: an old flat row reads as the Claude block, with the seed effort and seed Codex block", () => {
    const legacy = {
      defaults: { frontier: "fable", standard: "sonnet", cheap: "haiku" },
      fallback: { fable: "opus", opus: "fable", sonnet: "opus", haiku: "sonnet" },
    };
    const upgraded = normalizeToAgentAwarePlatformModelDefaults(legacy);
    expect(upgraded.defaults.frontier.claude).toEqual({ model: "fable", effort: "medium" });
    expect(upgraded.defaults.standard.claude).toEqual({ model: "sonnet", effort: "medium" });
    expect(upgraded.defaults.cheap.claude).toEqual({ model: "haiku", effort: "low" });
    expect(upgraded.defaults.frontier.codex).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.codex);
    expect(upgraded.fallback.claude).toEqual(legacy.fallback);
    expect(upgraded.fallback.codex).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback.codex);
  });

  it("degrades malformed input to the full agent-aware seed, never throws", () => {
    expect(normalizeToAgentAwarePlatformModelDefaults({ garbage: true })).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
    expect(normalizeToAgentAwarePlatformModelDefaults(null)).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
    expect(normalizeToAgentAwarePlatformModelDefaults(undefined)).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  });
});

describe("getAgentAwarePlatformModelDefaults", () => {
  it("returns the agent-aware seed when the row is missing", async () => {
    const supabase = makeSupabase({ data: null, error: null });
    const result = await getAgentAwarePlatformModelDefaults(supabase);
    expect(result).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  });

  it("upgrades a legacy flat live row to the agent-aware shape", async () => {
    const legacy = { defaults: { frontier: "opus-5.5", standard: "sonnet", cheap: "haiku" }, fallback: { "opus-5.5": "opus" } };
    const supabase = makeSupabase({ data: { value: legacy }, error: null });
    const result = await getAgentAwarePlatformModelDefaults(supabase);
    expect(result.defaults.frontier.claude.model).toBe("opus-5.5");
    expect(result.defaults.frontier.codex).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.codex);
  });

  it("returns an already agent-aware live row unchanged", async () => {
    const live = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
    const supabase = makeSupabase({ data: { value: live }, error: null });
    const result = await getAgentAwarePlatformModelDefaults(supabase);
    expect(result).toEqual(live);
  });

  it("never throws on a query error", async () => {
    const supabase = makeSupabase({ data: null, error: { message: "connection reset" } });
    await expect(getAgentAwarePlatformModelDefaults(supabase)).resolves.toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  });
});

describe("normalizeUserModelTierMap", () => {
  it("returns {} for null/undefined/non-object input", () => {
    expect(normalizeUserModelTierMap(null)).toEqual({});
    expect(normalizeUserModelTierMap(undefined)).toEqual({});
    expect(normalizeUserModelTierMap("opus")).toEqual({});
  });

  it("reads a legacy flat map's tier string as a Claude-only model override", () => {
    expect(normalizeUserModelTierMap({ frontier: "opus", cheap: "haiku" })).toEqual({
      frontier: { claude: { model: "opus" } },
      cheap: { claude: { model: "haiku" } },
    });
  });

  it("reads the agent-aware shape per tier/agent, dropping unknown/invalid effort values", () => {
    expect(
      normalizeUserModelTierMap({
        frontier: { claude: { model: "opus", effort: "high" }, codex: { model: "gpt-5.1-codex" } },
        standard: { claude: { effort: "not-a-level" } },
      })
    ).toEqual({
      frontier: { claude: { model: "opus", effort: "high" }, codex: { model: "gpt-5.1-codex" } },
      // standard.claude had only an invalid effort and no model -> drops entirely (no override signal)
    });
  });

  it("ignores an empty-string tier value", () => {
    expect(normalizeUserModelTierMap({ frontier: "" })).toEqual({});
  });
});

describe("Antigravity tiers", () => {
  const seed = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
  // A row saved before Antigravity had tiers: only Claude and Codex.
  const oldRow = {
    defaults: {
      frontier: { claude: { model: "fable", effort: "max" }, codex: { model: "gpt-6-luna", effort: "xhigh" } },
      standard: { claude: { model: "opus", effort: "high" }, codex: { model: "gpt-6.2-sol", effort: "low" } },
      cheap: { claude: { model: "sonnet", effort: "high" }, codex: { model: "gpt-6.1-terra", effort: "minimal" } },
    },
    fallback: { claude: { fable: "sonnet" }, codex: { "gpt-6-luna": "gpt-6.2-astra" } },
  };

  it("resolves each level to a real Gemini model, effort and backup", () => {
    expect(resolveModelTier("frontier", "antigravity")).toEqual({
      resolved: "gemini-4-neon",
      effort: "high",
      fallback: "gemini-4-carbon",
    });
    expect(resolveModelTier("standard", "antigravity")).toEqual({
      resolved: "gemini-helium",
      effort: "medium",
      fallback: "gemini-4-neon",
    });
    expect(resolveModelTier("cheap", "antigravity")).toEqual({
      resolved: "gemini-4-hydrogen",
      effort: "low",
      fallback: "gemini-helium",
    });
    expect(seed.fallback.antigravity["gemini-4-carbon"]).toBe("gemini-4-neon");
  });

  it("runs a step's own effort, lowered to what the model offers", () => {
    expect(resolveModelTier("frontier", "antigravity", undefined, seed, "max")?.effort).toBe("xhigh");
    const carbon = { frontier: { antigravity: { model: "gemini-4-carbon" } } };
    expect(resolveModelTier("frontier", "antigravity", carbon, seed, "max")?.effort).toBe("high");
    expect(resolveModelTier("frontier", "antigravity", carbon, seed, "xhigh")?.effort).toBe("high");
    expect(resolveModelTier("frontier", "antigravity", carbon, seed, "low")?.effort).toBe("low");
  });

  it("honours a user's own model and effort, and ignores a model helpers can't use", () => {
    const map = { cheap: { antigravity: { model: "gemini-4-neon", effort: "xhigh" } } };
    expect(resolveModelTier("cheap", "antigravity", map)).toEqual({
      resolved: "gemini-4-neon",
      effort: "xhigh",
      fallback: "gemini-4-carbon",
    });
    const claudeModel = { cheap: { antigravity: { model: "claude-opus-5-5" } } };
    expect(resolveModelTier("cheap", "antigravity", claudeModel)?.resolved).toBe("gemini-4-hydrogen");
  });

  it("fills a row saved without Antigravity from the seed and leaves Claude and Codex as saved", () => {
    const upgraded = normalizeToAgentAwarePlatformModelDefaults(oldRow);
    for (const tier of ["frontier", "standard", "cheap"] as const) {
      expect(upgraded.defaults[tier].claude).toEqual(oldRow.defaults[tier].claude);
      expect(upgraded.defaults[tier].codex).toEqual(oldRow.defaults[tier].codex);
      expect(upgraded.defaults[tier].antigravity).toEqual(seed.defaults[tier].antigravity);
    }
    expect(upgraded.fallback.claude).toEqual(oldRow.fallback.claude);
    expect(upgraded.fallback.codex).toEqual(oldRow.fallback.codex);
    expect(upgraded.fallback.antigravity).toEqual(seed.fallback.antigravity);
  });

  it("keeps a saved Antigravity block, and replaces only an entry that can't run", () => {
    const row = {
      defaults: {
        frontier: { ...oldRow.defaults.frontier, antigravity: { model: "claude-opus-5-5", effort: "high" } },
        standard: { ...oldRow.defaults.standard, antigravity: { model: "gemini-4-neon", effort: "low" } },
        cheap: { ...oldRow.defaults.cheap, antigravity: { model: "gemini-4-hydrogen", effort: "medium" } },
      },
      fallback: { ...oldRow.fallback, antigravity: { "gemini-4-neon": "gemini-helium" } },
    };
    const read = normalizeToAgentAwarePlatformModelDefaults(row);
    expect(read.defaults.frontier.antigravity).toEqual(seed.defaults.frontier.antigravity);
    expect(read.defaults.standard.antigravity).toEqual({ model: "gemini-4-neon", effort: "low" });
    expect(read.defaults.cheap.antigravity).toEqual({ model: "gemini-4-hydrogen", effort: "medium" });
    expect(read.fallback.antigravity).toEqual({ "gemini-4-neon": "gemini-helium" });
    expect(read.defaults.frontier.claude).toEqual(oldRow.defaults.frontier.claude);
  });

  it("keeps a user's Antigravity choice when reading their saved levels", () => {
    expect(normalizeUserModelTierMap({ standard: { antigravity: { model: "gemini-4-neon", effort: "low" } } })).toEqual({
      standard: { antigravity: { model: "gemini-4-neon", effort: "low" } },
    });
  });

  it("accepts Antigravity's four efforts only", () => {
    expect(isEffortForAgent("antigravity", "xhigh")).toBe(true);
    expect(isEffortForAgent("antigravity", "max")).toBe(false);
    expect(isEffortForAgent("antigravity", "minimal")).toBe(false);
  });
});

describe("retiring Codex models (23 Dec 2026)", () => {
  const retired = Object.keys(RETIRED_CODEX_MODELS);

  it("no built-in default, backup or picker entry is a retiring model", () => {
    const seed = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
    const names = [
      ...KNOWN_CODEX_MODELS.map((m) => m.value),
      ...(["frontier", "standard", "cheap"] as const).map((t) => seed.defaults[t].codex.model),
      ...Object.entries(seed.fallback.codex).flat(),
    ];
    for (const name of names) expect(retired).not.toContain(name);
  });

  it("swaps a retiring user override for its replacement and keeps the effort", () => {
    const map = { standard: { codex: { model: "gpt-5.6-terra", effort: "high" } } };
    expect(resolveModelTier("standard", "codex", map)).toEqual({
      resolved: "gpt-6.1-terra", effort: "high", fallback: "gpt-6.2-sol",
    });
  });

  it("swaps a retiring site default and a retiring backup", () => {
    const platform = {
      ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
      defaults: {
        ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults,
        frontier: {
          ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier,
          codex: { model: "gpt-5.6-sol", effort: "high" as const },
        },
      },
      fallback: { ...SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.fallback, codex: { "gpt-6.2-sol": "gpt-5.6-sol" } },
    };
    expect(resolveModelTier("frontier", "codex", undefined, platform)).toMatchObject({ resolved: "gpt-6.2-sol" });
    const backupOnly = { ...platform, fallback: { ...platform.fallback, codex: { "gpt-5.6-sol": "gpt-5.6-terra" } } };
    // Resolved model is swapped before the backup lookup, so the seed chain answers.
    expect(resolveModelTier("frontier", "codex", undefined, backupOnly)?.fallback).toBe("gpt-6.2-astra");
    const swappedBackup = { ...platform, fallback: { ...platform.fallback, codex: { "gpt-6.2-sol": "gpt-5.6-terra" } } };
    expect(resolveModelTier("frontier", "codex", undefined, swappedBackup)?.fallback).toBe("gpt-6.1-terra");
  });

  it("never touches Claude values", () => {
    expect(resolveModelTier("frontier", "claude")?.resolved).not.toMatch(/gpt/);
  });
});
