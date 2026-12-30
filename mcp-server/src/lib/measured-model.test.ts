import { describe, it, expect } from "vitest";
import {
  modelFamily,
  mainMeasuredModel,
  mainMeasuredAntigravityId,
  antigravityMismatch,
  measuredModelMismatch,
  modelMismatchComment,
  modelMismatchNotice,
} from "./measured-model";
import type { StepUsage } from "../../../src/lib/step-cost/usage-schema";

const row = (model: string, out: number): StepUsage["models"][number] => ({
  model,
  calls: 1,
  input_tokens: 1,
  output_tokens: out,
  cache_read_tokens: 0,
  cache_write_5m_tokens: 0,
  cache_write_1h_tokens: 0,
});

describe("modelFamily", () => {
  it("strips claude- and the version", () => {
    expect(modelFamily("claude-opus-4-7")).toBe("opus");
    expect(modelFamily("claude-fable-5-2")).toBe("fable");
    expect(modelFamily("Sonnet")).toBe("sonnet");
    expect(modelFamily("claude-haiku-4-5-20251001")).toBe("haiku");
  });
  it("is null for unknown or empty", () => {
    expect(modelFamily("gpt-5")).toBeNull();
    expect(modelFamily(null)).toBeNull();
    expect(modelFamily("")).toBeNull();
  });
});

describe("mainMeasuredModel", () => {
  // Card 80284573: the session's own calls (often Opus) must not outvote the helper.
  const tagged = (model: string, out: number, helperOut: number) => ({ ...row(model, out), helper_output_tokens: helperOut });
  it("only the helper's output decides when rows carry it", () => {
    expect(
      mainMeasuredModel({ models: [tagged("claude-opus-4-7", 9000, 0), tagged("claude-sonnet-4-6", 1000, 1000)] })
    ).toBe("sonnet");
  });
  it("still flags a helper that really ran on the wrong model", () => {
    expect(
      mainMeasuredModel({ models: [tagged("claude-opus-4-7", 1000, 1000), tagged("claude-sonnet-4-6", 9000, 0)] })
    ).toBe("opus");
  });
  it("with no helper output (the session did the step) the session's own model decides", () => {
    expect(
      mainMeasuredModel({ models: [tagged("claude-opus-4-7", 9000, 0), tagged("claude-haiku-4-5", 100, 0)] })
    ).toBe("opus");
  });
  it("old lines without the tag keep the all-rows rule", () => {
    expect(mainMeasuredModel({ models: [row("claude-opus-4-7", 9000), row("claude-sonnet-4-6", 1000)] })).toBe("opus");
  });
  it("picks the model with the most output tokens", () => {
    expect(mainMeasuredModel({ models: [row("claude-opus-4-7", 9000), row("claude-sonnet-4-6", 500)] })).toBe("opus");
  });
  it("a small haiku share does not win", () => {
    expect(mainMeasuredModel({ models: [row("claude-haiku-4-5", 300), row("claude-sonnet-4-6", 4000)] })).toBe("sonnet");
  });
  it("adds versions of one family together", () => {
    expect(mainMeasuredModel({ models: [row("claude-opus-4-6", 600), row("claude-opus-4-7", 600), row("claude-sonnet-4-6", 1000)] })).toBe("opus");
  });
  it("ties go to the first listed", () => {
    expect(mainMeasuredModel({ models: [row("claude-sonnet-4-6", 100), row("claude-opus-4-7", 100)] })).toBe("sonnet");
  });
  it("is null with no rows or no recognised model", () => {
    expect(mainMeasuredModel(null)).toBeNull();
    expect(mainMeasuredModel({ models: [] })).toBeNull();
    expect(mainMeasuredModel({ models: [row("mystery", 10)] })).toBeNull();
  });
});

describe("measuredModelMismatch", () => {
  it("returns the asked family on a mismatch", () => {
    expect(measuredModelMismatch("opus", "sonnet", "haiku")).toBe("sonnet");
    // Callers pass the backup only when no asked-for model was saved, so with
    // a saved one these are flagged.
    expect(measuredModelMismatch("opus", "sonnet")).toBe("sonnet");
    expect(measuredModelMismatch("opus", "fable")).toBe("fable");
  });
  it("accepts the backup only when one is passed (no saved asked-for model)", () => {
    expect(measuredModelMismatch("opus", "sonnet", "opus")).toBeNull();
  });
  it("is null on a match, or when either side is unrecognised or missing", () => {
    expect(measuredModelMismatch("sonnet", "claude-sonnet-4-6")).toBeNull();
    expect(measuredModelMismatch(null, "sonnet")).toBeNull();
    expect(measuredModelMismatch("opus", "gpt-5")).toBeNull();
    expect(measuredModelMismatch("opus", null)).toBeNull();
  });
});

describe("wording", () => {
  it("uses the approved sentences", () => {
    expect(modelMismatchComment("opus", "sonnet")).toBe(
      "This step ran on opus, not sonnet as your settings ask. This session's helpers were loaded before the setting changed. Later steps will be told to use sonnet; if it happens again, restart or resume the session."
    );
    expect(modelMismatchNotice("opus", "sonnet")).toBe(
      "This step's helper ran on opus but your settings ask for sonnet. From now on spawn each helper with the model and effort the claim gives. If your Agent tool can't take them, tell the user: 'Your model setting changed after this session started. Restart or Resume the session to use it.'"
    );
  });
});

describe("mainMeasuredAntigravityId", () => {
  const helper = (model: string, out: number) => ({ ...row(model, out), helper_output_tokens: out });

  it("returns the exact id, effort included", () => {
    expect(mainMeasuredAntigravityId({ models: [row("gemini-4-neon-xhigh", 900)] })).toBe("gemini-4-neon-xhigh");
  });

  it("lets only the helpers' output decide when there is any", () => {
    expect(mainMeasuredAntigravityId({ models: [row("gemini-4-neon-high", 5000), helper("gemini-helium-medium", 200)] })).toBe(
      "gemini-helium-medium"
    );
  });

  it("ignores rows with no model recorded", () => {
    expect(mainMeasuredAntigravityId({ models: [row("unknown", 5000), row("gemini-helium-low", 10)] })).toBe("gemini-helium-low");
    expect(mainMeasuredAntigravityId({ models: [row("unknown", 5000)] })).toBeNull();
    expect(mainMeasuredAntigravityId(null)).toBeNull();
  });
});

describe("antigravityMismatch", () => {
  it("names both models and efforts the way the screens do", () => {
    expect(antigravityMismatch("gemini-helium-medium", "gemini-4-neon", "xhigh")).toEqual({
      comment:
        "This step ran on Gemini Helium (Medium), not Gemini Neon (X-High) as your settings ask. Later steps will be told to use the model your settings ask for; if it happens again, update the VibeCodes Mac app and restart the session.",
      notice:
        "This step's helper ran on Gemini Helium (Medium) but your settings ask for Gemini Neon (X-High). From now on, when you hand work to a board helper, pass the exact Model text the claim gives. If it still runs on another model, tell the user to update the VibeCodes Mac app and restart the session.",
    });
  });

  it("explains a session that is on a Claude model", () => {
    const result = antigravityMismatch("claude-opus-5-5-high", "gemini-4-neon", "high");
    expect(result?.comment).toBe(
      "This step ran on Claude Opus 5.5 (High), not Gemini Neon (High) as your settings ask. Antigravity can use your level settings only in a session that runs on a Gemini model; start the next session on one."
    );
    expect(result?.notice).toContain("Claude model");
  });

  it("says nothing when the id is the one asked for, or isn't known", () => {
    expect(antigravityMismatch("gemini-4-neon-high", "gemini-4-neon", "high")).toBeNull();
    expect(antigravityMismatch("gemini-helium-tiered-xhigh", "gemini-4-neon", "high")).toBeNull();
    expect(antigravityMismatch(null, "gemini-4-neon", "high")).toBeNull();
  });
});
