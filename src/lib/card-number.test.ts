import { describe, it, expect } from "vitest";
import {
  parseCardNumber,
  isExplicitCardNumber,
  formatCardNumber,
  matchesBoardSearch,
  findCardRefs,
  leadingCardNumber,
} from "./card-number";

describe("parseCardNumber", () => {
  it("accepts #42 and 42", () => {
    expect(parseCardNumber("#42")).toBe(42);
    expect(parseCardNumber("42")).toBe(42);
    expect(parseCardNumber("  #7 ")).toBe(7);
  });
  it("rejects bad input", () => {
    for (const s of ["#0", "0", "-1", "42a", "#", "", "  ", "1234567890", "##4"]) {
      expect(parseCardNumber(s)).toBeNull();
    }
    expect(parseCardNumber("9aabd771-1d44-4c1e-8f3a-123456789abc")).toBeNull();
    expect(parseCardNumber(null)).toBeNull();
  });
  it("tells explicit from plain", () => {
    expect(isExplicitCardNumber("#42")).toBe(true);
    expect(isExplicitCardNumber("42")).toBe(false);
    expect(isExplicitCardNumber("#x")).toBe(false);
  });
  it("formats", () => expect(formatCardNumber(5)).toBe("#5"));
});

describe("matchesBoardSearch", () => {
  const t = { title: "Fix login", description: "see 1095 here", task_number: 12 };
  it("#N matches number only and forces archived", () => {
    expect(matchesBoardSearch(t, "#12")).toEqual({ match: true, forceShowArchived: true });
    expect(matchesBoardSearch(t, "#1095")).toEqual({ match: false, forceShowArchived: false });
  });
  it("plain digits match number or text", () => {
    expect(matchesBoardSearch(t, "12").match).toBe(true);
    expect(matchesBoardSearch(t, "1095").match).toBe(true);
    expect(matchesBoardSearch(t, "12").forceShowArchived).toBe(false);
    expect(matchesBoardSearch(t, "99").match).toBe(false);
  });
  it("text searches as before", () => {
    expect(matchesBoardSearch(t, "LOGIN").match).toBe(true);
    expect(matchesBoardSearch(t, "nope").match).toBe(false);
  });
  it("empty matches everything", () => {
    expect(matchesBoardSearch(t, "").match).toBe(true);
  });
});

describe("findCardRefs", () => {
  it("finds plain refs", () => {
    expect(findCardRefs("Start on #42 and #7.").map((r) => r.number)).toEqual([42, 7]);
  });
  it("skips GitHub-style refs", () => {
    expect(findCardRefs("Merged PR #509 and pull request #3, issue #4")).toEqual([]);
    expect(findCardRefs("PR #509 fixes #42").map((r) => r.number)).toEqual([42]);
  });
  it("skips refs inside words and entities", () => {
    expect(findCardRefs("color#12 &#39; a/#5")).toEqual([]);
  });
  it("skips #0 and hex-like", () => {
    expect(findCardRefs("#0 #123abc")).toEqual([]);
  });
});

describe("leadingCardNumber", () => {
  it("reads the number a stored title starts with", () => {
    expect(leadingCardNumber("#42 Fix it")).toBe(42);
    expect(leadingCardNumber("Fix it")).toBeUndefined();
    expect(leadingCardNumber("#0 x")).toBeUndefined();
    expect(leadingCardNumber(null)).toBeUndefined();
  });
});
