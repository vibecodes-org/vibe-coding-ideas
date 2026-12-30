import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";

// Radix primitives use ResizeObserver/scrollIntoView, which jsdom lacks.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).ResizeObserver = ResizeObserverStub;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(Element.prototype as any).scrollIntoView = vi.fn();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(Element.prototype as any).hasPointerCapture = vi.fn();

vi.mock("@/actions/profile", () => ({
  updateTerminalPreferences: vi.fn(),
  updateAgentAwareModelTierMap: vi.fn(),
  updateTerminalModel: vi.fn(),
  updateTerminalCodexModel: vi.fn(),
  updateTerminalAutoAccept: vi.fn(),
}));

import { updateTerminalPreferences } from "@/actions/profile";

vi.mock("@/hooks/use-viewer-model-tier-map", () => ({
  setViewerAgentAwareModelTierMapCache: vi.fn(),
}));

vi.mock("@/hooks/use-viewer-terminal-model", () => ({
  setViewerTerminalModelCache: vi.fn(),
}));

vi.mock("@/hooks/use-viewer-terminal-auto-accept", () => ({
  setViewerTerminalAutoAcceptCache: vi.fn(),
}));

vi.mock("@/hooks/use-viewer-terminal-effort", () => ({
  setViewerTerminalEffortCache: vi.fn(),
}));

vi.mock("@/hooks/use-viewer-terminal-auto-compact", () => ({
  setViewerTerminalAutoCompactCache: vi.fn(),
}));

const mockUsePlatformAutoCompact = vi.fn((agent: string): number | null | undefined => {
  void agent;
  return null;
});
vi.mock("@/hooks/use-platform-terminal-auto-compact-default", () => ({
  usePlatformTerminalAutoCompactDefault: (agent: string) => mockUsePlatformAutoCompact(agent),
}));

const mockUsePlatformTerminalEffortDefault = vi.fn((): string | null | undefined => null);
vi.mock("@/hooks/use-platform-terminal-effort-default", () => ({
  usePlatformTerminalEffortDefault: () => mockUsePlatformTerminalEffortDefault(),
}));

vi.mock("@/hooks/use-viewer-terminal-remote-control", () => ({
  setViewerTerminalRemoteControlCache: vi.fn(),
}));

const mockUsePlatformAgentAwareModelDefaults = vi.fn();
vi.mock("@/hooks/use-platform-model-defaults", () => ({
  usePlatformAgentAwareModelDefaults: () => mockUsePlatformAgentAwareModelDefaults(),
}));

const mockUsePlatformTerminalModelDefault = vi.fn();
vi.mock("@/hooks/use-platform-terminal-model-default", () => ({
  usePlatformTerminalModelDefault: () => mockUsePlatformTerminalModelDefault(),
}));

const mockUsePlatformTerminalCodexModelDefault = vi.fn(
  (): { model: string; effort: "low" | "medium" | "high" } | null => null
);
vi.mock("@/hooks/use-platform-terminal-codex-model-default", () => ({
  usePlatformTerminalCodexModelDefault: () => mockUsePlatformTerminalCodexModelDefault(),
}));

const mockUsePlatformTerminalAntigravityModelDefault = vi.fn(
  (): { model: string; effort: "low" | "medium" | "high" | "xhigh" | null } | null => null
);
vi.mock("@/hooks/use-terminal-pair-starts", () => ({
  usePlatformTerminalAntigravityModelDefault: () => mockUsePlatformTerminalAntigravityModelDefault(),
  setViewerTerminalPairsCache: vi.fn(),
}));

import { ModelTierSettings } from "./model-tier-settings";
import { setViewerTerminalPairsCache } from "@/hooks/use-terminal-pair-starts";
import { setViewerTerminalRemoteControlCache } from "@/hooks/use-viewer-terminal-remote-control";
import { REMOTE_CONTROL_HELP_OFF, REMOTE_CONTROL_HELP_ON } from "@/lib/terminal/remote-control-mode";
import { MACHINE_DEFAULT_TERMINAL_MODEL } from "@/lib/terminal/model-resolution";

afterEach(cleanup);

const DEFAULT_AGENT_AWARE_DEFAULTS = {
  defaults: {
    frontier: {
      claude: { model: "opus", effort: "high" },
      codex: { model: "gpt-5.1-codex", effort: "high" },
      antigravity: { model: "gemini-4-neon", effort: "high" },
    },
    standard: {
      claude: { model: "sonnet", effort: "medium" },
      codex: { model: "gpt-5.1-codex-mini", effort: "medium" },
      antigravity: { model: "gemini-helium", effort: "medium" },
    },
    cheap: {
      claude: { model: "haiku", effort: "low" },
      codex: { model: "gpt-5.1-codex-mini", effort: "low" },
      antigravity: { model: "gemini-4-hydrogen", effort: "low" },
    },
  },
  fallback: { claude: {}, codex: {}, antigravity: {} },
};

/** Radix tabs switch on mouse down. The name may end with the unsaved dot's label. */
function openTab(name: "Claude Code" | "Codex" | "Antigravity") {
  fireEvent.mouseDown(screen.getByRole("tab", { name: new RegExp(`^${name}`) }), { button: 0 });
}

function renderDialog(props: Partial<ComponentProps<typeof ModelTierSettings>> = {}) {
  return render(
    <ModelTierSettings
      agentAwareMap={{}}
      terminalModel={null}
      terminalAutoAccept={false}
      open
      onOpenChange={() => {}}
      {...props}
    />
  );
}

describe("ModelTierSettings — agent-aware workflow tiers (Codex model-tier task, FR-7)", () => {
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
  });

  it("shows the LIVE platform default (e.g. Opus) as the Claude frontier placeholder, not a hard-coded label", () => {
    renderDialog();
    expect(screen.getByText("Opus (default)")).toBeInTheDocument();
    openTab("Codex");
    expect(screen.getByText("gpt-5.1-codex (default)")).toBeInTheDocument();
    openTab("Antigravity");
    expect(screen.getByText("Gemini Neon (default)")).toBeInTheDocument();
  });

  it("reflects a super-admin-changed live default (e.g. frontier Claude -> Fable) with no code change", () => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({
      defaults: {
        ...DEFAULT_AGENT_AWARE_DEFAULTS,
        defaults: {
          ...DEFAULT_AGENT_AWARE_DEFAULTS.defaults,
          frontier: { ...DEFAULT_AGENT_AWARE_DEFAULTS.defaults.frontier, claude: { model: "fable", effort: "high" } },
        },
      },
      isLoading: false,
    });

    renderDialog();

    expect(screen.getByText("Fable (default)")).toBeInTheDocument();
    expect(screen.queryByText("Opus (default)")).not.toBeInTheDocument();
  });

  it("shows the tier's own override value, not the platform default, once the user has one", () => {
    renderDialog({ agentAwareMap: { frontier: { claude: { model: "haiku", effort: "high" } } } });

    // The trigger renders the option label ("Haiku"), not "<default> (default)".
    expect(screen.queryByText("Opus (default)")).not.toBeInTheDocument();
    expect(screen.getByText("Haiku")).toBeInTheDocument();
  });

  it("renders loading skeletons while the platform defaults haven't resolved yet", () => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: true });
    renderDialog();

    // Dialog content renders in a portal, so query the whole document.
    expect(document.body.querySelector('[aria-label="Loading model tiers"]')).toBeInTheDocument();
    const saveButton = screen.getByRole("button", { name: /save/i });
    expect(saveButton).toBeDisabled();
  });

  it("AC-3: a model chosen with no effort blocks Save with a role=alert error naming the tier and agent", () => {
    // A Codex override with a model but no staged effort — the in-progress
    // AC-3 state (user picked a model, hasn't picked an effort yet).
    renderDialog({ agentAwareMap: { frontier: { codex: { model: "gpt-5.1-codex" } } } });

    // The footer names the tier and agent even from another tab.
    expect(screen.getByText(/Set Frontier's Codex effort to enable Save/)).toBeInTheDocument();
    openTab("Codex");
    const alerts = screen.getAllByRole("alert");
    expect(alerts.some((el) => /Choose a reasoning effort for gpt-5.1-codex/.test(el.textContent ?? ""))).toBe(true);

    const saveButton = screen.getByRole("button", { name: /save/i });
    expect(saveButton).toBeDisabled();
    expect(screen.getByText(/Set Frontier's Codex effort to enable Save/)).toBeInTheDocument();
  });

  it("shows only the open agent's tiers", () => {
    renderDialog();
    expect(screen.getByRole("combobox", { name: "Claude model — frontier" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Codex model — frontier" })).not.toBeInTheDocument();
    openTab("Codex");
    expect(screen.getByRole("combobox", { name: "Codex model — frontier" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Claude model — frontier" })).not.toBeInTheDocument();
  });
});

describe("ModelTierSettings — Terminal sessions group (task c4ca2d95)", () => {
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue(null);
  });

  it("shows 'your machine decides' when no platform default is set (binding: no seed)", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    renderDialog({ terminalModel: null });

    expect(screen.getByText(/Default \(your machine decides\)/)).toBeInTheDocument();
  });

  it("shows the resolved organization Codex pair and its source", () => {
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue({ model: "gpt-5.1-codex-mini", effort: "medium" });
    renderDialog();
    openTab("Codex");
    expect(screen.getByText(/Uses the site default: new Codex sessions start on gpt-5\.1-codex-mini\./)).toBeInTheDocument();
  });

  it("shows the user's saved Codex pair as the resolved source", () => {
    renderDialog({ terminalCodexModel: "gpt-6-astra", terminalCodexEffort: "high" });
    openTab("Codex");
    expect(screen.getByText(/New Codex sessions start on gpt-6-astra \(your setting\)\./)).toBeInTheDocument();
  });

  it("names the live platform default value when one is set", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue("opus");
    renderDialog({ terminalModel: null });

    expect(screen.getByText(/Default \(site: Opus\)/)).toBeInTheDocument();
  });

  it("shows 'My machine's default' when the user has opted out", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue("opus");
    renderDialog({ terminalModel: MACHINE_DEFAULT_TERMINAL_MODEL });

    expect(screen.getByText("My machine's default")).toBeInTheDocument();
  });

  it("shows the user's own known-alias override", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue("opus");
    renderDialog({ terminalModel: "sonnet" });

    expect(screen.getByText("Sonnet")).toBeInTheDocument();
  });

  it("renders a custom override as a free-text input, not the Select", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    renderDialog({ terminalModel: "claude-opus-5-20260101" });

    expect(screen.getByDisplayValue("claude-opus-5-20260101")).toBeInTheDocument();
  });

  it("blocks Save with role=alert on a structurally invalid custom value (AC-12)", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    // Stored value is already a custom (non-alias) string, so the field opens
    // straight into custom-input mode; typing a space then makes it invalid.
    renderDialog({ terminalModel: "opus5" });

    const input = screen.getByDisplayValue("opus5");
    fireEvent.change(input, { target: { value: "opus 5!" } });

    expect(screen.getAllByRole("alert").some((el) => /space/i.test(el.textContent ?? ""))).toBe(true);
    const saveButton = screen.getByRole("button", { name: /save/i });
    expect(saveButton).toBeDisabled();
  });

  it("shows a non-blocking amber advisory for a structurally valid but unknown custom value", () => {
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    renderDialog({ terminalModel: "claude-opus-5-20260101" });

    expect(screen.getByText(/Not a known family alias/)).toBeInTheDocument();
  });

  it("Reset to defaults clears the independent Codex pair before Save", async () => {
    vi.mocked(updateTerminalPreferences).mockClear();
    vi.mocked(updateTerminalPreferences).mockResolvedValue({
      agentAwareModelTierMap: null,
      terminalModel: null,
      terminalCodexModel: null,
      terminalCodexEffort: null,
      terminalAntigravityModel: null,
      terminalAntigravityEffort: null,
      terminalEffort: null,
      terminalAutoCompact: null,
      terminalCodexAutoCompact: null,
      terminalAutoAccept: false,
      terminalRemoteControl: false,
    });
    renderDialog({ terminalCodexModel: "gpt-6-astra", terminalCodexEffort: "high" });

    fireEvent.click(screen.getByRole("button", { name: /Reset to defaults/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({
      terminalCodexModel: null,
      terminalCodexEffort: null,
    })));
  });

  it("keeps the saved Codex pair when only a Claude tier changes", async () => {
    vi.mocked(updateTerminalPreferences).mockClear();
    vi.mocked(updateTerminalPreferences).mockResolvedValue({
      agentAwareModelTierMap: { frontier: { claude: { model: "sonnet", effort: "high" } } },
      terminalModel: null,
      terminalCodexModel: "gpt-6-astra",
      terminalCodexEffort: "high",
      terminalAntigravityModel: null,
      terminalAntigravityEffort: null,
      terminalEffort: null,
      terminalAutoCompact: null,
      terminalCodexAutoCompact: null,
      terminalAutoAccept: false,
      terminalRemoteControl: false,
    });
    renderDialog({ terminalCodexModel: "gpt-6-astra", terminalCodexEffort: "high" });

    fireEvent.click(screen.getByRole("combobox", { name: "Claude model — frontier" }));
    fireEvent.click(screen.getByRole("option", { name: /Sonnet/ }));
    fireEvent.click(within(screen.getAllByRole("group", { name: "Claude reasoning effort" })[0]).getByRole("button", { name: "High" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({
      terminalCodexModel: "gpt-6-astra",
      terminalCodexEffort: "high",
    })));
  });
});

describe("ModelTierSettings — auto-accept toggle (task d3de150c)", () => {
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue(null);
  });

  it("renders as a switch (role=switch), never a select or text input", () => {
    renderDialog();
    const toggle = screen.getByRole("switch", { name: "Start in auto mode" });
    expect(toggle).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("defaults to off, with the fresh-launches-only help text", () => {
    renderDialog({ terminalAutoAccept: false });
    expect(screen.getByRole("switch", { name: "Start in auto mode" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByText(/Applies to fresh sessions only/)).toBeInTheDocument();
  });

  it("reflects an on preference and shows the amber consequence copy", () => {
    renderDialog({ terminalAutoAccept: true });
    expect(screen.getByRole("switch", { name: "Start in auto mode" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByText(/without confirming each one/)).toBeInTheDocument();
  });

  it("clicking the switch stages the change and enables Save", () => {
    renderDialog({ terminalAutoAccept: false });
    const toggle = screen.getByRole("switch", { name: "Start in auto mode" });
    const saveButton = screen.getByRole("button", { name: /Save/ });
    expect(saveButton).toBeDisabled();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(saveButton).not.toBeDisabled();
  });

  it("Cancel/reopen never leaks a staged-but-unsaved toggle back in (uncontrolled trigger, real open/close cycle)", () => {
    // Uncontrolled mode renders the DialogTrigger — clicking it (and Escape
    // to close) both route through the component's own handleOpenChange,
    // which is where re-staging from the persisted prop happens (matches
    // how the Terminal starting model field's own staged state behaves).
    render(<ModelTierSettings agentAwareMap={{}} terminalModel={null} terminalAutoAccept={false} />);

    fireEvent.click(screen.getByRole("button", { name: /Model Tiers/ }));
    const toggle = screen.getByRole("switch", { name: "Start in auto mode" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");

    fireEvent.keyDown(toggle, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: /Model Tiers/ }));
    expect(screen.getByRole("switch", { name: "Start in auto mode" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});

describe("ModelTierSettings — Remote Control switch (task 5c8969cc)", () => {
  const LABEL = "Start with Remote Control on";
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue(null);
    vi.mocked(updateTerminalPreferences).mockClear();
    vi.mocked(setViewerTerminalRemoteControlCache).mockClear();
  });

  it("renders role=switch 'Start with Remote Control on', off, after 'Start in auto mode', with the off help linked", () => {
    renderDialog();
    const auto = screen.getByRole("switch", { name: "Start in auto mode" });
    const rc = screen.getByRole("switch", { name: LABEL });
    expect(rc).toHaveAttribute("aria-checked", "false");
    expect(auto.compareDocumentPosition(rc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const help = document.getElementById(rc.getAttribute("aria-describedby") ?? "");
    expect(help).toHaveTextContent(REMOTE_CONTROL_HELP_OFF);
    expect(help).toHaveClass("text-muted-foreground");
  });

  it("an on preference -> aria-checked true, the on help, violet", () => {
    renderDialog({ terminalRemoteControl: true });
    const rc = screen.getByRole("switch", { name: LABEL });
    expect(rc).toHaveAttribute("aria-checked", "true");
    const help = document.getElementById("terminal-remote-control-help");
    expect(help).toHaveTextContent(REMOTE_CONTROL_HELP_ON);
    expect(help).toHaveClass("text-violet-600", "dark:text-violet-400");
  });

  it("clicking stages and enables Save; nothing is saved until Save", () => {
    renderDialog();
    const rc = screen.getByRole("switch", { name: LABEL });
    const save = screen.getByRole("button", { name: /^Save$/i });
    expect(save).toBeDisabled();
    fireEvent.click(rc);
    expect(rc).toHaveAttribute("aria-checked", "true");
    expect(save).not.toBeDisabled();
    expect(updateTerminalPreferences).not.toHaveBeenCalled();
  });

  it("Save sends terminalRemoteControl true and refreshes the cache", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({
      agentAwareModelTierMap: null,
      terminalModel: null,
      terminalCodexModel: null,
      terminalCodexEffort: null,
      terminalAntigravityModel: null,
      terminalAntigravityEffort: null,
      terminalEffort: null,
      terminalAutoCompact: null,
      terminalCodexAutoCompact: null,
      terminalAutoAccept: false,
      terminalRemoteControl: true,
    });
    renderDialog();
    fireEvent.click(screen.getByRole("switch", { name: LABEL }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalRemoteControl: true })),
    );
    await waitFor(() => expect(setViewerTerminalRemoteControlCache).toHaveBeenCalledWith(true));
  });

  it("Reset to defaults is enabled when only Remote Control is on, and turns it off", () => {
    renderDialog({ terminalRemoteControl: true });
    const reset = screen.getByRole("button", { name: /Reset to defaults/i });
    expect(reset).not.toBeDisabled();
    fireEvent.click(reset);
    expect(screen.getByRole("switch", { name: LABEL })).toHaveAttribute("aria-checked", "false");
  });

  it("Cancel/reopen discards the staged switch", () => {
    render(<ModelTierSettings agentAwareMap={{}} terminalModel={null} terminalAutoAccept={false} />);
    fireEvent.click(screen.getByRole("button", { name: /Model Tiers/ }));
    const rc = screen.getByRole("switch", { name: LABEL });
    fireEvent.click(rc);
    expect(rc).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(rc, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /Model Tiers/ }));
    expect(screen.getByRole("switch", { name: LABEL })).toHaveAttribute("aria-checked", "false");
  });
});


describe("ModelTierSettings — Claude starting effort (task 18a37612)", () => {
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalEffortDefault.mockReturnValue(null);
    vi.mocked(updateTerminalPreferences).mockClear();
  });

  const savedResult = {
    agentAwareModelTierMap: null,
    terminalModel: null,
    terminalCodexModel: null,
    terminalCodexEffort: null,
    terminalAntigravityModel: null,
    terminalAntigravityEffort: null,
    terminalEffort: null,
    terminalAutoCompact: null,
    terminalCodexAutoCompact: null,
    terminalAutoAccept: false,
    terminalRemoteControl: false,
  };

  function effortGroup() {
    return screen.getByRole("group", { name: "Claude starting effort" });
  }

  it("renders the row with Default + six-level strip, Default pressed", () => {
    renderDialog();
    expect(screen.getAllByText("Starting effort")).toHaveLength(1);
    const names = within(effortGroup()).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Default" + "Claude's own", "Low", "Medium", "High", "X-High", "Max"]);
    expect(within(effortGroup()).getByRole("button", { name: /^Default/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("Default says its fallback: site level when set, Claude's own when not, nothing while loading", () => {
    mockUsePlatformTerminalEffortDefault.mockReturnValue("high");
    const { unmount } = renderDialog();
    expect(within(effortGroup()).getByText("site: High")).toBeInTheDocument();
    expect(screen.getByText(/Uses the site default: new and resumed Claude Code sessions start at High/)).toBeInTheDocument();
    unmount();

    mockUsePlatformTerminalEffortDefault.mockReturnValue(null);
    const second = renderDialog();
    expect(within(effortGroup()).getByText("Claude's own")).toBeInTheDocument();
    expect(screen.getByText(/Claude Code decides: the level you last saved with \/effort/)).toBeInTheDocument();
    second.unmount();

    mockUsePlatformTerminalEffortDefault.mockReturnValue(undefined);
    renderDialog();
    expect(within(effortGroup()).queryByText("Claude's own")).not.toBeInTheDocument();
    expect(within(effortGroup()).queryByText(/site:/)).not.toBeInTheDocument();
  });

  it("picking X-High then Save sends terminalEffort: 'xhigh'", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({ ...savedResult, terminalEffort: "xhigh" });
    renderDialog();
    fireEvent.click(within(effortGroup()).getByRole("button", { name: "X-High" }));
    expect(screen.getByText(/start at X-High \(your setting\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalEffort: "xhigh" }))
    );
  });

  it("picking Default after a level sends null", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({ ...savedResult, terminalEffort: null });
    renderDialog({ terminalEffort: "high" });
    expect(within(effortGroup()).getByRole("button", { name: "High" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(effortGroup()).getByRole("button", { name: /^Default/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalEffort: null }))
    );
  });

  it("Reset to defaults clears a saved effort before Save", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({ ...savedResult, terminalEffort: null });
    renderDialog({ terminalEffort: "max" });
    fireEvent.click(screen.getByRole("button", { name: /Reset to defaults/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalEffort: null }))
    );
  });
});


describe("ModelTierSettings — memory limits (task 5e654dd1)", () => {
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalEffortDefault.mockReturnValue(null);
    mockUsePlatformAutoCompact.mockReset();
    mockUsePlatformAutoCompact.mockImplementation((agent: string) => (agent === "claude" ? 300_000 : null));
    vi.mocked(updateTerminalPreferences).mockClear();
  });

  const savedResult = {
    agentAwareModelTierMap: null,
    terminalModel: null,
    terminalCodexModel: null,
    terminalCodexEffort: null,
    terminalAntigravityModel: null,
    terminalAntigravityEffort: null,
    terminalEffort: null,
    terminalAutoCompact: null,
    terminalCodexAutoCompact: null,
    terminalAutoAccept: false,
    terminalRemoteControl: false,
  };

  const claudeGroup = () => screen.getByRole("group", { name: "Claude memory limit" });
  const codexGroup = () => screen.getByRole("group", { name: "Codex memory limit" });

  it("renders both rows with the approved steps and a leading Default button", () => {
    renderDialog();
    expect(screen.getAllByText("Memory limit")).toHaveLength(1);
    const claude = within(claudeGroup()).getAllByRole("button").map((b) => b.textContent);
    expect(claude).toEqual(["Defaultsite: 300k", "150k", "200k", "300k", "400k", "1M"]);
    expect(within(claudeGroup()).getByRole("button", { name: /^Default/ })).toHaveAttribute("aria-pressed", "true");
    openTab("Codex");
    const codex = within(codexGroup()).getAllByRole("button").map((b) => b.textContent);
    expect(codex).toEqual(["DefaultCodex's own", "100k", "150k", "200k"]);
    expect(within(codexGroup()).getByRole("button", { name: /^Default/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("sits under its agent's existing rows", () => {
    renderDialog();
    const follows = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByRole("group", { name: "Claude starting effort" }), claudeGroup())).toBe(true);
    openTab("Codex");
    expect(follows(screen.getByRole("combobox", { name: /Codex starting model/ }), codexGroup())).toBe(true);
  });

  it("shows the Default help lines, and the user's own wording after a pick", () => {
    renderDialog();
    expect(screen.getByText(/Uses the site default: new and resumed Claude Code sessions tidy up their memory when it reaches 300,000 tokens/)).toBeInTheDocument();
    fireEvent.click(within(claudeGroup()).getByRole("button", { name: "400k" }));
    expect(screen.getByText(/reaches 400,000 tokens \(your setting\)\. Board agents tidy up at 400,000 tokens, or sooner if your memory limit is lower/)).toBeInTheDocument();
    openTab("Codex");
    expect(screen.getByText(/Codex decides: about 245,000 tokens/)).toBeInTheDocument();
    fireEvent.click(within(codexGroup()).getByRole("button", { name: "200k" }));
    expect(screen.getByText(/reaches 200,000 tokens \(your setting\)\. Takes effect from your next launch or resume/)).toBeInTheDocument();
  });

  it("picking both then Save writes both in the same call and refreshes the cache", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({ ...savedResult, terminalAutoCompact: 400_000, terminalCodexAutoCompact: 150_000 });
    renderDialog();
    fireEvent.click(within(claudeGroup()).getByRole("button", { name: "400k" }));
    openTab("Codex");
    fireEvent.click(within(codexGroup()).getByRole("button", { name: "150k" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ terminalAutoCompact: 400_000, terminalCodexAutoCompact: 150_000 })
      )
    );
    expect(updateTerminalPreferences).toHaveBeenCalledTimes(1);
  });

  it("Save stays disabled until a memory limit changes, then Default sends null", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({ ...savedResult });
    renderDialog({ terminalAutoCompact: 150_000 });
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
    expect(within(claudeGroup()).getByRole("button", { name: "150k" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(claudeGroup()).getByRole("button", { name: /^Default/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(expect.objectContaining({ terminalAutoCompact: null }))
    );
  });

  it("Reset to defaults clears both saved limits before Save", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({ ...savedResult });
    renderDialog({ terminalAutoCompact: 200_000, terminalCodexAutoCompact: 100_000 });
    fireEvent.click(screen.getByRole("button", { name: /Reset to defaults/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ terminalAutoCompact: null, terminalCodexAutoCompact: null })
      )
    );
  });

  it("Cancel/reopen discards a staged pick", () => {
    render(<ModelTierSettings agentAwareMap={{}} terminalModel={null} terminalAutoAccept={false} />);
    fireEvent.click(screen.getByRole("button", { name: /Model Tiers/ }));
    fireEvent.click(within(claudeGroup()).getByRole("button", { name: "200k" }));
    expect(within(claudeGroup()).getByRole("button", { name: "200k" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(claudeGroup(), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /Model Tiers/ }));
    expect(within(claudeGroup()).getByRole("button", { name: "200k" })).toHaveAttribute("aria-pressed", "false");
  });

  it("hides the site sub-label while the site default is still loading", () => {
    mockUsePlatformAutoCompact.mockImplementation(() => undefined);
    renderDialog();
    expect(within(claudeGroup()).queryByText(/site:/)).not.toBeInTheDocument();
    expect(within(claudeGroup()).queryByText("Claude's own")).not.toBeInTheDocument();
  });
});


describe("ModelTierSettings — Claude and Codex terminal rows match (task fae2ce4f)", () => {
  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue("opus");
    mockUsePlatformTerminalEffortDefault.mockReturnValue("medium");
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue({ model: "gpt-5.6-terra", effort: "medium" });
    mockUsePlatformAutoCompact.mockReset();
    mockUsePlatformAutoCompact.mockImplementation((agent: string) => (agent === "claude" ? 300_000 : null));
    vi.mocked(updateTerminalPreferences).mockClear();
  });

  const codexEffort = () => screen.getByRole("group", { name: "Codex starting effort" });

  it("gives the Claude Code and Codex tabs the same three rows in order", () => {
    renderDialog();
    const before = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    for (const [tab, agent] of [["Claude Code", "Claude"], ["Codex", "Codex"]] as const) {
      openTab(tab);
      expect(screen.getAllByText("Starting model")).toHaveLength(1);
      expect(screen.getAllByText("Starting effort")).toHaveLength(1);
      expect(screen.getAllByText("Memory limit")).toHaveLength(1);
      const model = screen.getByRole("combobox", { name: `${agent} starting model` });
      const effort = screen.getByRole("group", { name: `${agent} starting effort` });
      const memory = screen.getByRole("group", { name: `${agent} memory limit` });
      expect(before(model, effort)).toBe(true);
      expect(before(effort, memory)).toBe(true);
    }
  });

  it("both model lists lead with 'Default (site: ...)'", () => {
    renderDialog();
    expect(screen.getByRole("combobox", { name: "Claude starting model" })).toHaveTextContent("Default (site: Opus)");
    openTab("Codex");
    expect(screen.getByRole("combobox", { name: "Codex starting model" })).toHaveTextContent("Default (site: gpt-5.6-terra)");
  });

  it("Codex effort has a Default segment, pressed with the levels greyed and the site level shown, while the model is on Default", () => {
    renderDialog();
    openTab("Codex");
    const def = within(codexEffort()).getByRole("button", { name: /^Default/ });
    expect(def).toHaveAttribute("aria-pressed", "true");
    expect(def).toHaveTextContent("site: Medium");
    expect(def).not.toBeDisabled();
    const medium = within(codexEffort()).getByRole("button", { name: "Medium" });
    expect(medium).toBeDisabled();
    expect(medium).toHaveAttribute("aria-pressed", "true");
    expect(within(codexEffort()).getByRole("button", { name: "High" })).toBeDisabled();
    expect(screen.getByText(/Uses the site default: new Codex sessions start at Medium, with the site's model/)).toBeInTheDocument();
  });

  it("with no site pair the Codex Default says Standard tier", () => {
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue(null);
    renderDialog();
    openTab("Codex");
    expect(within(codexEffort()).getByRole("button", { name: /^Default/ })).toHaveTextContent("Standard tier");
    expect(screen.getByRole("combobox", { name: "Codex starting model" })).toHaveTextContent("Default (Standard tier: gpt-5.1-codex-mini)");
  });

  it("with a saved pair the levels are live; Default resets both and Save sends null for each", async () => {
    vi.mocked(updateTerminalPreferences).mockResolvedValue({
      agentAwareModelTierMap: null,
      terminalModel: null,
      terminalCodexModel: null,
      terminalCodexEffort: null,
      terminalAntigravityModel: null,
      terminalAntigravityEffort: null,
      terminalEffort: null,
      terminalAutoCompact: null,
      terminalCodexAutoCompact: null,
      terminalAutoAccept: false,
      terminalRemoteControl: false,
    });
    renderDialog({ terminalCodexModel: "gpt-6-astra", terminalCodexEffort: "high" });
    openTab("Codex");
    expect(within(codexEffort()).getByRole("button", { name: "High" })).toHaveAttribute("aria-pressed", "true");
    expect(within(codexEffort()).getByRole("button", { name: "High" })).not.toBeDisabled();
    expect(screen.getByText(/New Codex sessions start at High \(your setting\)\. Resumed sessions keep theirs/)).toBeInTheDocument();
    fireEvent.click(within(codexEffort()).getByRole("button", { name: /^Default/ }));
    expect(within(codexEffort()).getByRole("button", { name: "High" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ terminalCodexModel: null, terminalCodexEffort: null })
      )
    );
  });

  it("with 'My machine's default' every Codex effort segment is disabled", () => {
    renderDialog({ terminalCodexModel: MACHINE_DEFAULT_TERMINAL_MODEL, terminalCodexEffort: null });
    openTab("Codex");
    for (const b of within(codexEffort()).getAllByRole("button")) expect(b).toBeDisabled();
    expect(within(codexEffort()).getByRole("button", { name: /^Default/ })).toHaveTextContent("your machine");
    expect(screen.getByText("Your machine decides the Codex model and effort.")).toBeInTheDocument();
  });

  it("the Claude model help line uses the shared shape", () => {
    renderDialog();
    expect(
      screen.getByText(/Uses the site default: new Claude Code sessions start on Opus\. Resumed sessions keep their model\./)
    ).toBeInTheDocument();
  });
});


describe("ModelTierSettings — one tab per agent, and Antigravity (card 1187)", () => {
  const savedResult = {
    agentAwareModelTierMap: null,
    terminalModel: null,
    terminalCodexModel: null,
    terminalCodexEffort: null,
    terminalAntigravityModel: null,
    terminalAntigravityEffort: null,
    terminalEffort: null,
    terminalAutoCompact: null,
    terminalCodexAutoCompact: null,
    terminalAutoAccept: false,
    terminalRemoteControl: false,
  };

  beforeEach(() => {
    mockUsePlatformAgentAwareModelDefaults.mockReturnValue({ defaults: DEFAULT_AGENT_AWARE_DEFAULTS, isLoading: false });
    mockUsePlatformTerminalModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalCodexModelDefault.mockReturnValue(null);
    mockUsePlatformTerminalAntigravityModelDefault.mockReturnValue(null);
    mockUsePlatformAutoCompact.mockReset();
    mockUsePlatformAutoCompact.mockImplementation(() => null);
    vi.mocked(updateTerminalPreferences).mockReset();
    vi.mocked(updateTerminalPreferences).mockResolvedValue(savedResult);
    vi.mocked(setViewerTerminalPairsCache).mockClear();
  });

  const effort = () => screen.getByRole("group", { name: "Antigravity starting effort" });
  const save = () => screen.getByRole("button", { name: /^Save$/i });
  const pick = (combobox: string, option: RegExp | string) => {
    fireEvent.click(screen.getByRole("combobox", { name: combobox }));
    fireEvent.click(screen.getByRole("option", { name: option }));
  };

  it("has the three agents as tabs, with the switches under each", () => {
    renderDialog();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Claude Code", "Codex", "Antigravity"]);
    for (const tab of ["Claude Code", "Codex", "Antigravity"] as const) {
      openTab(tab);
      expect(screen.getByRole("switch", { name: "Start in auto mode" })).toBeInTheDocument();
      expect(screen.getByRole("switch", { name: "Start with Remote Control on" })).toBeInTheDocument();
    }
  });

  it("marks only the tab whose settings have changed, and never for a shared switch", () => {
    renderDialog();
    const dirtyTabs = () =>
      screen.getAllByRole("tab").filter((tab) => tab.querySelector('[title="Unsaved changes"]')).map((tab) => tab.textContent);
    fireEvent.click(screen.getByRole("switch", { name: "Start in auto mode" }));
    expect(dirtyTabs()).toEqual([]);
    openTab("Antigravity");
    pick("Antigravity starting model", "Gemini Neon");
    expect(dirtyTabs()).toEqual(["Antigravity"]);
  });

  it("offers the four Gemini models for a tier, with no custom entry", () => {
    renderDialog();
    openTab("Antigravity");
    fireEvent.click(screen.getByRole("combobox", { name: "Antigravity model — frontier" }));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Platform default (Gemini Neon)",
      "Gemini Neon",
      "Gemini Carbon",
      "Gemini Helium",
      "Gemini Hydrogen",
    ]);
  });

  it("disables X-High for Carbon, and saves a tier's model and effort", async () => {
    renderDialog();
    openTab("Antigravity");
    pick("Antigravity model — frontier", "Gemini Carbon");
    const strip = screen.getAllByRole("group", { name: "Antigravity reasoning effort" })[0];
    expect(within(strip).getByRole("button", { name: "X-High" })).toBeDisabled();
    expect(save()).toBeDisabled();
    fireEvent.click(within(strip).getByRole("button", { name: "High" }));
    fireEvent.click(save());
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          agentAwareModelTierMap: { frontier: { antigravity: { model: "gemini-4-carbon", effort: "high" } } },
        })
      )
    );
  });

  it("starts on the Standard tier until a model is picked, then saves the model and effort together", async () => {
    renderDialog();
    openTab("Antigravity");
    expect(screen.getByRole("combobox", { name: "Antigravity starting model" })).toHaveTextContent(
      "Default (Standard tier: Gemini Helium)"
    );
    expect(within(effort()).getByRole("button", { name: "Medium" })).toBeDisabled();
    pick("Antigravity starting model", "Gemini Neon");
    expect(within(effort()).getByRole("button", { name: "Medium" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/New Antigravity sessions start on Gemini Neon \(your setting\)/)).toBeInTheDocument();
    fireEvent.click(save());
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ terminalAntigravityModel: "gemini-4-neon", terminalAntigravityEffort: "medium" })
      )
    );
    await waitFor(() =>
      expect(setViewerTerminalPairsCache).toHaveBeenCalledWith({
        codex: { model: null, effort: null },
        antigravity: { model: null, effort: null },
      })
    );
  });

  it("uses the site's Antigravity default when one is set", () => {
    mockUsePlatformTerminalAntigravityModelDefault.mockReturnValue({ model: "gemini-4-neon", effort: "high" });
    renderDialog();
    openTab("Antigravity");
    expect(screen.getByRole("combobox", { name: "Antigravity starting model" })).toHaveTextContent("Default (site: Gemini Neon)");
    expect(within(effort()).getByRole("button", { name: /^Default/ })).toHaveTextContent("site: High");
  });

  it("warns that tiers won't apply from a Claude model, which keeps no effort for an Orchestrator", () => {
    renderDialog();
    openTab("Antigravity");
    expect(screen.queryByText(/Your workflow tiers won't apply/)).not.toBeInTheDocument();
    pick("Antigravity starting model", "Claude Opus 5.5");
    expect(screen.getByText(/Your workflow tiers won't apply in these sessions/)).toBeInTheDocument();
    pick("Antigravity starting model", "Orchestrator (Neon)");
    for (const level of ["Low", "Medium", "High", "X-High"]) {
      expect(within(effort()).getByRole("button", { name: level })).toBeDisabled();
    }
    expect(screen.getByText("Orchestrator (Neon) sets its own effort.")).toBeInTheDocument();
    expect(save()).not.toBeDisabled();
  });

  it("sends no effort with 'My machine's default'", async () => {
    renderDialog({ terminalAntigravityModel: "gemini-4-neon", terminalAntigravityEffort: "high" });
    openTab("Antigravity");
    pick("Antigravity starting model", "My machine's default");
    fireEvent.click(save());
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ terminalAntigravityModel: MACHINE_DEFAULT_TERMINAL_MODEL, terminalAntigravityEffort: null })
      )
    );
  });

  it("blocks Save for a stored pair Antigravity can't run", () => {
    renderDialog({ terminalAntigravityModel: "gemini-4-carbon", terminalAntigravityEffort: "xhigh" });
    fireEvent.click(screen.getByRole("switch", { name: "Start in auto mode" }));
    expect(save()).toBeDisabled();
    expect(screen.getByText("Fix the Antigravity starting model to enable Save.")).toBeInTheDocument();
    openTab("Antigravity");
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a valid Antigravity model and reasoning effort.");
  });

  it("keeps a change staged while another tab is open, and Reset to defaults clears every agent", async () => {
    renderDialog({ terminalAntigravityModel: "gemini-4-neon", terminalAntigravityEffort: "high" });
    openTab("Codex");
    fireEvent.click(screen.getByRole("button", { name: /Reset to defaults/i }));
    openTab("Antigravity");
    expect(screen.getByRole("combobox", { name: "Antigravity starting model" })).toHaveTextContent("Default (Standard tier");
    fireEvent.click(save());
    await waitFor(() =>
      expect(updateTerminalPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ terminalAntigravityModel: null, terminalAntigravityEffort: null })
      )
    );
  });
});
