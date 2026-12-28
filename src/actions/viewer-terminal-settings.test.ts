import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetUser = vi.fn();
const mockMaybeSingle = vi.fn();
const mockPlatformModelDefaults = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: () => mockGetUser() },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => mockMaybeSingle() }) }) }),
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/platform-model-defaults", async (orig) => ({
  ...(await orig<typeof import("@/lib/platform-model-defaults")>()),
  getPlatformModelDefaults: () => mockPlatformModelDefaults(),
  getAgentAwarePlatformModelDefaults: async () => ({}),
}));
vi.mock("@/lib/terminal/platform-terminal-model", () => ({ getPlatformTerminalModelDefault: async () => "opus" }));
vi.mock("@/lib/terminal/platform-terminal-effort", () => ({ getPlatformTerminalEffortDefault: async () => "high" }));
vi.mock("@/lib/terminal/platform-terminal-auto-compact", () => ({
  getPlatformTerminalAutoCompactDefault: async (_s: unknown, agent: string) => (agent === "claude" ? 100 : 200),
}));
vi.mock("@/lib/terminal/platform-terminal-codex-model", () => ({
  getPlatformTerminalCodexModelDefault: async () => null,
}));
vi.mock("@/lib/terminal/platform-terminal-antigravity-model", () => ({
  getPlatformTerminalAntigravityModelDefault: async () => ({ model: "gemini-4-neon", effort: "high" }),
}));

import { getViewerTerminalSettings } from "./viewer-terminal-settings";

describe("getViewerTerminalSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlatformModelDefaults.mockResolvedValue({ frontier: "opus", standard: "sonnet", cheap: "haiku" });
  });

  it("returns every viewer and platform setting from one call, signing in once", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    mockMaybeSingle.mockResolvedValue({
      data: {
        model_tier_map: null,
        terminal_model: "sonnet",
        terminal_effort: "high",
        terminal_auto_compact: 300,
        terminal_codex_auto_compact: null,
        terminal_auto_accept: true,
        terminal_remote_control: null,
        terminal_agent: "codex",
        terminal_codex_model: "gpt-6.1-terra",
        terminal_codex_effort: "high",
        terminal_antigravity_model: null,
        terminal_antigravity_effort: null,
      },
      error: null,
    });

    const s = await getViewerTerminalSettings();
    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(s.viewerModel).toEqual({ ok: true, value: "sonnet" });
    expect(s.viewerEffort).toEqual({ ok: true, value: "high" });
    expect(s.viewerAutoCompact).toEqual({ ok: true, value: { claude: 300, codex: null } });
    expect(s.viewerAutoAccept).toEqual({ ok: true, value: true });
    expect(s.viewerRemoteControl).toEqual({ ok: true, value: false });
    expect(s.viewerAgent).toEqual({ ok: true, value: "codex" });
    expect(s.viewerTierMap).toEqual({ ok: true, value: null });
    expect(s.platformModel).toEqual({ ok: true, value: "opus" });
    expect(s.platformAutoCompactCodex).toEqual({ ok: true, value: 200 });
    expect(s.viewerPairs).toEqual({
      ok: true,
      value: { codex: { model: "gpt-6.1-terra", effort: "high" }, antigravity: { model: null, effort: null } },
    });
    expect(s.platformAntigravityModel).toEqual({ ok: true, value: { model: "gemini-4-neon", effort: "high" } });
  });

  it("marks only the viewer settings as failed when the user read fails", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    mockMaybeSingle.mockResolvedValue({ data: null, error: { message: "boom" } });

    const s = await getViewerTerminalSettings();
    expect(s.viewerModel).toEqual({ ok: false });
    expect(s.viewerAgent).toEqual({ ok: false });
    expect(s.platformEffort).toEqual({ ok: true, value: "high" });
  });

  it("marks viewer settings as failed when not signed in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const s = await getViewerTerminalSettings();
    expect(s.viewerModel).toEqual({ ok: false });
    expect(s.platformModel).toEqual({ ok: true, value: "opus" });
  });
});
