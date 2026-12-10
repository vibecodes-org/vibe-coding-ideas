"use client";

import { useCallback, useEffect, useLayoutEffect, type RefObject } from "react";
import { fitHeaderElement } from "@/lib/terminal/header-fit";

/**
 * Keeps one terminal's session strip on a single line (card 1140, approved
 * Decision 2). Measures the strip ITSELF — a side-by-side pane's width, never
 * the window's — and writes the shrink steps it needed into `data-fit`, which
 * the `.vc-term-hdr` rules in globals.css turn into the visual change.
 *
 * `data-fit` is written straight to the element (React never renders that
 * attribute), so re-measuring causes no re-render. It re-runs after every
 * render of the strip (a status, Read-only or button change can widen it)
 * and whenever the strip changes size (window resize, pane split, a hidden
 * tab becoming visible).
 */
export function useHeaderFit(ref: RefObject<HTMLElement | null>, opts: { inPane: boolean }) {
  const { inPane } = opts;

  const run = useCallback(() => {
    const el = ref.current;
    if (el) fitHeaderElement(el, inPane);
  }, [ref, inPane]);

  // Every render: content may have changed width without the strip resizing.
  useLayoutEffect(() => {
    run();
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = -1;
    const ro = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width ?? 0;
      // Only a WIDTH change can change what fits; skip height-only callbacks.
      if (Math.abs(width - lastWidth) < 0.5) return;
      lastWidth = width;
      run();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, run]);
}
