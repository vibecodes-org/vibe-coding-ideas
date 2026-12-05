"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { KitSummary } from "./kit-summary";

// Card #443: the kit summary strip stays until it is closed, across tab
// switches and reloads, for the rest of the browser session (the same way the
// setup banner remembers being closed). One summary per board.

const CHANGE_EVENT = "vc-kit-summary-change";

export function kitSummaryKey(ideaId: string): string {
  return `vc-kit-summary:${ideaId}`;
}

/** Reads a stored summary, or null when there is none or it doesn't parse. */
export function parseKitSummary(raw: string | null): KitSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as KitSummary;
    if (!parsed || typeof parsed !== "object" || typeof parsed.kitName !== "string" || !parsed.agents) return null;
    return parsed;
  } catch {
    return null;
  }
}

function notify(ideaId: string) {
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { ideaId } }));
}

/** Shows the strip for this board (replacing any earlier summary). */
export function saveKitSummary(summary: KitSummary): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(kitSummaryKey(summary.ideaId), JSON.stringify(summary));
  } catch {
    // Storage full or blocked: the strip still shows until the page reloads.
  }
  memory.set(summary.ideaId, JSON.stringify(summary));
  notify(summary.ideaId);
}

/** Closes the strip for this board. */
export function clearKitSummary(ideaId: string): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(kitSummaryKey(ideaId));
  } catch {
    // ignore
  }
  memory.delete(ideaId);
  notify(ideaId);
}

// Fallback for browsers that refuse sessionStorage (private modes).
const memory = new Map<string, string>();

function readRaw(ideaId: string): string | null {
  try {
    return sessionStorage.getItem(kitSummaryKey(ideaId)) ?? memory.get(ideaId) ?? null;
  } catch {
    return memory.get(ideaId) ?? null;
  }
}

function getServerSnapshot(): string | null {
  return null;
}

/** The summary to show on this board, or null. Updates when it is saved or closed. */
export function useKitSummary(ideaId: string): KitSummary | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<{ ideaId?: string }>).detail;
        if (!detail?.ideaId || detail.ideaId === ideaId) onChange();
      };
      window.addEventListener(CHANGE_EVENT, handler);
      return () => window.removeEventListener(CHANGE_EVENT, handler);
    },
    [ideaId]
  );
  const getSnapshot = useCallback(() => readRaw(ideaId), [ideaId]);
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return useMemo(() => parseKitSummary(raw), [raw]);
}
