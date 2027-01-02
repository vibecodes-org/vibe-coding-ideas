import { describe, it, expect } from "vitest";
import { MAX_AUTO_RETRIES, autoRetryDelayMs, autoRetryLine } from "./rate-limit-wait";

describe("autoRetryDelayMs", () => {
  it("waits as long as the server asked", () => {
    expect(autoRetryDelayMs(245, 0)).toBe(245_000);
  });

  it("waits a minute when the server didn't say, and never nothing or for ages", () => {
    for (const missing of [undefined, null, "60", NaN, Infinity]) expect(autoRetryDelayMs(missing, 0)).toBe(60_000);
    expect(autoRetryDelayMs(0, 0)).toBe(1_000);
    expect(autoRetryDelayMs(-5, 0)).toBe(1_000);
    expect(autoRetryDelayMs(86_400, 0)).toBe(360_000);
  });

  it("stops after the last automatic try", () => {
    expect(autoRetryDelayMs(10, MAX_AUTO_RETRIES - 1)).toBe(10_000);
    expect(autoRetryDelayMs(10, MAX_AUTO_RETRIES)).toBeNull();
  });
});

describe("autoRetryLine", () => {
  it.each([
    [241_000, "It will try again by itself in about 5 minutes."],
    [60_000, "It will try again by itself in about 1 minute."],
    [59_000, "It will try again by itself in 59 seconds."],
    [400, "It will try again by itself in 1 second."],
    [0, "Trying again now."],
    [-9_000, "Trying again now."],
  ])("%d ms left: %s", (left, line) => {
    expect(autoRetryLine(1_000_000 + left, 1_000_000)).toBe(line);
  });

  it("says so once it has stopped", () => {
    expect(autoRetryLine(null, 0)).toBe("It won't try again by itself. Press Try again when you're ready.");
  });
});
