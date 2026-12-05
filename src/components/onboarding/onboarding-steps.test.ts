import { describe, it, expect } from "vitest";
import { TOTAL_STEPS, indicatorIndex, creatingElapsedText, kitIdToApply } from "./onboarding-steps";

describe("onboarding step counter", () => {
  it("has 5 counted steps", () => {
    expect(TOTAL_STEPS).toBe(5);
  });

  it("maps Welcome and Profile to their own indicator slots", () => {
    expect(indicatorIndex(0)).toBe(0); // Welcome
    expect(indicatorIndex(1)).toBe(1); // Profile
  });

  it("treats the Project form, creating, and board-ready recap as one counted step", () => {
    // internal step 2 (form/creating) and step 3 (board-ready recap) both map to Project
    expect(indicatorIndex(2)).toBe(2);
    expect(indicatorIndex(3)).toBe(2);
  });

  it("maps Connect and Done to the final two slots", () => {
    expect(indicatorIndex(4)).toBe(3); // Connect Claude Code
    expect(indicatorIndex(5)).toBe(4); // Done
  });

  it("never returns an index outside the counted range", () => {
    for (let step = 0; step <= 5; step++) {
      const idx = indicatorIndex(step);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(TOTAL_STEPS);
    }
  });

  it("falls back to the first slot for unexpected values", () => {
    expect(indicatorIndex(-1)).toBe(0);
    expect(indicatorIndex(99)).toBe(0);
  });
});

describe("creating-your-project wait text", () => {
  it("shows the elapsed time", () => {
    expect(creatingElapsedText(12)).toContain("12s elapsed");
  });

  it("does not claim the work runs in the background", () => {
    const text = creatingElapsedText(30).toLowerCase();
    expect(text).not.toContain("background");
    expect(text).not.toContain("hang tight");
  });
});

describe("kitIdToApply", () => {
  it("returns undefined when Custom is picked, so no Custom kit is recorded", () => {
    expect(kitIdToApply({ id: "k1", name: "Custom" })).toBeUndefined();
  });
  it("returns undefined when nothing is picked", () => {
    expect(kitIdToApply(null)).toBeUndefined();
  });
  it("returns the id of a real kit", () => {
    expect(kitIdToApply({ id: "k2", name: "Web Application" })).toBe("k2");
  });
});
