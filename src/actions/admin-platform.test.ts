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

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Import after mocks are set up
import {
  getPlatformModelDefaultsAction,
  getPlatformModelDefaultsForAdmin,
  updatePlatformModelDefaults,
  getPlatformTerminalModelDefaultAction,
  getPlatformTerminalModelDefaultForAdmin,
  updatePlatformTerminalModelDefault,
  getPlatformTerminalEffortDefaultAction,
  getPlatformTerminalEffortDefaultForAdmin,
  updatePlatformTerminalEffortDefault,
  getPlatformTerminalAutoCompactDefaultAction,
  getPlatformTerminalAutoCompactDefaultForAdmin,
  updatePlatformTerminalAutoCompactDefault,
  getPlatformTerminalCodexModelDefaultAction,
  updatePlatformTerminalCodexModelDefault,
  getPlatformTerminalAntigravityModelDefaultAction,
  updatePlatformTerminalAntigravityModelDefault,
  getAgentAwarePlatformModelDefaultsAction,
  getAgentAwarePlatformModelDefaultsForAdmin,
  updateAgentAwarePlatformModelDefaults,
} from "./admin-platform";
import { SEED_PLATFORM_MODEL_DEFAULTS, SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS } from "@/lib/platform-model-defaults";

const SUPER_ADMIN_ID = "00000000-0000-0000-0000-0000000000aa";
const REGULAR_USER_ID = "00000000-0000-0000-0000-0000000000bb";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getPlatformModelDefaultsAction", () => {
  it("returns the seed constants when no row is saved yet", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));

    const result = await getPlatformModelDefaultsAction();
    expect(result).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
  });

  it("returns the live saved value — any authenticated user can read (no admin check)", async () => {
    const live = { defaults: { frontier: "fable", standard: "sonnet", cheap: "haiku" }, fallback: {} };
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { value: live }, error: null }) }) }),
    }));

    const result = await getPlatformModelDefaultsAction();
    expect(result).toEqual(live);
    // Not gated behind auth.getUser at all — the read path never checks it.
    expect(mockSupabase.auth.getUser).not.toHaveBeenCalled();
  });
});

describe("getPlatformModelDefaultsForAdmin", () => {
  it("reports isSeed=true and null audit fields when nothing has been saved", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));

    const result = await getPlatformModelDefaultsForAdmin();
    expect(result.isSeed).toBe(true);
    expect(result.value).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
    expect(result.updatedBy).toBeNull();
    expect(result.updatedAt).toBeNull();
  });

  it("surfaces the audit line (updated_by/updated_at) for a saved row", async () => {
    const live = { defaults: { frontier: "fable", standard: "sonnet", cheap: "haiku" }, fallback: {} };
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: {
                value: live,
                updated_at: "2026-07-20T00:00:00Z",
                updated_by: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" },
              },
              error: null,
            }),
        }),
      }),
    }));

    const result = await getPlatformModelDefaultsForAdmin();
    expect(result.isSeed).toBe(false);
    expect(result.value).toEqual(live);
    expect(result.updatedBy).toEqual({ id: SUPER_ADMIN_ID, full_name: "Nick Ball" });
    expect(result.updatedAt).toBe("2026-07-20T00:00:00Z");
  });

  // Card 00a803b6: what the Platform tab has saved since it became per-agent.
  it("reads the Claude values from a row saved per agent", async () => {
    const entry = (claude: string) => ({ claude: { model: claude, effort: "medium" }, codex: { model: "gpt-6-luna", effort: "low" } });
    const value = {
      defaults: { frontier: entry("fable"), standard: entry("opus"), cheap: entry("sonnet") },
      fallback: { claude: { fable: "opus" }, codex: {} },
    };
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({ data: { value, updated_at: "2026-12-22T13:59:31Z", updated_by: null }, error: null }),
        }),
      }),
    }));

    const result = await getPlatformModelDefaultsForAdmin();
    expect(result.isSeed).toBe(false);
    expect(result.value).toEqual({
      defaults: { frontier: "fable", standard: "opus", cheap: "sonnet" },
      fallback: { fable: "opus" },
    });
  });

  it("falls back to the seed value when the saved row is structurally invalid", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: { value: { defaults: { frontier: "opus" } }, updated_at: "2026-07-20T00:00:00Z", updated_by: null },
              error: null,
            }),
        }),
      }),
    }));

    const result = await getPlatformModelDefaultsForAdmin();
    expect(result.value).toEqual(SEED_PLATFORM_MODEL_DEFAULTS);
  });
});

describe("updatePlatformModelDefaults — super-admin gate", () => {
  const validInput = {
    defaults: { frontier: "opus", standard: "sonnet", cheap: "haiku" },
    fallback: { fable: "opus", opus: "fable", sonnet: "opus", haiku: "sonnet" },
  };

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updatePlatformModelDefaults(validInput)).rejects.toThrow("Not authenticated");
  });

  it("throws for an authenticated non-super-admin (denied)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: REGULAR_USER_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: false }, error: null }) }) }),
    }));

    await expect(updatePlatformModelDefaults(validInput)).rejects.toThrow("Super admin access required");
  });

  it("saves and returns the parsed value for a super-admin (allowed)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let upsertedWith: unknown;

    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return {
        upsert: (row: unknown) => {
          upsertedWith = row;
          return Promise.resolve({ error: null });
        },
      };
    });

    const result = await updatePlatformModelDefaults(validInput);
    expect(result).toEqual(validInput);
    expect(upsertedWith).toMatchObject({
      key: "model_tier_defaults",
      value: validInput,
      updated_by: SUPER_ADMIN_ID,
    });
    expect((upsertedWith as { updated_at: string }).updated_at).toBeTruthy();
  });

  it("rejects a novel-family value that's too long, before ever touching the DB", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });

    await expect(
      updatePlatformModelDefaults({
        defaults: { frontier: "a".repeat(41), standard: "sonnet", cheap: "haiku" },
        fallback: {},
      })
    ).rejects.toThrow();
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("accepts a novel free-text model family (no schema change required)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let upsertedWith: unknown;

    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return {
        upsert: (row: unknown) => {
          upsertedWith = row;
          return Promise.resolve({ error: null });
        },
      };
    });

    const novel = {
      defaults: { frontier: "opus-5.5", standard: "sonnet", cheap: "haiku" },
      fallback: { "opus-5.5": "opus" },
    };
    const result = await updatePlatformModelDefaults(novel);
    expect(result).toEqual(novel);
    expect((upsertedWith as { value: unknown }).value).toEqual(novel);
  });

  it("throws a safe message (never the raw DB error) when the upsert fails", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });

    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return { upsert: () => Promise.resolve({ error: { message: "constraint violation on internal_column_xyz" } }) };
    });

    await expect(updatePlatformModelDefaults(validInput)).rejects.toThrow(
      "Failed to save platform model defaults — try again"
    );
  });
});

describe("getPlatformTerminalModelDefaultAction (binding: no seed)", () => {
  it("returns null when no row is saved yet — never a hardcoded seed", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));

    expect(await getPlatformTerminalModelDefaultAction()).toBeNull();
  });

  it("returns the live saved value — any authenticated user can read (no admin check)", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { value: { model: "opus" } }, error: null }) }) }),
    }));

    expect(await getPlatformTerminalModelDefaultAction()).toBe("opus");
    expect(mockSupabase.auth.getUser).not.toHaveBeenCalled();
  });
});

describe("getPlatformTerminalModelDefaultForAdmin", () => {
  it("reports null value and null audit fields when nothing has been saved", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));

    const result = await getPlatformTerminalModelDefaultForAdmin();
    expect(result).toEqual({ value: null, updatedBy: null, updatedAt: null });
  });

  it("surfaces the audit line for a saved row", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: {
                value: { model: "opus" },
                updated_at: "2026-07-20T00:00:00Z",
                updated_by: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" },
              },
              error: null,
            }),
        }),
      }),
    }));

    const result = await getPlatformTerminalModelDefaultForAdmin();
    expect(result.value).toBe("opus");
    expect(result.updatedBy).toEqual({ id: SUPER_ADMIN_ID, full_name: "Nick Ball" });
    expect(result.updatedAt).toBe("2026-07-20T00:00:00Z");
  });

  it("falls back to null when the saved row is structurally invalid", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({ data: { value: { notModel: "opus" }, updated_at: null, updated_by: null }, error: null }),
        }),
      }),
    }));

    const result = await getPlatformTerminalModelDefaultForAdmin();
    expect(result.value).toBeNull();
  });
});

describe("updatePlatformTerminalModelDefault — super-admin gate", () => {
  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(updatePlatformTerminalModelDefault("opus")).rejects.toThrow("Not authenticated");
  });

  it("throws for an authenticated non-super-admin (denied)", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: REGULAR_USER_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: false }, error: null }) }) }),
    }));

    await expect(updatePlatformTerminalModelDefault("opus")).rejects.toThrow("Super admin access required");
  });

  it("saves and returns the trimmed value for a super-admin (allowed)", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let upsertedWith: unknown;

    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return {
        upsert: (row: unknown) => {
          upsertedWith = row;
          return Promise.resolve({ error: null });
        },
      };
    });

    const result = await updatePlatformTerminalModelDefault("  opus  ");
    expect(result).toBe("opus");
    expect(upsertedWith).toMatchObject({
      key: "terminal_model_default",
      value: { model: "opus" },
      updated_by: SUPER_ADMIN_ID,
    });
  });

  it("accepts a novel free-text model family (no schema change required)", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let upsertedWith: unknown;
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return { upsert: (row: unknown) => { upsertedWith = row; return Promise.resolve({ error: null }); } };
    });

    const result = await updatePlatformTerminalModelDefault("opus-5.5");
    expect(result).toBe("opus-5.5");
    expect((upsertedWith as { value: unknown }).value).toEqual({ model: "opus-5.5" });
  });

  it("rejects a structurally invalid value before ever touching the DB", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }),
    }));

    await expect(updatePlatformTerminalModelDefault("opus 5!")).rejects.toThrow(/space/i);
  });

  it("rejects a value over the 100-char cap before ever touching the DB (QA Bug 1 — was overflowing the deep link's 2048-char cap platform-wide)", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }),
    }));

    await expect(updatePlatformTerminalModelDefault("a".repeat(101))).rejects.toThrow(/100 characters/i);
  });

  it("boundary: exactly 100 chars is accepted, 101 is rejected (QA Bug 1)", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return { upsert: () => Promise.resolve({ error: null }) };
    });

    await expect(updatePlatformTerminalModelDefault("a".repeat(100))).resolves.toBe("a".repeat(100));
    await expect(updatePlatformTerminalModelDefault("a".repeat(101))).rejects.toThrow(/100 characters/i);
  });

  it("clears the platform default back to unset when passed null (deletes the row, not an error)", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let deletedKey: string | undefined;
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return {
        delete: () => ({
          eq: (col: string, val: string) => {
            deletedKey = col === "key" ? val : undefined;
            return Promise.resolve({ error: null });
          },
        }),
      };
    });

    const result = await updatePlatformTerminalModelDefault(null);
    expect(result).toBeNull();
    expect(deletedKey).toBe("terminal_model_default");
  });

  it("throws a safe message (never the raw DB error) when the upsert fails", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return { upsert: () => Promise.resolve({ error: { message: "constraint violation on internal_column_xyz" } }) };
    });

    await expect(updatePlatformTerminalModelDefault("opus")).rejects.toThrow(
      "Failed to save the terminal starting model — try again"
    );
  });
});

describe("platform Codex terminal default", () => {
  it("reads a complete pair for any authenticated caller", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { value: { model: "gpt-6-astra", effort: "high" } }, error: null }) }) }),
    }));
    await expect(getPlatformTerminalCodexModelDefaultAction()).resolves.toEqual({ model: "gpt-6-astra", effort: "high" });
    expect(mockSupabase.auth.getUser).not.toHaveBeenCalled();
  });

  it("super-admin saves model and effort atomically in one platform row", async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let upsertedWith: unknown;
    mockSupabase.from.mockImplementation((table: string) => table === "users"
      ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) }
      : { upsert: (row: unknown) => { upsertedWith = row; return Promise.resolve({ error: null }); } });

    await expect(updatePlatformTerminalCodexModelDefault({ model: " gpt-6-astra ", effort: "high" })).resolves.toEqual({ model: "gpt-6-astra", effort: "high" });
    expect(upsertedWith).toMatchObject({ key: "terminal_codex_model_default", value: { model: "gpt-6-astra", effort: "high" }, updated_by: SUPER_ADMIN_ID });
  });
});

describe("platform Antigravity terminal default", () => {
  const asSuperAdmin = (platformSettings: unknown) => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    mockSupabase.from.mockImplementation((table: string) => table === "users"
      ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) }
      : platformSettings);
  };

  it("reads a saved pair, and ignores one the model can't run", async () => {
    const stored = (value: unknown) => mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { value }, error: null }) }) }),
    }));
    stored({ model: "gemini-4-neon", effort: "xhigh" });
    await expect(getPlatformTerminalAntigravityModelDefaultAction()).resolves.toEqual({ model: "gemini-4-neon", effort: "xhigh" });
    stored({ model: "gemini-4-carbon", effort: "xhigh" });
    await expect(getPlatformTerminalAntigravityModelDefaultAction()).resolves.toBeNull();
  });

  it("super-admin saves model and effort in one row, with no effort for a model that sets its own", async () => {
    let row: unknown;
    asSuperAdmin({ upsert: (value: unknown) => { row = value; return Promise.resolve({ error: null }); } });

    await expect(updatePlatformTerminalAntigravityModelDefault({ model: " gemini-4-neon ", effort: "high" }))
      .resolves.toEqual({ model: "gemini-4-neon", effort: "high" });
    expect(row).toMatchObject({ key: "terminal_antigravity_model_default", value: { model: "gemini-4-neon", effort: "high" }, updated_by: SUPER_ADMIN_ID });

    await updatePlatformTerminalAntigravityModelDefault({ model: "gemini-pro-orchestrator", effort: null });
    expect(row).toMatchObject({ value: { model: "gemini-pro-orchestrator", effort: null } });
  });

  it("refuses a pair the model can't run, without writing", async () => {
    let wrote = false;
    asSuperAdmin({ upsert: () => { wrote = true; return Promise.resolve({ error: null }); } });
    await expect(updatePlatformTerminalAntigravityModelDefault({ model: "gemini-4-carbon", effort: "xhigh" })).rejects.toThrow("Gemini Carbon has no X-High.");
    await expect(updatePlatformTerminalAntigravityModelDefault({ model: "-flag", effort: "high" })).rejects.toThrow(/valid Antigravity model/);
    expect(wrote).toBe(false);
  });

  it("clears the row when passed null, and never shows the database's own error", async () => {
    let deleted: string | undefined;
    asSuperAdmin({ delete: () => ({ eq: (_: string, key: string) => { deleted = key; return Promise.resolve({ error: null }); } }) });
    await expect(updatePlatformTerminalAntigravityModelDefault(null)).resolves.toBeNull();
    expect(deleted).toBe("terminal_antigravity_model_default");

    asSuperAdmin({ upsert: () => Promise.resolve({ error: { message: "internal_column_xyz" } }) });
    await expect(updatePlatformTerminalAntigravityModelDefault({ model: "gemini-4-neon", effort: "high" }))
      .rejects.toThrow("Failed to save the Antigravity terminal starting model — try again");
  });
});

describe("getAgentAwarePlatformModelDefaultsAction", () => {
  it("returns the agent-aware seed when no row is saved yet", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));

    expect(await getAgentAwarePlatformModelDefaultsAction()).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  });

  it("upgrades a legacy flat row transparently — any authenticated user can read", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { value: SEED_PLATFORM_MODEL_DEFAULTS }, error: null }),
        }),
      }),
    }));

    const result = await getAgentAwarePlatformModelDefaultsAction();
    expect(result.defaults.frontier.claude.model).toBe("opus");
    expect(result.defaults.frontier.codex).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.frontier.codex);
    expect(mockSupabase.auth.getUser).not.toHaveBeenCalled();
  });
});

describe("getAgentAwarePlatformModelDefaultsForAdmin", () => {
  it("reports isSeed=true when nothing has been saved", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));

    const result = await getAgentAwarePlatformModelDefaultsForAdmin();
    expect(result.isSeed).toBe(true);
    expect(result.value).toEqual(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  });

  it("surfaces the audit line for a saved agent-aware row", async () => {
    const live = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: { value: live, updated_at: "2026-09-01T00:00:00Z", updated_by: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" } },
              error: null,
            }),
        }),
      }),
    }));

    const result = await getAgentAwarePlatformModelDefaultsForAdmin();
    expect(result.isSeed).toBe(false);
    expect(result.value).toEqual(live);
    expect(result.updatedBy).toEqual({ id: SUPER_ADMIN_ID, full_name: "Nick Ball" });
  });
});

describe("updateAgentAwarePlatformModelDefaults — super-admin gate", () => {
  const validInput = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;

  it("throws when not authenticated", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(updateAgentAwarePlatformModelDefaults(validInput)).rejects.toThrow("Not authenticated");
  });

  it("throws for an authenticated non-super-admin (denied)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: REGULAR_USER_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: false }, error: null }) }) }),
    }));

    await expect(updateAgentAwarePlatformModelDefaults(validInput)).rejects.toThrow("Super admin access required");
  });

  it("saves and returns the parsed value for a super-admin (allowed)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    let upsertedWith: unknown;

    mockSupabase.from.mockImplementation((table: string) => {
      if (table === "users") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
      }
      return {
        upsert: (row: unknown) => {
          upsertedWith = row;
          return Promise.resolve({ error: null });
        },
      };
    });

    const result = await updateAgentAwarePlatformModelDefaults(validInput);
    expect(result).toEqual(validInput);
    expect(upsertedWith).toMatchObject({ key: "model_tier_defaults", value: validInput, updated_by: SUPER_ADMIN_ID });
  });

  it.each([
    ["a model that can't run a helper", { model: "claude-opus-5-5", effort: "high" as const }],
    ["an effort the model doesn't have", { model: "gemini-4-carbon", effort: "xhigh" as const }],
    ["an effort Antigravity doesn't have", { model: "gemini-4-neon", effort: "max" as const }],
  ])("rejects an Antigravity level with %s, before ever touching the DB", async (_name, antigravity) => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
    const bad = {
      ...validInput,
      defaults: { ...validInput.defaults, frontier: { ...validInput.defaults.frontier, antigravity } },
    };

    await expect(updateAgentAwarePlatformModelDefaults(bad)).rejects.toThrow();
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("rejects a Codex model id with shell metacharacters, before ever touching the DB (FR-1)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });

    const bad = {
      ...validInput,
      defaults: {
        ...validInput.defaults,
        frontier: { ...validInput.defaults.frontier, codex: { model: "gpt; rm -rf", effort: "high" as const } },
      },
    };

    await expect(updateAgentAwarePlatformModelDefaults(bad)).rejects.toThrow();
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it("rejects a tier entry missing effort (zod shape check)", async () => {
    mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });

    const bad = {
      ...validInput,
      defaults: {
        ...validInput.defaults,
        frontier: { ...validInput.defaults.frontier, claude: { model: "opus" } },
      },
    };

    await expect(updateAgentAwarePlatformModelDefaults(bad as never)).rejects.toThrow();
  });
});

// ── Site-wide Claude starting effort (task 18a37612) ───────────────────────

function asSuperAdmin(extra: Record<string, unknown>) {
  mockSupabase.auth.getUser.mockReset();
  mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: SUPER_ADMIN_ID } }, error: null });
  mockSupabase.from.mockImplementation((table: string) => {
    if (table === "users") {
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: true }, error: null }) }) }) };
    }
    return extra;
  });
}

describe("platform terminal memory limit (task 5e654dd1)", () => {
  it("reads null when no row, the window when valid, per agent key", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));
    expect(await getPlatformTerminalAutoCompactDefaultAction("claude")).toBeNull();
    expect(await getPlatformTerminalAutoCompactDefaultForAdmin("codex")).toEqual({ value: null, updatedBy: null, updatedAt: null });

    const keys: string[] = [];
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: (_c: string, key: string) => {
          keys.push(key);
          return {
            maybeSingle: () =>
              Promise.resolve({
                data: { value: { window: 300000 }, updated_at: "2026-10-24T00:00:00Z", updated_by: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" } },
                error: null,
              }),
          };
        },
      }),
    }));
    expect(await getPlatformTerminalAutoCompactDefaultAction("claude")).toBe(300000);
    expect(await getPlatformTerminalAutoCompactDefaultForAdmin("codex")).toEqual({
      value: 300000,
      updatedBy: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" },
      updatedAt: "2026-10-24T00:00:00Z",
    });
    expect(keys).toEqual(["terminal_auto_compact_default", "terminal_codex_auto_compact_default"]);
  });

  it("update throws for a non-super-admin", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: REGULAR_USER_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: false }, error: null }) }) }),
    }));
    await expect(updatePlatformTerminalAutoCompactDefault("claude", 300000)).rejects.toThrow("Super admin access required");
  });

  it("rejects values that are not that agent's steps without writing", async () => {
    const upsert = vi.fn(() => Promise.resolve({ error: null }));
    asSuperAdmin({ upsert });
    await expect(updatePlatformTerminalAutoCompactDefault("claude", 100000)).rejects.toThrow("Choose a valid memory limit");
    await expect(updatePlatformTerminalAutoCompactDefault("codex", 300000)).rejects.toThrow("Choose a valid memory limit");
    await expect(updatePlatformTerminalAutoCompactDefault("claude", 12345)).rejects.toThrow("Choose a valid memory limit");
    await expect(updatePlatformTerminalAutoCompactDefault("other" as "claude", 300000)).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("upserts the window under the agent's own key with updated_by", async () => {
    let row: unknown;
    asSuperAdmin({ upsert: (r: unknown) => { row = r; return Promise.resolve({ error: null }); } });
    expect(await updatePlatformTerminalAutoCompactDefault("codex", 150000)).toBe(150000);
    expect(row).toMatchObject({ key: "terminal_codex_auto_compact_default", value: { window: 150000 }, updated_by: SUPER_ADMIN_ID });
  });

  it("null deletes only that agent's row", async () => {
    let deletedKey: string | undefined;
    asSuperAdmin({ delete: () => ({ eq: (col: string, val: string) => { deletedKey = col === "key" ? val : undefined; return Promise.resolve({ error: null }); } }) });
    expect(await updatePlatformTerminalAutoCompactDefault("claude", null)).toBeNull();
    expect(deletedKey).toBe("terminal_auto_compact_default");
  });

  it("throws a safe message when the upsert fails", async () => {
    asSuperAdmin({ upsert: () => Promise.resolve({ error: { message: "internal_column_xyz" } }) });
    await expect(updatePlatformTerminalAutoCompactDefault("claude", 300000)).rejects.toThrow("Failed to save the terminal memory limit — try again");
  });
});

describe("getPlatformTerminalEffortDefaultAction / ForAdmin", () => {
  it("reads null when no row, the level when valid", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }));
    expect(await getPlatformTerminalEffortDefaultAction()).toBeNull();
    expect(await getPlatformTerminalEffortDefaultForAdmin()).toEqual({ value: null, updatedBy: null, updatedAt: null });

    mockSupabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: { value: { effort: "high" }, updated_at: "2026-10-14T00:00:00Z", updated_by: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" } },
              error: null,
            }),
        }),
      }),
    }));
    expect(await getPlatformTerminalEffortDefaultAction()).toBe("high");
    expect(await getPlatformTerminalEffortDefaultForAdmin()).toEqual({
      value: "high",
      updatedBy: { id: SUPER_ADMIN_ID, full_name: "Nick Ball" },
      updatedAt: "2026-10-14T00:00:00Z",
    });
  });

  it("admin read falls back to null for a malformed row", async () => {
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { value: { effort: "minimal" }, updated_at: null, updated_by: null }, error: null }) }) }),
    }));
    expect((await getPlatformTerminalEffortDefaultForAdmin()).value).toBeNull();
  });
});

describe("updatePlatformTerminalEffortDefault", () => {
  it("throws for a non-super-admin", async () => {
    mockSupabase.auth.getUser.mockReset();
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: REGULAR_USER_ID } }, error: null });
    mockSupabase.from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_super_admin: false }, error: null }) }) }),
    }));
    await expect(updatePlatformTerminalEffortDefault("high")).rejects.toThrow("Super admin access required");
  });

  it("rejects ultracode, minimal and garbage without writing", async () => {
    const upsert = vi.fn(() => Promise.resolve({ error: null }));
    asSuperAdmin({ upsert });
    for (const v of ["ultracode", "minimal", "foo", ""]) {
      await expect(updatePlatformTerminalEffortDefault(v)).rejects.toThrow("Choose a valid Claude effort");
    }
    expect(upsert).not.toHaveBeenCalled();
  });

  it("upserts the level with updated_by", async () => {
    let row: unknown;
    asSuperAdmin({ upsert: (r: unknown) => { row = r; return Promise.resolve({ error: null }); } });
    expect(await updatePlatformTerminalEffortDefault("max")).toBe("max");
    expect(row).toMatchObject({ key: "terminal_effort_default", value: { effort: "max" }, updated_by: SUPER_ADMIN_ID });
  });

  it("null deletes the row", async () => {
    let deletedKey: string | undefined;
    asSuperAdmin({ delete: () => ({ eq: (col: string, val: string) => { deletedKey = col === "key" ? val : undefined; return Promise.resolve({ error: null }); } }) });
    expect(await updatePlatformTerminalEffortDefault(null)).toBeNull();
    expect(deletedKey).toBe("terminal_effort_default");
  });

  it("throws a safe message when the upsert fails", async () => {
    asSuperAdmin({ upsert: () => Promise.resolve({ error: { message: "internal_column_xyz" } }) });
    await expect(updatePlatformTerminalEffortDefault("high")).rejects.toThrow("Failed to save the terminal starting effort — try again");
  });
});
