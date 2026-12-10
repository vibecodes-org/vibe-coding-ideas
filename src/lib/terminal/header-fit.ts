/**
 * Compact terminal panel (card 1140, docs/design-terminal-compact-header.html).
 *
 * Two pieces of pure layout logic, kept free of the DOM so they can be tested:
 *
 * 1. The session strip above each terminal stays on ONE line. When it runs out
 *    of room it shrinks in a fixed order (approved Decision 2), one step at a
 *    time, stopping as soon as everything fits. The width that matters is the
 *    strip's own (a side-by-side pane), never the window's.
 * 2. The merged tab row shows "Terminals", "My sessions" and "Collapse" as
 *    words while every tab fits, and as icons once the tabs would have to
 *    scroll (Decision 4), without flip-flopping between the two.
 */

/**
 * The shrink order, first to last. "Typing here / Watching" and the agent's
 * name never shrink; the session name gets shorter on its own (flex) before
 * any of these after the first one runs.
 */
export const HEADER_SHRINK_STEPS = [
  "grey-off", // the grey "board · folder · session" line is hidden
  "enc-icon", // "Not encrypted end-to-end" shows only its lock icon
  "btn-icon", // Pop out / Read-only / End show only their icons
  "name-off", // the session name is left out (side by side only; the tab above shows it)
  "status-icon", // "Connected" / "Reconnecting…" shows only its icon
  "ro-icon", // the purple "Read-only" label shows only its lock icon
] as const;

export type HeaderShrinkStep = (typeof HEADER_SHRINK_STEPS)[number];

/** Below this width the cut-short grey line is more "…" than text, so it goes. */
export const GREY_LINE_MIN_PX = 80;

export interface HeaderMeasure {
  /** Width of everything in the strip, including what spills past its edge. */
  scrollWidth: number;
  /** Width the strip actually has. */
  clientWidth: number;
  /** Rendered width of the grey line, or null when it isn't showing. */
  greyWidth: number | null;
}

/** True while the strip doesn't fit on one line (or the grey line is too squashed to read). */
export function headerOverflows(m: HeaderMeasure): boolean {
  if (m.scrollWidth > m.clientWidth + 0.5) return true;
  return m.greyWidth !== null && m.greyWidth < GREY_LINE_MIN_PX;
}

export interface HeaderFitProbe {
  /** Lay the strip out with exactly these steps applied (replacing any earlier set). */
  apply(steps: readonly HeaderShrinkStep[]): void;
  /** Measure the strip as it is laid out right now. */
  measure(): HeaderMeasure;
  /** Whether a step can do anything for this strip (e.g. "name-off" only in a side-by-side pane). */
  isApplicable(step: HeaderShrinkStep): boolean;
}

/**
 * Starts from nothing shrunk and applies steps in order until the strip fits.
 * Returns the steps it applied (the probe is left laid out with exactly those).
 * If every step is applied and it still doesn't fit, all applicable steps stay.
 */
export function fitHeader(probe: HeaderFitProbe): HeaderShrinkStep[] {
  const applied: HeaderShrinkStep[] = [];
  probe.apply(applied);
  for (const step of HEADER_SHRINK_STEPS) {
    if (!headerOverflows(probe.measure())) break;
    if (!probe.isApplicable(step)) continue;
    applied.push(step);
    probe.apply(applied);
  }
  return applied;
}

/**
 * Runs {@link fitHeader} on a real session strip: writes the steps it needed
 * into the strip's `data-fit` attribute (the `.vc-term-hdr` rules in
 * globals.css turn each step into its visual change). The strip marks its
 * parts with `data-hdr` ("grey", "enc", "ro"). `inPane` is whether the strip
 * belongs to a side-by-side pane: only then may the session name be left out,
 * because only then does the tab directly above repeat it.
 */
export function fitHeaderElement(el: HTMLElement, inPane: boolean): HeaderShrinkStep[] {
  const shown = (node: Element | null): node is HTMLElement =>
    !!node && node instanceof HTMLElement && getComputedStyle(node).display !== "none";
  return fitHeader({
    apply(steps) {
      if (steps.length) el.setAttribute("data-fit", steps.join(" "));
      else el.removeAttribute("data-fit");
    },
    measure() {
      const grey = el.querySelector('[data-hdr="grey"]');
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        greyWidth: shown(grey) ? grey.getBoundingClientRect().width : null,
      };
    },
    isApplicable(step) {
      if (step === "name-off") return inPane;
      if (step === "enc-icon") return !!el.querySelector('[data-hdr="enc"]');
      if (step === "ro-icon") return !!el.querySelector('[data-hdr="ro"]');
      return true;
    },
  });
}

/**
 * Fallback for how much wider the merged row's controls are with words than
 * with icons, used only until both forms have been measured once. Roughly
 * "Terminals" + "My sessions" + "Collapse" at 12px.
 */
export const MERGED_ROW_WORDS_EXTRA_FALLBACK_PX = 200;

export interface MergedRowCompactInput {
  /** Width of all the tabs side by side (the tab area's scrollWidth). */
  tabsContentWidth: number;
  /** Width the tab area has right now (its clientWidth). */
  tabsVisibleWidth: number;
  /** Whether the row is currently showing icons. */
  compactNow: boolean;
  /**
   * How much wider the row's own controls are with words than with icons
   * (measured), or null when that isn't known yet.
   */
  wordsExtraWidth: number | null;
}

/**
 * Should the merged row use icons? Yes exactly when, with words, the tabs
 * would no longer fit. When it is already showing icons, the words' extra
 * width is taken off the room the tabs have now, so the answer is the same
 * from both sides and the row never flips back and forth.
 */
export function shouldCompactMergedRow(input: MergedRowCompactInput): boolean {
  const extra = Math.max(0, input.wordsExtraWidth ?? MERGED_ROW_WORDS_EXTRA_FALLBACK_PX);
  const roomWithWords = input.compactNow ? input.tabsVisibleWidth - extra : input.tabsVisibleWidth;
  return input.tabsContentWidth > roomWithWords + 0.5;
}
