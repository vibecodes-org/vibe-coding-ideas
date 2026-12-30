import { describe, it, expect, vi } from "vitest";
import {
  ANTIGRAVITY_TIER_MODELS,
  KNOWN_ANTIGRAVITY_MODELS,
  antigravityEffortWithin,
  antigravityHandOffName,
  antigravityModelId,
  antigravityIdLabel,
  parseAntigravityModelId,
  antigravityEffortsFor,
  antigravityModelLabel,
  isKnownAntigravityModel,
  nextAntigravityEffort,
  validateAntigravityModelValue,
  validateAntigravityPair,
} from "./antigravity-models";

describe("Antigravity model list", () => {
  it("lists the models `agy models` offers, each once", () => {
    expect(KNOWN_ANTIGRAVITY_MODELS.map((m) => m.value)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-helium",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
  });

  it.each([
    ["gemini-4-neon", ["low", "medium", "high", "xhigh"]],
    ["gemini-helium", ["low", "medium", "high", "xhigh"]],
    ["gemini-4-hydrogen", ["low", "medium", "high", "xhigh"]],
    ["gemini-4-carbon", ["low", "medium", "high"]],
    ["claude-opus-5-5", ["low", "medium", "high"]],
    ["claude-sonnet-5-5", ["low", "medium", "high"]],
    ["gemini-pro-orchestrator-neon", []],
    ["gemini-pro-orchestrator", []],
  ])("knows the effort levels of %s", (model, levels) => {
    expect(antigravityEffortsFor(model)).toEqual(levels);
  });

  it("names a model for people, and shows an unknown one as typed", () => {
    expect(antigravityModelLabel("gemini-pro-orchestrator")).toBe("Orchestrator (Carbon)");
    expect(antigravityModelLabel("something-new")).toBe("something-new");
    expect(isKnownAntigravityModel("something-new")).toBe(false);
  });
});

describe("validateAntigravityModelValue", () => {
  it.each(["", "   ", "two words", "a;rm", "$(x)", "`x`", "-".repeat(101)])("refuses %j", (value) => {
    expect(validateAntigravityModelValue(value).ok).toBe(false);
  });

  it("accepts a well formed name it doesn't know", () => {
    expect(validateAntigravityModelValue("gemini-5-flash")).toEqual({ ok: true });
  });

  it("refuses a name that would be read as an option", () => {
    expect(validateAntigravityModelValue("--dangerously-skip-permissions").ok).toBe(false);
  });
});

describe("validateAntigravityPair", () => {
  it("needs an effort for a model that has levels", () => {
    expect(validateAntigravityPair("gemini-4-neon", null).ok).toBe(false);
    expect(validateAntigravityPair("gemini-4-neon", "xhigh")).toEqual({ ok: true });
  });

  it("refuses a level the model doesn't have", () => {
    expect(validateAntigravityPair("gemini-4-carbon", "xhigh")).toEqual({
      ok: false,
      reason: "Gemini Carbon has no X-High.",
    });
  });

  it("refuses an effort on an Orchestrator, and accepts it without one", () => {
    expect(validateAntigravityPair("gemini-pro-orchestrator", "high").ok).toBe(false);
    expect(validateAntigravityPair("gemini-pro-orchestrator", null)).toEqual({ ok: true });
  });

  it("refuses a level that isn't an Antigravity level", () => {
    expect(validateAntigravityPair("gemini-4-neon", "max").ok).toBe(false);
    expect(validateAntigravityPair("gemini-4-neon", "minimal").ok).toBe(false);
  });
});

describe("nextAntigravityEffort", () => {
  it("keeps the level already chosen when the new model has it", () => {
    expect(nextAntigravityEffort("gemini-4-neon", "low", "high")).toBe("low");
  });

  it("drops X-High to High on a model with three levels", () => {
    expect(nextAntigravityEffort("gemini-4-carbon", "xhigh", null)).toBe("high");
    expect(nextAntigravityEffort("gemini-4-carbon", null, "xhigh")).toBe("high");
  });

  it("starts from the site's level, else Medium", () => {
    expect(nextAntigravityEffort("gemini-4-neon", null, "xhigh")).toBe("xhigh");
    expect(nextAntigravityEffort("gemini-4-neon", null, null)).toBe("medium");
  });

  it("chooses nothing for an Orchestrator", () => {
    expect(nextAntigravityEffort("gemini-pro-orchestrator", "high", "high")).toBeNull();
  });
});

describe("Antigravity helper hand-off", () => {
  it("offers only the four Gemini models for workflow levels", () => {
    expect(ANTIGRAVITY_TIER_MODELS).toEqual(["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-4-hydrogen"]);
  });

  it("writes the exact name Antigravity accepts (XHigh, not X-High)", () => {
    expect(antigravityHandOffName("gemini-4-neon", "xhigh")).toBe("Gemini Neon (XHigh)");
    expect(antigravityHandOffName("gemini-helium", "medium")).toBe("Gemini Helium (Medium)");
    expect(antigravityHandOffName("gemini-4-hydrogen", "low")).toBe("Gemini Hydrogen (Low)");
    expect(antigravityHandOffName("gemini-4-carbon", "high")).toBe("Gemini Carbon (High)");
  });

  it("gives the id Antigravity records, effort included", () => {
    expect(antigravityModelId("gemini-4-neon", "xhigh")).toBe("gemini-4-neon-xhigh");
    expect(antigravityModelId("gemini-helium", "medium")).toBe("gemini-helium-medium");
    expect(antigravityModelId("gemini-4-hydrogen", "low")).toBe("gemini-4-hydrogen-low");
  });

  it("lowers an effort the model doesn't have", () => {
    expect(antigravityEffortWithin("gemini-4-carbon", "xhigh")).toBe("high");
    expect(antigravityEffortWithin("gemini-4-neon", "xhigh")).toBe("xhigh");
    expect(antigravityEffortWithin("gemini-4-carbon", "low")).toBe("low");
  });
});

describe("the recorded Antigravity id", () => {
  it("splits a known model from its effort", () => {
    expect(parseAntigravityModelId("gemini-4-neon-xhigh")).toEqual({ model: "gemini-4-neon", effort: "xhigh" });
    expect(parseAntigravityModelId("gemini-helium-medium")).toEqual({ model: "gemini-helium", effort: "medium" });
    expect(parseAntigravityModelId("claude-opus-5-5-high")).toEqual({ model: "claude-opus-5-5", effort: "high" });
  });

  it("doesn't guess at an id it doesn't know", () => {
    // What Antigravity recorded for its old level words, and a bare model name.
    expect(parseAntigravityModelId("gemini-helium-tiered-xhigh")).toBeNull();
    expect(parseAntigravityModelId("gemini-3.5-flash-lite")).toBeNull();
    expect(parseAntigravityModelId("gemini-4-neon")).toBeNull();
    // An effort the model doesn't offer.
    expect(parseAntigravityModelId("gemini-4-carbon-xhigh")).toBeNull();
  });

  it("names an id the way the screens do", () => {
    expect(antigravityIdLabel("gemini-4-neon-xhigh")).toBe("Gemini Neon (X-High)");
    expect(antigravityIdLabel("gemini-4-neon")).toBe("Gemini Neon");
    expect(antigravityIdLabel("gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
  });
});

// Loading this module first once left the shared effort table with no
// Antigravity entry: it imported a module that imported that table, which
// imported this one back before it had finished.
describe("import order", () => {
  it("leaves the shared effort table whole when this module is loaded first", async () => {
    vi.resetModules();
    await import("@/lib/antigravity-models");
    const { EFFORT_LEVELS_BY_AGENT } = await import("@/lib/platform-model-defaults");
    expect(EFFORT_LEVELS_BY_AGENT.antigravity).toEqual(["low", "medium", "high", "xhigh"]);
  });
});
