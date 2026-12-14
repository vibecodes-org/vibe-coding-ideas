import { describe, it, expect } from "vitest";
import { generateConnectCode, hashConnectCode, looksLikeConnectCode } from "./codes";

describe("connect codes", () => {
  it("makes 43 URL-safe characters, never the same twice", () => {
    const a = generateConnectCode();
    expect(a).toHaveLength(43);
    expect(looksLikeConnectCode(a)).toBe(true);
    expect(generateConnectCode()).not.toBe(a);
  });
  it("stores only a hash that is not the code", () => {
    const a = generateConnectCode();
    expect(hashConnectCode(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashConnectCode(a)).not.toContain(a);
    expect(hashConnectCode(a)).toBe(hashConnectCode(a));
  });
  it("rejects odd shapes", () => {
    expect(looksLikeConnectCode("short")).toBe(false);
    expect(looksLikeConnectCode("a".repeat(43) + "!")).toBe(false);
    expect(looksLikeConnectCode("")).toBe(false);
  });
});
