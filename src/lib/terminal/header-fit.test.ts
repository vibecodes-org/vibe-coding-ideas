import { describe, expect, it } from "vitest";
import {
  GREY_LINE_MIN_PX,
  HEADER_SHRINK_STEPS,
  MERGED_ROW_WORDS_EXTRA_FALLBACK_PX,
  fitHeader,
  fitHeaderElement,
  headerOverflows,
  shouldCompactMergedRow,
  type HeaderShrinkStep,
} from "./header-fit";

/**
 * A fake strip: each step saves a fixed number of pixels. The grey line takes
 * whatever room is left (like `flex: 1 1 0`) until "grey-off" hides it.
 */
function fakeStrip(opts: {
  width: number;
  fixed: number;
  hasGrey?: boolean;
  savings?: Partial<Record<HeaderShrinkStep, number>>;
  notApplicable?: HeaderShrinkStep[];
}) {
  let applied: readonly HeaderShrinkStep[] = [];
  const applyCalls: HeaderShrinkStep[][] = [];
  return {
    applyCalls,
    apply(steps: readonly HeaderShrinkStep[]) {
      applied = [...steps];
      applyCalls.push([...steps]);
    },
    measure() {
      const saved = applied.reduce((sum, s) => sum + (opts.savings?.[s] ?? 0), 0);
      const content = opts.fixed - saved;
      const greyShowing = !!opts.hasGrey && !applied.includes("grey-off");
      const greyWidth = greyShowing ? Math.max(0, opts.width - content) : null;
      return { scrollWidth: Math.max(content, opts.width), clientWidth: opts.width, greyWidth };
    },
    isApplicable(step: HeaderShrinkStep) {
      return !(opts.notApplicable ?? []).includes(step);
    },
  };
}

describe("headerOverflows", () => {
  it("is false when everything fits and there's no grey line", () => {
    expect(headerOverflows({ scrollWidth: 400, clientWidth: 400, greyWidth: null })).toBe(false);
  });
  it("is true when the content spills past the edge", () => {
    expect(headerOverflows({ scrollWidth: 401, clientWidth: 400, greyWidth: null })).toBe(true);
  });
  it("ignores sub-pixel rounding", () => {
    expect(headerOverflows({ scrollWidth: 400.4, clientWidth: 400, greyWidth: null })).toBe(false);
  });
  it("is true when the grey line is squashed under the minimum", () => {
    expect(headerOverflows({ scrollWidth: 400, clientWidth: 400, greyWidth: GREY_LINE_MIN_PX - 1 })).toBe(true);
    expect(headerOverflows({ scrollWidth: 400, clientWidth: 400, greyWidth: GREY_LINE_MIN_PX })).toBe(false);
  });
});

describe("fitHeader", () => {
  it("applies nothing when the strip already fits", () => {
    const strip = fakeStrip({ width: 1200, fixed: 600, hasGrey: true });
    expect(fitHeader(strip)).toEqual([]);
    // It always starts by clearing any earlier steps.
    expect(strip.applyCalls[0]).toEqual([]);
  });

  it("hides only the grey line when that is enough", () => {
    // 60px left for the grey line: under the 80px minimum, so it goes; then it fits.
    const strip = fakeStrip({ width: 500, fixed: 440, hasGrey: true });
    expect(fitHeader(strip)).toEqual(["grey-off"]);
  });

  it("runs the steps in the approved order and stops as soon as it fits", () => {
    const strip = fakeStrip({
      width: 456,
      fixed: 700,
      hasGrey: true,
      savings: { "enc-icon": 140, "btn-icon": 120, "name-off": 100, "status-icon": 70, "ro-icon": 50 },
    });
    // 700 - 140 - 120 = 440 <= 456, so the name, status and Read-only label are untouched.
    expect(fitHeader(strip)).toEqual(["grey-off", "enc-icon", "btn-icon"]);
  });

  it("skips steps that can't apply (e.g. no session name outside side by side)", () => {
    const strip = fakeStrip({
      width: 351,
      fixed: 520,
      savings: { "btn-icon": 120, "name-off": 100, "status-icon": 70 },
      notApplicable: ["name-off", "enc-icon", "ro-icon"],
    });
    expect(fitHeader(strip)).toEqual(["grey-off", "btn-icon", "status-icon"]);
  });

  it("keeps every applicable step when even that isn't enough", () => {
    const strip = fakeStrip({ width: 100, fixed: 2000, hasGrey: true });
    expect(fitHeader(strip)).toEqual([...HEADER_SHRINK_STEPS]);
  });

  it("never lists 'Typing here', 'Watching' or the agent name as steps", () => {
    expect(HEADER_SHRINK_STEPS.join(" ")).not.toMatch(/focus|agent/);
  });
});

describe("shouldCompactMergedRow", () => {
  it("uses words while every tab fits", () => {
    expect(
      shouldCompactMergedRow({ tabsContentWidth: 500, tabsVisibleWidth: 800, compactNow: false, wordsExtraWidth: 190 }),
    ).toBe(false);
  });

  it("switches to icons as soon as the tabs would scroll", () => {
    expect(
      shouldCompactMergedRow({ tabsContentWidth: 801, tabsVisibleWidth: 800, compactNow: false, wordsExtraWidth: 190 }),
    ).toBe(true);
  });

  it("stays on icons while switching back would make the tabs scroll again (no flip-flop)", () => {
    // With icons the tabs have 990px; with words they'd have 800px, and they need 900.
    expect(
      shouldCompactMergedRow({ tabsContentWidth: 900, tabsVisibleWidth: 990, compactNow: true, wordsExtraWidth: 190 }),
    ).toBe(true);
  });

  it("goes back to words once the tabs would fit with them", () => {
    expect(
      shouldCompactMergedRow({ tabsContentWidth: 790, tabsVisibleWidth: 990, compactNow: true, wordsExtraWidth: 190 }),
    ).toBe(false);
  });

  it("uses the fallback extra width until it has been measured", () => {
    const visible = 1000;
    expect(
      shouldCompactMergedRow({
        tabsContentWidth: visible - MERGED_ROW_WORDS_EXTRA_FALLBACK_PX + 1,
        tabsVisibleWidth: visible,
        compactNow: true,
        wordsExtraWidth: null,
      }),
    ).toBe(true);
    expect(
      shouldCompactMergedRow({
        tabsContentWidth: visible - MERGED_ROW_WORDS_EXTRA_FALLBACK_PX,
        tabsVisibleWidth: visible,
        compactNow: true,
        wordsExtraWidth: null,
      }),
    ).toBe(false);
  });

  it("gives the same answer from both sides at the same window width", () => {
    const extra = 190;
    for (const content of [600, 799, 800, 801, 950, 1200]) {
      const fromWords = shouldCompactMergedRow({
        tabsContentWidth: content,
        tabsVisibleWidth: 800,
        compactNow: false,
        wordsExtraWidth: extra,
      });
      const fromIcons = shouldCompactMergedRow({
        tabsContentWidth: content,
        tabsVisibleWidth: 800 + extra,
        compactNow: true,
        wordsExtraWidth: extra,
      });
      expect(fromIcons).toBe(fromWords);
    }
  });
});

describe("fitHeaderElement (the strip on the page)", () => {
  /**
   * jsdom has no layout, so each test fakes the strip's widths: the content
   * needs `need(steps)` pixels for the steps currently written on the strip.
   */
  function strip(html: string, width: number, need: (steps: string[]) => number) {
    const el = document.createElement("div");
    el.innerHTML = html;
    const steps = () => (el.getAttribute("data-fit") ?? "").split(" ").filter(Boolean);
    Object.defineProperty(el, "clientWidth", { get: () => width });
    Object.defineProperty(el, "scrollWidth", { get: () => Math.max(width, need(steps())) });
    return el;
  }

  it("writes nothing when everything fits", () => {
    const el = strip('<span data-hdr="enc"></span>', 600, () => 400);
    expect(fitHeaderElement(el, false)).toEqual([]);
    expect(el.hasAttribute("data-fit")).toBe(false);
  });

  it("writes the steps it needed onto the strip, in order", () => {
    // fits once the grey line is gone and the not-encrypted chip is an icon
    const el = strip('<span data-hdr="enc"></span>', 300, (s) => 500 - s.length * 100);
    expect(fitHeaderElement(el, false)).toEqual(["grey-off", "enc-icon"]);
    expect(el.getAttribute("data-fit")).toBe("grey-off enc-icon");
  });

  it("skips steps for chips the strip doesn't have, and the name step outside split view", () => {
    const el = strip("", 100, () => 10_000);
    expect(fitHeaderElement(el, false)).toEqual(["grey-off", "btn-icon", "status-icon"]);
  });

  it("uses the name step inside split view", () => {
    const el = strip('<span data-hdr="ro"></span>', 100, () => 10_000);
    expect(fitHeaderElement(el, true)).toEqual(["grey-off", "btn-icon", "name-off", "status-icon", "ro-icon"]);
  });

  it("clears an earlier result when the strip gets room again", () => {
    let width = 100;
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { get: () => width });
    Object.defineProperty(el, "scrollWidth", { get: () => Math.max(width, 300) });
    fitHeaderElement(el, false);
    expect(el.hasAttribute("data-fit")).toBe(true);
    width = 800;
    expect(fitHeaderElement(el, false)).toEqual([]);
    expect(el.hasAttribute("data-fit")).toBe(false);
  });
});
