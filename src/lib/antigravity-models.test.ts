import { describe, it, expect } from "vitest";
import {
  KNOWN_ANTIGRAVITY_MODELS,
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
