// Card f33a3621: a tab refused for starting too many sessions waits, then tries
// again by itself. How long, how often, and what the tab says. Pure.

/** A page must never ask for ever: after this many tries by itself the tab stops and says so. */
export const MAX_AUTO_RETRIES = 5;

/** Used when the refusal didn't say how long to wait. */
const DEFAULT_WAIT_SECONDS = 60;
/** The limit looks back five minutes, so no honest wait is longer than a little over that. */
const MAX_WAIT_SECONDS = 6 * 60;

/** How long to wait before asking again, or null once the tab has tried enough by itself. */
export function autoRetryDelayMs(retryAfterSeconds: unknown, retriesDone: number): number | null {
  if (retriesDone >= MAX_AUTO_RETRIES) return null;
  const asked =
    typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds)
      ? retryAfterSeconds
      : DEFAULT_WAIT_SECONDS;
  return Math.min(Math.max(asked, 1), MAX_WAIT_SECONDS) * 1000;
}

/** What the waiting tab says under the reason. `retryAt` null: it is no longer trying by itself. */
export function autoRetryLine(retryAt: number | null | undefined, nowMs: number): string {
  if (retryAt == null) return "It won't try again by itself. Press Try again when you're ready.";
  const seconds = Math.ceil((retryAt - nowMs) / 1000);
  if (seconds <= 0) return "Trying again now.";
  if (seconds < 60) return `It will try again by itself in ${seconds} second${seconds === 1 ? "" : "s"}.`;
  const minutes = Math.ceil(seconds / 60);
  return `It will try again by itself in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}
