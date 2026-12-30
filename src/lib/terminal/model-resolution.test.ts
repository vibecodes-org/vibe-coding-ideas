import { describe, it, expect } from "vitest";
import {
  MACHINE_DEFAULT_TERMINAL_MODEL,
  KNOWN_TERMINAL_MODEL_ALIASES,
  isKnownTerminalModelAlias,
  validateTerminalModelValue,
  resolveEffectiveTerminalModel,
  resolveEffectiveTerminalCodexModel,
  resolveEffectiveTerminalAntigravityModelWithSource,
  resolveEffectiveTerminalCodexModelWithSource,
  resolveTerminalModelSource,
  terminalLaunchModelLine,
  terminalDialogModelLine,
  capitalizeTerminalModelName,
} from "./model-resolution";

describe("isKnownTerminalModelAlias", () => {
  it("recognises all 4 known aliases", () => {
    for (const alias of KNOWN_TERMINAL_MODEL_ALIASES) {
      expect(isKnownTerminalModelAlias(alias)).toBe(true);
    }
  });

  it("rejects an unknown/custom value", () => {
    expect(isKnownTerminalModelAlias("claude-opus-5-20260101")).toBe(false);
    expect(isKnownTerminalModelAlias("Opus")).toBe(false); // case-sensitive — stored values are lowercase aliases
  });
});

describe("validateTerminalModelValue (AC-12)", () => {
  it("accepts known aliases and plausible custom ids", () => {
    expect(validateTerminalModelValue("opus")).toEqual({ ok: true });
    expect(validateTerminalModelValue("claude-opus-5-20260101")).toEqual({ ok: true });
    expect(validateTerminalModelValue("opus-5.5")).toEqual({ ok: true });
  });

  it("rejects an empty or whitespace-only value", () => {
    expect(validateTerminalModelValue("").ok).toBe(false);
    expect(validateTerminalModelValue("   ").ok).toBe(false);
  });

  it("rejects a value containing whitespace anywhere", () => {
    const result = validateTerminalModelValue("opus 5!");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/space/i);
  });

  it("rejects values containing shell metacharacters", () => {
    for (const bad of ["opus;rm", "opus$(x)", "opus`x`", "opus|x", "opus&x", "opus<x>", "opus\"x", "opus'x", "opus\\x"]) {
      const result = validateTerminalModelValue(bad);
      expect(result.ok, `expected "${bad}" to be rejected`).toBe(false);
    }
  });

  it("never rejects the machine-default sentinel itself (no spaces/metacharacters)", () => {
    expect(validateTerminalModelValue(MACHINE_DEFAULT_TERMINAL_MODEL)).toEqual({ ok: true });
  });

  it("rejects a value over the 100-char cap (QA Bug 1 — overflowed the deep link's 2048-char cap)", () => {
    const result = validateTerminalModelValue("a".repeat(101));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/100 characters/i);
  });

  it("boundary: exactly 100 chars passes, 101 fails", () => {
    expect(validateTerminalModelValue("a".repeat(100))).toEqual({ ok: true });
    expect(validateTerminalModelValue("a".repeat(101)).ok).toBe(false);
  });
});

describe("resolveEffectiveTerminalModel (AC-7 — every branch)", () => {
  it("user override set -> user override wins over the platform default", () => {
    expect(resolveEffectiveTerminalModel({ userValue: "sonnet", platformValue: "opus" })).toBe("sonnet");
  });

  it("user set to the machine-default sentinel -> omit, even when a platform default is set (AC-5 beats AC-1/3)", () => {
    expect(
      resolveEffectiveTerminalModel({ userValue: MACHINE_DEFAULT_TERMINAL_MODEL, platformValue: "opus" })
    ).toBeUndefined();
  });

  it("user unset (null), platform set -> platform default (AC-6)", () => {
    expect(resolveEffectiveTerminalModel({ userValue: null, platformValue: "opus" })).toBe("opus");
  });

  it("user unset (undefined), platform set -> platform default", () => {
    expect(resolveEffectiveTerminalModel({ userValue: undefined, platformValue: "opus" })).toBe("opus");
  });

  it("user unset, platform ALSO unset -> omit entirely, no seed (binding approval-gate note)", () => {
    expect(resolveEffectiveTerminalModel({ userValue: null, platformValue: null })).toBeUndefined();
    expect(resolveEffectiveTerminalModel({ userValue: undefined, platformValue: undefined })).toBeUndefined();
  });

  it("user override empty string is treated as unset, never spawns --model ''", () => {
    expect(resolveEffectiveTerminalModel({ userValue: "", platformValue: "opus" })).toBe("opus");
    expect(resolveEffectiveTerminalModel({ userValue: "", platformValue: null })).toBeUndefined();
  });
});

describe("resolveEffectiveTerminalCodexModel", () => {
  const fallbackPair = { model: "gpt-6.1-terra", effort: "medium" };
  const validModel = (value: string) => value.startsWith("gpt-");
  const validEffort = (value: string) => ["low", "medium", "high"].includes(value);

  it("uses a complete valid user pair without mixing sources", () => {
    expect(resolveEffectiveTerminalCodexModel({
      userModel: "gpt-6-astra", userEffort: "high",
      platformPair: fallbackPair, fallbackPair, isValidModel: validModel, isValidEffort: validEffort,
    })).toEqual({ model: "gpt-6-astra", effort: "high" });
  });

  it("omits both values for the explicit machine-default opt-out", () => {
    expect(resolveEffectiveTerminalCodexModel({
      userModel: MACHINE_DEFAULT_TERMINAL_MODEL, userEffort: null,
      platformPair: fallbackPair, fallbackPair, isValidModel: validModel, isValidEffort: validEffort,
    })).toBeUndefined();
  });

  it("falls through malformed or incomplete user input to the complete platform pair", () => {
    expect(resolveEffectiveTerminalCodexModel({
      userModel: "gpt-6-astra", userEffort: null,
      platformPair: { model: "gpt-6.2-sol", effort: "high" }, fallbackPair,
      isValidModel: validModel, isValidEffort: validEffort,
    })).toEqual({ model: "gpt-6.2-sol", effort: "high" });
  });

  it("uses the FR-4 Standard fallback when the platform pair is malformed", () => {
    expect(resolveEffectiveTerminalCodexModel({
      userModel: null, userEffort: null,
      platformPair: { model: "broken", effort: "high" }, fallbackPair,
      isValidModel: validModel, isValidEffort: validEffort,
    })).toEqual(fallbackPair);
  });

  it("reports the source that actually supplied the complete pair", () => {
    expect(resolveEffectiveTerminalCodexModelWithSource({
      userModel: "gpt-6-astra", userEffort: "high", platformPair: fallbackPair, fallbackPair,
      isValidModel: validModel, isValidEffort: validEffort,
    })).toEqual({ pair: { model: "gpt-6-astra", effort: "high" }, source: "user" });
    expect(resolveEffectiveTerminalCodexModelWithSource({
      userModel: null, userEffort: null, platformPair: { model: "broken", effort: "high" }, fallbackPair,
      isValidModel: validModel, isValidEffort: validEffort,
    })).toEqual({ pair: fallbackPair, source: "fallback" });
  });
});

describe("resolveEffectiveTerminalAntigravityModel", () => {
  const platform = { model: "gemini-4-carbon", effort: "high" };
  const fallback = { model: "gemini-helium", effort: "medium" };
  const resolve = (userModel: string | null, userEffort: string | null, platformPair: typeof platform | { model: string; effort: string | null } | null = platform) =>
    resolveEffectiveTerminalAntigravityModelWithSource({ userModel, userEffort, platformPair, fallbackPair: fallback });

  it("uses the person's own pair, then the site's, then the Standard level's", () => {
    expect(resolve("gemini-4-neon", "xhigh")).toEqual({ pair: { model: "gemini-4-neon", effort: "xhigh" }, source: "user" });
    expect(resolve(null, null)).toEqual({ pair: platform, source: "platform" });
    expect(resolve(null, null, null)).toEqual({ pair: fallback, source: "fallback" });
  });

  it("sends nothing when the person picked their machine's default", () => {
    expect(resolve(MACHINE_DEFAULT_TERMINAL_MODEL, null)).toEqual({ pair: undefined, source: "machine" });
  });

  it("keeps a model that sets its own effort without one", () => {
    expect(resolve("gemini-pro-orchestrator", null)).toEqual({
      pair: { model: "gemini-pro-orchestrator", effort: null },
      source: "user",
    });
  });

  it("treats a bad or half-saved pair as not set", () => {
    expect(resolve("gemini-4-carbon", "xhigh").source).toBe("platform");
    expect(resolve("gemini-4-neon", null).source).toBe("platform");
    expect(resolve("-oops", "high").source).toBe("platform");
    expect(resolve(null, null, { model: "gemini-4-neon", effort: null }).source).toBe("fallback");
  });
});

describe("resolveTerminalModelSource", () => {
  it("reports 'user' when the user's own override applies", () => {
    expect(resolveTerminalModelSource({ userValue: "sonnet", platformValue: "opus" })).toBe("user");
  });

  it("reports 'machine' for the machine-default sentinel", () => {
    expect(resolveTerminalModelSource({ userValue: MACHINE_DEFAULT_TERMINAL_MODEL, platformValue: "opus" })).toBe(
      "machine"
    );
  });

  it("reports 'platform' when the user has no override", () => {
    expect(resolveTerminalModelSource({ userValue: null, platformValue: "opus" })).toBe("platform");
    expect(resolveTerminalModelSource({ userValue: null, platformValue: null })).toBe("platform");
  });
});

describe("terminalLaunchModelLine (design §4.2/§4.3)", () => {
  it("names the model and source when a platform default applies", () => {
    expect(terminalLaunchModelLine("opus", "platform")).toBe("New sessions start on Opus · platform default.");
  });

  it("names the model and 'your setting' when a user override applies", () => {
    expect(terminalLaunchModelLine("sonnet", "user")).toBe("New sessions start on Sonnet · your setting.");
  });

  it("describes the machine-default case without naming a model", () => {
    expect(terminalLaunchModelLine(undefined, "machine")).toBe("New sessions use your machine's default model.");
  });

  it("returns null when nothing would be passed at all (both unset) — omit the line entirely", () => {
    expect(terminalLaunchModelLine(undefined, "platform")).toBeNull();
  });
});

describe("terminalDialogModelLine (design §4.3, Design Review note 2 — terser copy)", () => {
  it("uses the terser 'Starts on <Model> · <source>' format", () => {
    expect(terminalDialogModelLine("sonnet", "user")).toBe("Starts on Sonnet · your setting.");
    expect(terminalDialogModelLine("opus", "platform")).toBe("Starts on Opus · platform default.");
  });

  it("describes the machine-default case without naming a model", () => {
    expect(terminalDialogModelLine(undefined, "machine")).toBe("Starts on your machine's default model.");
  });

  it("returns null when nothing would be passed at all", () => {
    expect(terminalDialogModelLine(undefined, "platform")).toBeNull();
  });
});

describe("launch lines with a resolved Claude effort (task 18a37612)", () => {
  it("chooser line appends the effort to each shape", () => {
    expect(terminalLaunchModelLine("opus", "user", "high")).toBe("New sessions start on Opus · your setting · High effort.");
    expect(terminalLaunchModelLine("opus", "platform", "xhigh")).toBe("New sessions start on Opus · platform default · X-High effort.");
    expect(terminalLaunchModelLine(undefined, "machine", "max")).toBe("New sessions use your machine's default model · Max effort.");
    expect(terminalLaunchModelLine(undefined, "platform", "low")).toBe("New sessions start at Low effort.");
  });

  it("dialog line appends the effort to each shape", () => {
    expect(terminalDialogModelLine("opus", "user", "high")).toBe("Starts on Opus · your setting · High effort.");
    expect(terminalDialogModelLine(undefined, "machine", "medium")).toBe("Starts on your machine's default model · Medium effort.");
    expect(terminalDialogModelLine(undefined, "platform", "high")).toBe("Starts at High effort.");
  });

  it("is byte-identical to today with no (or an invalid) effort", () => {
    for (const effort of [undefined, "", "minimal", "ultracode"]) {
      expect(terminalLaunchModelLine("opus", "user", effort)).toBe("New sessions start on Opus · your setting.");
      expect(terminalLaunchModelLine(undefined, "machine", effort)).toBe("New sessions use your machine's default model.");
      expect(terminalLaunchModelLine(undefined, "platform", effort)).toBeNull();
      expect(terminalDialogModelLine("opus", "platform", effort)).toBe("Starts on Opus · platform default.");
      expect(terminalDialogModelLine(undefined, "platform", effort)).toBeNull();
    }
  });
});

describe("capitalizeTerminalModelName", () => {
  it("capitalises the first letter only", () => {
    expect(capitalizeTerminalModelName("sonnet")).toBe("Sonnet");
    expect(capitalizeTerminalModelName("claude-opus-5")).toBe("Claude-opus-5");
  });

  it("swaps a retiring Codex model for its successor from every source, keeping effort", () => {
    const validModel = (v: string) => v.startsWith("gpt-");
    const validEffort = (v: string) => ["low", "medium", "high"].includes(v);
    const fallbackPair = { model: "gpt-6.1-terra", effort: "medium" };
    const base = { isValidModel: validModel, isValidEffort: validEffort, fallbackPair };
    expect(resolveEffectiveTerminalCodexModelWithSource({
      ...base, userModel: "gpt-5.6-terra", userEffort: "high", platformPair: fallbackPair,
    })).toEqual({ pair: { model: "gpt-6.1-terra", effort: "high" }, source: "user" });
    expect(resolveEffectiveTerminalCodexModelWithSource({
      ...base, userModel: null, userEffort: null, platformPair: { model: "gpt-5.6-sol", effort: "low" },
    })).toEqual({ pair: { model: "gpt-6.2-sol", effort: "low" }, source: "platform" });
    expect(resolveEffectiveTerminalCodexModelWithSource({
      ...base, userModel: null, userEffort: null, platformPair: null,
      fallbackPair: { model: "gpt-5.6-terra", effort: "medium" },
    })).toEqual({ pair: { model: "gpt-6.1-terra", effort: "medium" }, source: "fallback" });
  });
});
