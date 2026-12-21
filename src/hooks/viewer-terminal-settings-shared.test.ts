import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const mockGetAll = vi.fn();
vi.mock("@/actions/viewer-terminal-settings", () => ({
  getViewerTerminalSettings: () => mockGetAll(),
}));

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

const ok = <T,>(value: T) => ({ ok: true as const, value });

describe("shared viewer terminal settings fetch (card 1174)", () => {
  it("makes ONE server call for every hook on the board", async () => {
    mockGetAll.mockResolvedValue({
      viewerModel: ok("sonnet"),
      viewerEffort: ok("high"),
      viewerAutoAccept: ok(true),
      viewerRemoteControl: ok(true),
      viewerAgent: ok("codex"),
      viewerAutoCompact: ok({ claude: 200, codex: null }),
      viewerTierMap: ok({ cheap: "haiku" }),
      viewerAgentAwareTierMap: ok({}),
      platformModelDefaults: ok({ frontier: "opus", standard: "sonnet", cheap: "haiku" }),
      platformAgentAwareDefaults: ok({}),
      platformModel: ok("opus"),
      platformEffort: ok("medium"),
      platformAutoCompactClaude: ok(150),
      platformAutoCompactCodex: ok(null),
      platformCodexModel: ok(null),
    });

    const hooks = await Promise.all([
      import("./use-viewer-terminal-model"),
      import("./use-viewer-terminal-effort"),
      import("./use-viewer-terminal-auto-accept"),
      import("./use-viewer-terminal-remote-control"),
      import("./use-viewer-terminal-agent"),
      import("./use-viewer-terminal-auto-compact"),
      import("./use-viewer-model-tier-map"),
      import("./use-platform-terminal-model-default"),
      import("./use-platform-terminal-effort-default"),
      import("./use-platform-terminal-auto-compact-default"),
      import("./use-platform-terminal-codex-model-default"),
    ]);

    const model = renderHook(() => hooks[0].useViewerTerminalModel());
    const effort = renderHook(() => hooks[1].useViewerTerminalEffort());
    const autoAccept = renderHook(() => hooks[2].useViewerTerminalAutoAccept());
    const remote = renderHook(() => hooks[3].useViewerTerminalRemoteControl());
    const agent = renderHook(() => hooks[4].useViewerTerminalAgent());
    renderHook(() => hooks[5].useViewerTerminalAutoCompact());
    renderHook(() => hooks[6].useViewerModelTierMap());
    const pModel = renderHook(() => hooks[7].usePlatformTerminalModelDefault());
    renderHook(() => hooks[8].usePlatformTerminalEffortDefault());
    renderHook(() => hooks[9].usePlatformTerminalAutoCompactDefault("claude"));
    renderHook(() => hooks[10].usePlatformTerminalCodexModelDefault());

    await waitFor(() => expect(model.result.current).toBe("sonnet"));
    await waitFor(() => expect(pModel.result.current).toBe("opus"));
    expect(effort.result.current).toBe("high");
    expect(autoAccept.result.current).toBe(true);
    expect(remote.result.current).toBe(true);
    expect(agent.result.current).toBe("codex");
    expect(mockGetAll).toHaveBeenCalledTimes(1);
  });

  it("gives every hook its current fallback when the whole fetch fails", async () => {
    mockGetAll.mockRejectedValue(new Error("network down"));

    const { useViewerTerminalModel } = await import("./use-viewer-terminal-model");
    const { useViewerTerminalAutoAccept } = await import("./use-viewer-terminal-auto-accept");
    const { useViewerTerminalAgent } = await import("./use-viewer-terminal-agent");
    const { usePlatformModelDefaults } = await import("./use-platform-model-defaults");
    const { SEED_PLATFORM_MODEL_DEFAULTS } = await import("@/lib/platform-model-defaults");

    const model = renderHook(() => useViewerTerminalModel());
    const auto = renderHook(() => useViewerTerminalAutoAccept());
    const agent = renderHook(() => useViewerTerminalAgent());
    const defaults = renderHook(() => usePlatformModelDefaults());

    await waitFor(() => expect(model.result.current).toBeNull());
    await waitFor(() => expect(auto.result.current).toBe(false));
    await waitFor(() => expect(agent.result.current).toBe("claude"));
    await waitFor(() => expect(defaults.result.current).toEqual(SEED_PLATFORM_MODEL_DEFAULTS));
    expect(mockGetAll).toHaveBeenCalledTimes(1);
  });

  it("a single failed setting falls back alone and leaves the others intact", async () => {
    mockGetAll.mockResolvedValue({
      viewerModel: { ok: false },
      viewerAutoAccept: ok(true),
    });

    const { useViewerTerminalModel } = await import("./use-viewer-terminal-model");
    const { useViewerTerminalAutoAccept } = await import("./use-viewer-terminal-auto-accept");
    const model = renderHook(() => useViewerTerminalModel());
    const auto = renderHook(() => useViewerTerminalAutoAccept());

    await waitFor(() => expect(auto.result.current).toBe(true));
    await waitFor(() => expect(model.result.current).toBeNull());
  });
});
