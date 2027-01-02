import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

/**
 * A live "current time" hook backed by a SINGLE module-level ticker.
 *
 * All consumers share one `setInterval`, started lazily on the first
 * subscriber and cleared when the last unsubscribes. This keeps any number of
 * mounted cards/badges on a single timer instead of one per component.
 *
 * The ticker stops while nothing needs it (you left the board) and browsers pause
 * it in the background, so the value is brought up to date before anyone reads it
 * again: when the first card draws, and when the tab or window is shown.
 *
 * SSR-safe: the server and the first client render both use the page's own time
 * (`PageTimeContext`), so they agree (no hydration mismatch). Idle consumers
 * (`enabled === false`) never subscribe and read a stable seed, so they never
 * re-render; they must not show anything worked out from it.
 */

// Captured once at module load. The value idle consumers always observe.
const SEED = Date.now();

/**
 * When the server made the page (ms since 1970). Without it the server would use the time it
 * started itself, which can be hours ago, and the browser the time it loaded the code.
 */
export const PageTimeContext = createContext<number>(SEED);

let now = SEED;
let timer: ReturnType<typeof setInterval> | null = null;
// The cadence the shared timer is currently running at; `Infinity` when idle.
let currentIntervalMs = Infinity;
// Each active subscriber's requested cadence — lets the shared ticker run at
// the finest interval any consumer needs.
const subscribers = new Map<() => void, number>();

function notifyAll() {
  for (const notify of subscribers.keys()) notify();
}

function tick() {
  now = Date.now();
  notifyAll();
}

// A value under a second old counts as current: React needs the same answer for every
// card it draws in one go.
function catchUp(): boolean {
  if (Math.abs(Date.now() - now) < 1000) return false;
  now = Date.now();
  return true;
}

function onShown() {
  if (document.visibilityState === "visible" && catchUp()) notifyAll();
}

function recomputeTimer() {
  if (subscribers.size === 0) {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onShown);
      window.removeEventListener("focus", onShown);
    }
    currentIntervalMs = Infinity;
    return;
  }
  let min = Infinity;
  for (const ms of subscribers.values()) {
    if (ms < min) min = ms;
  }
  // Only (re)create the timer when the required cadence actually changes —
  // a second subscriber at the same interval must not spin up a new timer.
  if (timer !== null && min === currentIntervalMs) return;
  if (timer !== null) clearInterval(timer);
  else {
    document.addEventListener("visibilitychange", onShown);
    // Waking the computer can leave the tab "visible" throughout.
    window.addEventListener("focus", onShown);
  }
  catchUp();
  currentIntervalMs = min;
  timer = setInterval(tick, min);
}

export function useNow(intervalMs = 60000, enabled = true): number {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!enabled) return () => {};
      subscribers.set(notify, intervalMs);
      recomputeTimer();
      return () => {
        subscribers.delete(notify);
        recomputeTimer();
      };
    },
    [intervalMs, enabled],
  );

  const getSnapshot = useCallback(() => {
    if (!enabled) return SEED;
    // Nothing is ticking, so the value can be any age. Subscribing happens after the first
    // draw, which is too late: the old time would already be on screen.
    if (timer === null) catchUp();
    return now;
  }, [enabled]);

  const pageTime = useContext(PageTimeContext);
  return useSyncExternalStore(subscribe, getSnapshot, () => pageTime);
}
