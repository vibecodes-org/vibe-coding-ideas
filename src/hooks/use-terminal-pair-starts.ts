"use client";

import { useEffect, useMemo, useState } from "react";
import { readSharedSetting } from "@/lib/viewer-terminal-settings-client";
import { usePlatformAgentAwareModelDefaults } from "@/hooks/use-platform-model-defaults";
import { usePlatformTerminalCodexModelDefault } from "@/hooks/use-platform-terminal-codex-model-default";
import {
  resolveTerminalPairStarts,
  type TerminalPairStart,
  type ViewerTerminalPairs,
} from "@/lib/terminal/pair-start";
import type { TerminalAntigravityModelPair } from "@/lib/terminal/model-resolution";

/** One cached setting, shared by every mounted consumer and replaced on save. */
function sharedSetting<T>(load: () => Promise<T>) {
  let cached: T | undefined;
  let inFlight: Promise<T | undefined> | null = null;
  const listeners = new Set<(value: T) => void>();
  return {
    set(value: T) {
      cached = value;
      listeners.forEach((listener) => listener(value));
    },
    use(): T | undefined {
      const [value, setValue] = useState<T | undefined>(cached);
      useEffect(() => {
        let cancelled = false;
        const listener = (next: T) => {
          if (!cancelled) setValue(next);
        };
        listeners.add(listener);
        if (cached === undefined) {
          // A failed read leaves it undefined: the panel then shows no line,
          // never a guess at what the session will start on.
          inFlight ??= load().then((next) => (cached = next)).catch(() => undefined);
          inFlight.then((next) => {
            if (!cancelled && next !== undefined) setValue(next);
          });
        }
        return () => {
          cancelled = true;
          listeners.delete(listener);
        };
      }, []);
      return value;
    },
  };
}

const viewerPairs = sharedSetting<ViewerTerminalPairs>(() => readSharedSetting("viewerPairs"));
const platformAntigravity = sharedSetting<TerminalAntigravityModelPair | null>(() =>
  readSharedSetting("platformAntigravityModel"),
);

/** Called after a successful settings save. */
export function setViewerTerminalPairsCache(pairs: ViewerTerminalPairs): void {
  viewerPairs.set(pairs);
}

/** Called after a successful admin save. */
export function setPlatformTerminalAntigravityModelDefaultCache(pair: TerminalAntigravityModelPair | null): void {
  platformAntigravity.set(pair);
}

/** The site's Antigravity pair: undefined while loading or unreadable, null when none is set. */
export function usePlatformTerminalAntigravityModelDefault(): TerminalAntigravityModelPair | null | undefined {
  return platformAntigravity.use();
}

/** What fresh Codex and Antigravity terminals start on; undefined while loading or unknown. */
export function useTerminalPairStarts(): { codex: TerminalPairStart; antigravity: TerminalPairStart } | undefined {
  const viewer = viewerPairs.use();
  const platformAntigravityPair = platformAntigravity.use();
  const platformCodex = usePlatformTerminalCodexModelDefault();
  const { defaults, isLoading } = usePlatformAgentAwareModelDefaults();
  return useMemo(() => {
    if (!viewer || platformAntigravityPair === undefined || platformCodex === undefined || isLoading) return undefined;
    return resolveTerminalPairStarts({
      viewer,
      platformCodex,
      platformAntigravity: platformAntigravityPair,
      standard: { codex: defaults.defaults.standard.codex, antigravity: defaults.defaults.standard.antigravity },
    });
  }, [viewer, platformAntigravityPair, platformCodex, defaults, isLoading]);
}
