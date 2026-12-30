import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Minimal Supabase client mock
// ---------------------------------------------------------------------------

const mockSupabase = {
  auth: {
    getUser: vi.fn(),
  },
  from: vi.fn(),
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockSupabase,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

// Import after mocks are set up
import {
  getModelTierMap,
  updateModelTierMap,
  getAgentAwareModelTierMap,
  updateAgentAwareModelTierMap,
  getTerminalModel,
  updateTerminalModel,
  updateTerminalCodexModel,
  updateTerminalPreferences,
  getTerminalEffort,
  getTerminalAutoCompact,
  getTerminalAutoAccept,
  getTerminalRemoteControl,
  updateTerminalAutoAccept,
} from "./profile";
import { MACHINE_DEFAULT_TERMINAL_MODEL } from "@/lib/terminal/model-resolution";

const FAKE_USER_ID = "00000000-0000-0000-0000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: FAKE_USER_ID } }, error: null });
});

describe("getModelTierMap", () => {
  it("returns the stored map for the authenticated user", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({ data: { model_tier_map: { frontier: "opus" } }, error: null }),
        }),
      }),
    }));

    const result = await getModelTierMap();
    expect(result).toEqual({ frontier: "opus" });
  });

  it("returns null when the column is null", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { model_tier_map: null }, error: null }),
        }),
      }),
    }));

    const result = await getModelTierMap();
    expect(result).toBeNull();
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(getModelTierMap()).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: { message: "connection lost" } }),
        }),
      }),
    }));
    await expect(getModelTierMap()).rejects.toThrow("connection lost");
  });
});

describe("updateModelTierMap", () => {
  it("accepts a valid partial map and stores it scoped to the current user", async () => {
    let updatedWith: unknown;
    let scopedTo: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => ({
        eq: (col: string, val: unknown) => {
          updatedWith = data;
          scopedTo = { [col]: val };
          return Promise.resolve({ error: null });
        },
      }),
    }));

    const result = await updateModelTierMap({ frontier: "opus", cheap: "haiku" });

    expect(result).toEqual({ frontier: "opus", cheap: "haiku" });
    expect(updatedWith).toEqual({ model_tier_map: { frontier: "opus", cheap: "haiku" } });
    expect(scopedTo).toEqual({ id: FAKE_USER_ID });
  });

  it("accepts every valid tier/model combination", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    }));

    await expect(
      updateModelTierMap({ frontier: "fable", standard: "sonnet", cheap: "haiku" })
    ).resolves.toEqual({ frontier: "fable", standard: "sonnet", cheap: "haiku" });
  });

  it("stores NULL for an empty map (all tiers reset to platform default)", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    const result = await updateModelTierMap({});

    expect(result).toBeNull();
    expect(updatedWith).toEqual({ model_tier_map: null });
  });

  it("rejects an unknown key", async () => {
    await expect(
      updateModelTierMap({ nonsense: "opus" } as never)
    ).rejects.toThrow("Invalid model tier map");
  });

  it("rejects an invalid model value", async () => {
    await expect(
      updateModelTierMap({ frontier: "gpt-4" } as never)
    ).rejects.toThrow("Invalid model tier map");
  });

  it("rejects a non-object payload", async () => {
    await expect(updateModelTierMap("opus" as never)).rejects.toThrow("Invalid model tier map");
    await expect(updateModelTierMap(null as never)).rejects.toThrow("Invalid model tier map");
    await expect(updateModelTierMap(["opus"] as never)).rejects.toThrow("Invalid model tier map");
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updateModelTierMap({ frontier: "opus" })).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: { message: "write failed" } }) }),
    }));
    await expect(updateModelTierMap({ frontier: "opus" })).rejects.toThrow("write failed");
  });
});

describe("getAgentAwareModelTierMap", () => {
  it("upgrades a legacy flat row to the agent-aware shape (Claude-only, no stored effort)", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { model_tier_map: { frontier: "opus" } }, error: null }),
        }),
      }),
    }));

    const result = await getAgentAwareModelTierMap();
    expect(result).toEqual({ frontier: { claude: { model: "opus" } } });
  });

  it("passes an already agent-aware row through unchanged", async () => {
    const stored = { frontier: { claude: { model: "opus", effort: "high" }, codex: { model: "gpt-5.1-codex", effort: "high" } } };
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({ maybeSingle: () => Promise.resolve({ data: { model_tier_map: stored }, error: null }) }),
      }),
    }));

    expect(await getAgentAwareModelTierMap()).toEqual(stored);
  });

  it("returns {} when the column is null", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { model_tier_map: null }, error: null }) }) }),
    }));

    expect(await getAgentAwareModelTierMap()).toEqual({});
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(getAgentAwareModelTierMap()).rejects.toThrow("Not authenticated");
  });
});

describe("updateAgentAwareModelTierMap", () => {
  it("accepts a valid Claude override (model + effort) and stores it scoped to the current user", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    const result = await updateAgentAwareModelTierMap({ frontier: { claude: { model: "opus", effort: "high" } } });

    expect(result).toEqual({ frontier: { claude: { model: "opus", effort: "high" } } });
    expect(updatedWith).toEqual({ model_tier_map: { frontier: { claude: { model: "opus", effort: "high" } } } });
  });

  it("accepts a valid Codex override on the same tier", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    }));

    await expect(
      updateAgentAwareModelTierMap({ standard: { codex: { model: "gpt-5.1-codex-mini", effort: "medium" } } })
    ).resolves.toEqual({ standard: { codex: { model: "gpt-5.1-codex-mini", effort: "medium" } } });
  });

  it("stores NULL for an empty map (all tiers reset to platform default)", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    const result = await updateAgentAwareModelTierMap({});

    expect(result).toBeNull();
    expect(updatedWith).toEqual({ model_tier_map: null });
  });

  it("rejects a model chosen with no effort (AC-3), naming the tier and agent", async () => {
    await expect(
      updateAgentAwareModelTierMap({ frontier: { codex: { model: "gpt-5.1-codex" } } })
    ).rejects.toThrow(/Choose a reasoning effort for gpt-5.1-codex — Frontier \(Codex\)/);
  });

  it("rejects an invalid Claude alias", async () => {
    await expect(
      updateAgentAwareModelTierMap({ frontier: { claude: { model: "gpt-4", effort: "high" } } })
    ).rejects.toThrow(/must be one of/);
  });

  it("rejects a Codex model id containing shell metacharacters (FR-1)", async () => {
    await expect(
      updateAgentAwareModelTierMap({ frontier: { codex: { model: "gpt; rm -rf", effort: "high" } } })
    ).rejects.toThrow();
  });

  it("accepts a valid Antigravity override on a level", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    }));

    await expect(
      updateAgentAwareModelTierMap({ cheap: { antigravity: { model: "gemini-helium", effort: "low" } } })
    ).resolves.toEqual({ cheap: { antigravity: { model: "gemini-helium", effort: "low" } } });
  });

  it.each([
    ["claude-opus-5-5", "high", /\(Antigravity\) must be one of: Gemini Neon/],
    ["gemini-4-carbon", "xhigh", /Gemini Carbon has no X-High/],
    ["gemini-4-neon", undefined, /Choose a reasoning effort for Gemini Neon — Cheap \(Antigravity\)/],
  ])("rejects an Antigravity level of %s at %s", async (model, effort, message) => {
    await expect(
      updateAgentAwareModelTierMap({ cheap: { antigravity: { model, effort: effort as never } } })
    ).rejects.toThrow(message);
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("rejects a non-object payload", async () => {
    await expect(updateAgentAwareModelTierMap("opus" as never)).rejects.toThrow("Invalid model tier map");
    await expect(updateAgentAwareModelTierMap(null as never)).rejects.toThrow("Invalid model tier map");
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updateAgentAwareModelTierMap({})).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: { message: "write failed" } }) }),
    }));
    await expect(updateAgentAwareModelTierMap({ frontier: { claude: { model: "opus", effort: "high" } } })).rejects.toThrow(
      "write failed"
    );
  });
});

describe("getTerminalModel", () => {
  it("returns the stored override for the authenticated user", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { terminal_model: "sonnet" }, error: null }),
        }),
      }),
    }));

    expect(await getTerminalModel()).toBe("sonnet");
  });

  it("returns null when the column is null (no override)", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { terminal_model: null }, error: null }),
        }),
      }),
    }));

    expect(await getTerminalModel()).toBeNull();
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(getTerminalModel()).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: { message: "connection lost" } }),
        }),
      }),
    }));
    await expect(getTerminalModel()).rejects.toThrow("connection lost");
  });
});

describe("updateTerminalModel", () => {
  it("accepts a valid known alias and stores it scoped to the current user", async () => {
    let updatedWith: unknown;
    let scopedTo: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => ({
        eq: (col: string, val: unknown) => {
          updatedWith = data;
          scopedTo = { [col]: val };
          return Promise.resolve({ error: null });
        },
      }),
    }));

    const result = await updateTerminalModel("sonnet");

    expect(result).toBe("sonnet");
    expect(updatedWith).toEqual({ terminal_model: "sonnet" });
    expect(scopedTo).toEqual({ id: FAKE_USER_ID });
  });

  it("accepts a novel/custom model id — no schema change needed (AC-12)", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    }));
    await expect(updateTerminalModel("claude-opus-5-20260101")).resolves.toBe("claude-opus-5-20260101");
  });

  it("accepts the machine-default sentinel verbatim, bypassing structural validation", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    const result = await updateTerminalModel(MACHINE_DEFAULT_TERMINAL_MODEL);

    expect(result).toBe(MACHINE_DEFAULT_TERMINAL_MODEL);
    expect(updatedWith).toEqual({ terminal_model: MACHINE_DEFAULT_TERMINAL_MODEL });
  });

  it("stores NULL to clear the override back to the platform default (AC-6)", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    const result = await updateTerminalModel(null);

    expect(result).toBeNull();
    expect(updatedWith).toEqual({ terminal_model: null });
  });

  it("rejects an empty/whitespace-only value (AC-12)", async () => {
    await expect(updateTerminalModel("   ")).rejects.toThrow(/model name/i);
  });

  it("rejects a value containing shell metacharacters (AC-12)", async () => {
    await expect(updateTerminalModel("opus; rm -rf")).rejects.toThrow();
    await expect(updateTerminalModel("opus 5!")).rejects.toThrow(/space/i);
  });

  it("rejects a value over the 100-char cap before ever touching the DB (QA Bug 1)", async () => {
    await expect(updateTerminalModel("a".repeat(101))).rejects.toThrow(/100 characters/i);
  });

  it("boundary: exactly 100 chars is accepted, 101 is rejected (QA Bug 1)", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    }));
    await expect(updateTerminalModel("a".repeat(100))).resolves.toBe("a".repeat(100));
    await expect(updateTerminalModel("a".repeat(101))).rejects.toThrow(/100 characters/i);
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updateTerminalModel("opus")).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: { message: "write failed" } }) }),
    }));
    await expect(updateTerminalModel("opus")).rejects.toThrow("write failed");
  });
});

describe("updateTerminalCodexModel", () => {
  it("stores an independent complete Codex pair without changing Claude's model", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    await expect(updateTerminalCodexModel("gpt-6-astra", "high")).resolves.toEqual({
      model: "gpt-6-astra", effort: "high",
    });
    expect(updatedWith).toEqual({ terminal_codex_model: "gpt-6-astra", terminal_codex_effort: "high" });
  });

  it("stores machine default with no effort and rejects incomplete or malformed pairs", async () => {
    mockSupabase.from.mockImplementation(() => ({ update: () => ({ eq: () => Promise.resolve({ error: null }) }) }));
    await expect(updateTerminalCodexModel(MACHINE_DEFAULT_TERMINAL_MODEL, null)).resolves.toEqual({
      model: MACHINE_DEFAULT_TERMINAL_MODEL, effort: null,
    });
    await expect(updateTerminalCodexModel("gpt-6-astra", null)).rejects.toThrow(/model and reasoning effort/i);
    await expect(updateTerminalCodexModel("gpt;rm", "high")).rejects.toThrow(/model and reasoning effort/i);
    await expect(updateTerminalCodexModel(null, "high")).rejects.toThrow(/model with its reasoning effort/i);
  });
});

describe("updateTerminalPreferences", () => {
  it("validates the complete dialog before one self-scoped update", async () => {
    let updatedWith: unknown;
    let scopedTo: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => ({
        eq: (column: string, value: unknown) => {
          updatedWith = data;
          scopedTo = { [column]: value };
          return Promise.resolve({ error: null });
        },
      }),
    }));

    await expect(updateTerminalPreferences({
      agentAwareModelTierMap: { standard: { claude: { model: "sonnet", effort: "medium" } } },
      terminalModel: "opus",
      terminalCodexModel: "gpt-6-astra",
      terminalCodexEffort: "high",
      terminalAntigravityModel: "gemini-4-neon",
      terminalAntigravityEffort: "xhigh",
      terminalEffort: "xhigh",
      terminalAutoCompact: 300_000,
      terminalCodexAutoCompact: 150_000,
      terminalAutoAccept: true,
      terminalRemoteControl: true,
    })).resolves.toMatchObject({ terminalCodexModel: "gpt-6-astra", terminalCodexEffort: "high", terminalRemoteControl: true });

    expect(updatedWith).toEqual({
      model_tier_map: { standard: { claude: { model: "sonnet", effort: "medium" } } },
      terminal_model: "opus",
      terminal_codex_model: "gpt-6-astra",
      terminal_codex_effort: "high",
      terminal_antigravity_model: "gemini-4-neon",
      terminal_antigravity_effort: "xhigh",
      terminal_effort: "xhigh",
      terminal_auto_compact: 300_000,
      terminal_codex_auto_compact: 150_000,
      terminal_auto_accept: true,
      terminal_remote_control: true,
    });
    expect(scopedTo).toEqual({ id: FAKE_USER_ID });
    expect(mockSupabase.from).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid Codex pair before issuing any write", async () => {
    await expect(updateTerminalPreferences({
      agentAwareModelTierMap: {},
      terminalModel: null,
      terminalCodexModel: "gpt-6-astra",
      terminalCodexEffort: null,
      terminalAntigravityModel: null,
      terminalAntigravityEffort: null,
      terminalEffort: null,
      terminalAutoCompact: null,
      terminalCodexAutoCompact: null,
      terminalAutoAccept: false,
      terminalRemoteControl: false,
    })).rejects.toThrow(/model and reasoning effort/i);
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it.each([
    ["machine default with an effort", "__machine_default__", "high"],
    ["an effort with no model", null, "high"],
    ["a model with no effort", "gemini-4-neon", null],
    ["an effort the model doesn't have", "gemini-4-carbon", "xhigh"],
    ["a name that reads as an option", "--dangerously-skip-permissions", "high"],
  ])("rejects an Antigravity starting model: %s", async (_name, model, effort) => {
    await expect(updateTerminalPreferences({
      agentAwareModelTierMap: {}, terminalModel: null, terminalCodexModel: null, terminalCodexEffort: null, terminalEffort: null, terminalAutoCompact: null, terminalCodexAutoCompact: null, terminalAutoAccept: false, terminalRemoteControl: false,
      terminalAntigravityModel: model, terminalAntigravityEffort: effort,
    })).rejects.toThrow();
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it.each([
    ["My machine's default", "__machine_default__", null],
    ["a model that sets its own effort", "gemini-pro-orchestrator", null],
  ])("saves an Antigravity starting model: %s", async (_name, model, effort) => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));
    await updateTerminalPreferences({
      agentAwareModelTierMap: {}, terminalModel: null, terminalCodexModel: null, terminalCodexEffort: null, terminalEffort: null, terminalAutoCompact: null, terminalCodexAutoCompact: null, terminalAutoAccept: false, terminalRemoteControl: false,
      terminalAntigravityModel: model, terminalAntigravityEffort: effort,
    });
    expect(updatedWith).toMatchObject({ terminal_antigravity_model: model, terminal_antigravity_effort: effort });
  });

  it("keeps an Antigravity level saved with the whole dialog", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));
    await updateTerminalPreferences({
      terminalModel: null, terminalCodexModel: null, terminalCodexEffort: null, terminalEffort: null, terminalAutoCompact: null, terminalCodexAutoCompact: null, terminalAutoAccept: false, terminalRemoteControl: false,
      terminalAntigravityModel: null, terminalAntigravityEffort: null,
      agentAwareModelTierMap: { frontier: { antigravity: { model: "gemini-4-neon", effort: "xhigh" } } },
    });
    expect(updatedWith).toMatchObject({
      model_tier_map: { frontier: { antigravity: { model: "gemini-4-neon", effort: "xhigh" } } },
    });
  });

  it("rejects unauthenticated callers without writing another user's row", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updateTerminalPreferences({
      agentAwareModelTierMap: {}, terminalModel: null, terminalCodexModel: null, terminalCodexEffort: null, terminalAntigravityModel: null, terminalAntigravityEffort: null, terminalEffort: null, terminalAutoCompact: null, terminalCodexAutoCompact: null, terminalAutoAccept: false, terminalRemoteControl: false,
    })).rejects.toThrow("Not authenticated");
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean terminalRemoteControl ('yes', undefined, 1) before any write (task 5c8969cc)", async () => {
    for (const terminalRemoteControl of ["yes", undefined, 1]) {
      await expect(updateTerminalPreferences({
        agentAwareModelTierMap: {}, terminalModel: null, terminalCodexModel: null, terminalCodexEffort: null, terminalAntigravityModel: null, terminalAntigravityEffort: null, terminalEffort: null, terminalAutoCompact: null, terminalCodexAutoCompact: null, terminalAutoAccept: false,
        terminalRemoteControl: terminalRemoteControl as unknown as boolean,
      })).rejects.toThrow("Invalid terminal preferences");
    }
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });
});

describe("updateTerminalPreferences — Claude effort (task 18a37612)", () => {
  const base = {
    agentAwareModelTierMap: {},
    terminalModel: null,
    terminalCodexModel: null,
    terminalCodexEffort: null,
    terminalAntigravityModel: null,
    terminalAntigravityEffort: null,
    terminalAutoCompact: null,
    terminalCodexAutoCompact: null,
    terminalAutoAccept: false,
    terminalRemoteControl: false,
  };

  it("rejects unknown and Codex-only efforts before any write", async () => {
    for (const terminalEffort of ["ultracode", "minimal", "foo", "", "High"]) {
      await expect(updateTerminalPreferences({ ...base, terminalEffort })).rejects.toThrow("Choose a valid Claude effort");
    }
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("stores each Claude level, and null for Default", async () => {
    for (const terminalEffort of ["low", "medium", "high", "xhigh", "max", null]) {
      let updatedWith: Record<string, unknown> | undefined;
      mockSupabase.from.mockImplementation(() => ({
        update: (data: Record<string, unknown>) => ({
          eq: () => {
            updatedWith = data;
            return Promise.resolve({ error: null });
          },
        }),
      }));
      const result = await updateTerminalPreferences({ ...base, terminalEffort });
      expect(updatedWith?.terminal_effort).toBe(terminalEffort);
      expect(result.terminalEffort).toBe(terminalEffort);
    }
  });
});

describe("updateTerminalPreferences — memory limits (task 5e654dd1)", () => {
  const base = {
    agentAwareModelTierMap: {},
    terminalModel: null,
    terminalCodexModel: null,
    terminalCodexEffort: null,
    terminalAntigravityModel: null,
    terminalAntigravityEffort: null,
    terminalEffort: null,
    terminalAutoAccept: false,
    terminalRemoteControl: false,
  };

  it("rejects values that are not that agent's steps, before any write", async () => {
    for (const v of [100_000, 250_000, 5, "300000", 1.5]) {
      await expect(
        updateTerminalPreferences({ ...base, terminalAutoCompact: v as number, terminalCodexAutoCompact: null })
      ).rejects.toThrow("Choose a valid Claude memory limit");
    }
    for (const v of [300_000, 250_000, 5, "150000", 1.5]) {
      await expect(
        updateTerminalPreferences({ ...base, terminalAutoCompact: null, terminalCodexAutoCompact: v as number })
      ).rejects.toThrow("Choose a valid Codex memory limit");
    }
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("stores both values in the same single row update, and null for Default", async () => {
    const updates: Record<string, unknown>[] = [];
    mockSupabase.from.mockImplementation(() => ({
      update: (data: Record<string, unknown>) => ({
        eq: () => {
          updates.push(data);
          return Promise.resolve({ error: null });
        },
      }),
    }));
    const a = await updateTerminalPreferences({ ...base, terminalAutoCompact: 1_000_000, terminalCodexAutoCompact: 100_000 });
    expect(a).toMatchObject({ terminalAutoCompact: 1_000_000, terminalCodexAutoCompact: 100_000 });
    const b = await updateTerminalPreferences({ ...base, terminalAutoCompact: null, terminalCodexAutoCompact: null });
    expect(b).toMatchObject({ terminalAutoCompact: null, terminalCodexAutoCompact: null });
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ terminal_auto_compact: 1_000_000, terminal_codex_auto_compact: 100_000 });
    expect(updates[1]).toMatchObject({ terminal_auto_compact: null, terminal_codex_auto_compact: null });
  });
});

describe("getTerminalAutoCompact (task 5e654dd1)", () => {
  it("returns both stored values, or nulls", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { terminal_auto_compact: 300_000, terminal_codex_auto_compact: null }, error: null }) }) }),
    }));
    expect(await getTerminalAutoCompact()).toEqual({ claude: 300_000, codex: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));
    expect(await getTerminalAutoCompact()).toEqual({ claude: null, codex: null });
  });
});

describe("getTerminalEffort (task 18a37612)", () => {
  it("returns the stored level, or null", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { terminal_effort: "max" }, error: null }) }) }),
    }));
    expect(await getTerminalEffort()).toBe("max");
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));
    expect(await getTerminalEffort()).toBeNull();
  });
});

describe("getTerminalRemoteControl (task 5c8969cc)", () => {
  function selectReturning(result: { data: unknown; error: unknown }) {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve(result) }) }),
    }));
  }

  it("returns true when the stored preference is on", async () => {
    selectReturning({ data: { terminal_remote_control: true }, error: null });
    expect(await getTerminalRemoteControl()).toBe(true);
  });

  it("returns false when off or unset", async () => {
    selectReturning({ data: { terminal_remote_control: false }, error: null });
    expect(await getTerminalRemoteControl()).toBe(false);
    selectReturning({ data: null, error: null });
    expect(await getTerminalRemoteControl()).toBe(false);
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(getTerminalRemoteControl()).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    selectReturning({ data: null, error: { message: "connection lost" } });
    await expect(getTerminalRemoteControl()).rejects.toThrow("connection lost");
  });
});

describe("getTerminalAutoAccept (task d3de150c)", () => {
  it("returns the stored preference for the authenticated user", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { terminal_auto_accept: true }, error: null }),
        }),
      }),
    }));

    expect(await getTerminalAutoAccept()).toBe(true);
  });

  it("returns false when unset (default off)", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { terminal_auto_accept: false }, error: null }),
        }),
      }),
    }));

    expect(await getTerminalAutoAccept()).toBe(false);
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(getTerminalAutoAccept()).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: { message: "connection lost" } }),
        }),
      }),
    }));
    await expect(getTerminalAutoAccept()).rejects.toThrow("connection lost");
  });
});

describe("updateTerminalAutoAccept (task d3de150c)", () => {
  it("stores true scoped to the current user", async () => {
    let updatedWith: unknown;
    let scopedTo: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => ({
        eq: (col: string, val: unknown) => {
          updatedWith = data;
          scopedTo = { [col]: val };
          return Promise.resolve({ error: null });
        },
      }),
    }));

    const result = await updateTerminalAutoAccept(true);

    expect(result).toBe(true);
    expect(updatedWith).toEqual({ terminal_auto_accept: true });
    expect(scopedTo).toEqual({ id: FAKE_USER_ID });
  });

  it("stores false", async () => {
    let updatedWith: unknown;
    mockSupabase.from.mockImplementation(() => ({
      update: (data: unknown) => {
        updatedWith = data;
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }));

    await expect(updateTerminalAutoAccept(false)).resolves.toBe(false);
    expect(updatedWith).toEqual({ terminal_auto_accept: false });
  });

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updateTerminalAutoAccept(true)).rejects.toThrow("Not authenticated");
  });

  it("propagates DB errors", async () => {
    mockSupabase.from.mockImplementation(() => ({
      update: () => ({ eq: () => Promise.resolve({ error: { message: "write failed" } }) }),
    }));
    await expect(updateTerminalAutoAccept(true)).rejects.toThrow("write failed");
  });
});
