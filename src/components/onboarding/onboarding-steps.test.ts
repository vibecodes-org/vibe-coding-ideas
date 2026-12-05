import { describe, it, expect } from "vitest";
import { TOTAL_STEPS, indicatorIndex, kitIdToApply } from "./onboarding-steps";

describe("onboarding step counter", () => {
  it("has 3 counted steps", () => {
    expect(TOTAL_STEPS).toBe(3);
  });

  it("maps Welcome, Profile and Project to their own indicator slots", () => {
    expect(indicatorIndex(0)).toBe(0); // Welcome
    expect(indicatorIndex(1)).toBe(1); // Profile
    expect(indicatorIndex(2)).toBe(2); // Project (form / creating)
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
