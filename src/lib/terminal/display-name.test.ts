import { describe, it, expect } from "vitest";
import {
  AUTO_NAME_MAX_CODE_POINTS,
  DISPLAY_NAME_MAX_CODE_POINTS,
  cleanAutoName,
  codePointLength,
  clampToCodePoints,
  normalizeDisplayNameInput,
} from "./display-name";

describe("codePointLength", () => {
  it("counts plain ASCII the same as .length", () => {
    expect(codePointLength("Auth spike")).toBe(10);
  });

  it("counts an astral-plane emoji as ONE code point, unlike .length (which sees 2 UTF-16 units)", () => {
    expect("🚀".length).toBe(2);
    expect(codePointLength("🚀")).toBe(1);
  });

  it("counts a mixed emoji + text name correctly", () => {
    expect(codePointLength("🚀 Ship the launch page")).toBe(22);
  });
});

describe("clampToCodePoints", () => {
  it("leaves a value at or under the limit untouched", () => {
    expect(clampToCodePoints("Auth spike", 100)).toBe("Auth spike");
  });

  it("clamps a plain-ASCII value over the limit", () => {
    const value = "a".repeat(150);
    expect(clampToCodePoints(value, 100)).toBe("a".repeat(100));
  });

  it("never splits a surrogate pair — clamping by code point, not UTF-16 unit", () => {
    // 60 emoji = 120 UTF-16 units but only 60 code points; clamping to 50
    // code points must yield exactly 50 whole emoji, never a half-emoji.
    const value = "🚀".repeat(60);
    const clamped = clampToCodePoints(value, 50);
    expect(codePointLength(clamped)).toBe(50);
    expect(clamped).toBe("🚀".repeat(50));
  });

  it("defaults to DISPLAY_NAME_MAX_CODE_POINTS when no max is given", () => {
    const value = "a".repeat(150);
    expect(clampToCodePoints(value)).toBe("a".repeat(DISPLAY_NAME_MAX_CODE_POINTS));
  });
});

describe("normalizeDisplayNameInput", () => {
  it("trims surrounding whitespace", () => {
    expect(normalizeDisplayNameInput("  Auth spike  ")).toBe("Auth spike");
  });

  it("turns an empty string into null — the clear-back-to-auto-name signal", () => {
    expect(normalizeDisplayNameInput("")).toBeNull();
  });

  it("turns a whitespace-only string into null, never an empty string", () => {
    expect(normalizeDisplayNameInput("   \n\t  ")).toBeNull();
  });

  it("clamps an over-limit value to the code-point limit after trimming", () => {
    const value = `  ${"a".repeat(150)}  `;
    const result = normalizeDisplayNameInput(value);
    expect(result).toHaveLength(DISPLAY_NAME_MAX_CODE_POINTS);
    expect(result).toBe("a".repeat(DISPLAY_NAME_MAX_CODE_POINTS));
  });

  it("clamps emoji-heavy input by code points, not UTF-16 units", () => {
    const value = "🚀".repeat(120);
    const result = normalizeDisplayNameInput(value);
    expect(result).not.toBeNull();
    expect(codePointLength(result as string)).toBe(DISPLAY_NAME_MAX_CODE_POINTS);
  });
});

describe("cleanAutoName (the name a session gives itself)", () => {
  it("keeps an ordinary name, trimmed, with single spaces", () => {
    expect(cleanAutoName("  List   sharing ")).toBe("List sharing");
  });

  it("turns line breaks and tabs into spaces", () => {
    expect(cleanAutoName("List\nsharing\r\nfix\tnow\u2028later")).toBe("List sharing fix now later");
  });

  it("removes terminal escape codes whole, and stray control characters", () => {
    expect(cleanAutoName("\u001b[31mList\u001b[0m sharing\u0007")).toBe("List sharing");
    expect(cleanAutoName("\u001b]0;own the window\u0007List sharing")).toBe("List sharing");
    expect(cleanAutoName("Li\u0000st\u0008 sharing\u007f")).toBe("List sharing");
  });

  it("removes invisible and direction-changing characters", () => {
    expect(cleanAutoName("\u202eList\u202c \u2066sharing\u2069\u200b\ufeff")).toBe("List sharing");
  });

  it("limits the length without cutting an emoji in half", () => {
    const name = cleanAutoName("🚀".repeat(60));
    expect(codePointLength(name!)).toBe(AUTO_NAME_MAX_CODE_POINTS);
    expect(name).toBe("🚀".repeat(AUTO_NAME_MAX_CODE_POINTS));
    expect(cleanAutoName("List sharing \ud83d")).toBe("List sharing");
  });

  it("keeps joined emoji in one piece", () => {
    expect(cleanAutoName("👩‍💻 Rota")).toBe("👩‍💻 Rota");
  });

  it("leaves markup as the plain text it is (pages and Telegram escape it)", () => {
    expect(cleanAutoName("<b>List</b>")).toBe("<b>List</b>");
  });

  it("is null when nothing readable is left", () => {
    for (const raw of ["", "   ", "\n\t", "\u001b[31m", "\u202e\u200b", "\u200d"]) expect(cleanAutoName(raw)).toBeNull();
  });
});
