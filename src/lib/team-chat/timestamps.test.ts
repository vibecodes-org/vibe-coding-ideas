import { describe, it, expect } from "vitest";
import { isAtOrAfter, timestampMicros } from "./timestamps";

describe("timestamps", () => {
  it("keeps microseconds that a JS Date drops", () => {
    expect(timestampMicros("2026-12-15T21:11:15.470512+00:00") - timestampMicros("2026-12-15T21:11:15.470000+00:00")).toBe(512);
  });
  it("treats short and long fractions and zone spellings alike", () => {
    expect(timestampMicros("2026-12-15T21:11:15.47Z")).toBe(timestampMicros("2026-12-15T21:11:15.470000+00:00"));
    expect(timestampMicros("2026-12-15T21:11:15Z")).toBe(timestampMicros("2026-12-15T21:11:15.000000+00:00"));
  });
  it("compares to the microsecond", () => {
    expect(isAtOrAfter("2026-12-15T21:11:15.470100+00:00", "2026-12-15T21:11:15.470900+00:00")).toBe(false);
    expect(isAtOrAfter("2026-12-15T21:11:15.470900+00:00", "2026-12-15T21:11:15.470900+00:00")).toBe(true);
  });
});
