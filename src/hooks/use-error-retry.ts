"use client";

import { startTransition, useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { logger } from "@/lib/logger";

/**
 * Chrome says "network error" when a response body is cut off mid-download
 * (for example when the laptop sleeps); other browsers say "Failed to fetch"
 * or "Load failed". The page data React was rendering from is broken in that
 * case, so re-rendering the same data can never recover: it needs a fresh load.
 */
export function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /network ?error|failed to fetch|load failed|networkerror/i.test(error.message);
}

function reloadPage() {
  window.location.reload();
}

/**
 * Try Again for the "Something went wrong" screens that live inside the app
 * (they can use the router). Only runs when the person presses the button;
 * never reloads on its own. Extra presses while a retry is under way are
 * ignored, so repeated clicks cannot pile up router updates.
 */
export function useErrorRetry(error: Error, reset: () => void) {
  const router = useRouter();
  const inFlight = useRef(false);
  const [retrying, setRetrying] = useState(false);

  const retry = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRetrying(true);
    try {
      if (isNetworkError(error)) {
        reloadPage();
        return;
      }
      startTransition(() => {
        router.refresh();
        reset();
      });
    } catch (err) {
      logger.error("Try Again failed", { error: String(err) });
      toast.error("Could not retry. Please reload the page.");
      inFlight.current = false;
      setRetrying(false);
    }
  }, [error, reset, router]);

  return { retry, retrying };
}

/**
 * Try Again for the top-level error screen, which renders outside the router,
 * so the only way to recover is a full reload (pressed by the person only).
 */
export function useReloadRetry() {
  const inFlight = useRef(false);
  const [retrying, setRetrying] = useState(false);

  const retry = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRetrying(true);
    reloadPage();
  }, []);

  return { retry, retrying };
}
