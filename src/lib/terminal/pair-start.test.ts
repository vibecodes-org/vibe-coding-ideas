import { describe, expect, it } from "vitest";
import { MACHINE_DEFAULT_TERMINAL_MODEL } from "./model-resolution";
import { resolveTerminalPairStarts, terminalPairModelLine } from "./pair-start";

const base = {
  viewer: {
    codex: { model: null, effort: null },
    antigravity: { model: null, effort: null },
  },
  platformCodex: null,
  platformAntigravity: null,
  standard: {
    codex: { model: "gpt-6.1-terra", effort: "medium" },
    antigravity: { model: "gemini-helium", effort: "medium" },
  },
};

describe("resolveTerminalPairStarts (card 1187)", () => {
  it("uses the Standard tier, labelled the platform default, when nothing else is set", () => {
    const starts = resolveTerminalPairStarts(base);
    expect(terminalPairModelLine(starts.codex, "chooser")).toBe(
      "New sessions start on gpt-6.1-terra · platform default · Medium effort.",
    );
    expect(terminalPairModelLine(starts.antigravity, "chooser")).toBe(
      "New sessions start on Gemini Helium · platform default · Medium effort.",
    );
  });

  it("the person's own pair wins over the site's", () => {
    const starts = resolveTerminalPairStarts({
      ...base,
      viewer: { ...base.viewer, antigravity: { model: "gemini-4-neon", effort: "xhigh" } },
      platformAntigravity: { model: "gemini-4-carbon", effort: "high" },
    });
    expect(terminalPairModelLine(starts.antigravity, "chooser")).toBe(
      "New sessions start on Gemini Neon · your setting · X-High effort.",
    );
    expect(terminalPairModelLine(starts.antigravity, "dialog")).toBe(
      "Starts on Gemini Neon · your setting · X-High effort.",
    );
  });

  it("says the machine decides when the person chose that", () => {
    const starts = resolveTerminalPairStarts({
      ...base,
      viewer: { ...base.viewer, codex: { model: MACHINE_DEFAULT_TERMINAL_MODEL, effort: null } },
    });
    expect(terminalPairModelLine(starts.codex, "chooser")).toBe("New sessions use your machine's default model.");
    expect(terminalPairModelLine(starts.codex, "dialog")).toBe("Starts on your machine's default model.");
  });

  it("names a model that sets its own effort without one", () => {
    const starts = resolveTerminalPairStarts({
      ...base,
      viewer: { ...base.viewer, antigravity: { model: "gemini-pro-orchestrator-neon", effort: null } },
    });
    expect(terminalPairModelLine(starts.antigravity, "chooser")).toMatch(/^New sessions start on [^·]+ · your setting\.$/);
  });
});
