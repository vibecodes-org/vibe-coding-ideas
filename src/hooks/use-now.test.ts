import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useNow } from "./use-now";

describe("useNow", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  const base = new Date("2026-01-01T00:00:00.000Z").getTime();

  it("advances the value after intervalMs", () => {
    const { result } = renderHook(() => useNow(1000, true));

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(base + 1000);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(base + 2000);
  });

  it("returns the stable seed and does not tick when disabled", () => {
    const setIntervalSpy = vi.spyOn(global, "setInterval");
    const { result } = renderHook(() => useNow(1000, false));
    const seed = result.current;

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(result.current).toBe(seed);
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it("shares ONE interval across two simultaneous subscribers", () => {
    const setIntervalSpy = vi.spyOn(global, "setInterval");

    const h1 = renderHook(() => useNow(1000, true));
    const h2 = renderHook(() => useNow(1000, true));

    // Both subscribers use the same cadence — only one shared timer is created.
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    // Both update together from the same shared tick.
    expect(h1.result.current).toBe(base + 1000);
    expect(h2.result.current).toBe(base + 1000);
  });

  it("clears the interval when the last subscriber unmounts", () => {
    const clearIntervalSpy = vi.spyOn(global, "clearInterval");

    const { unmount } = renderHook(() => useNow(1000, true));
    const { unmount: unmount2 } = renderHook(() => useNow(1000, true));

    // First unmount still leaves one subscriber — timer must keep running.
    unmount();
    expect(clearIntervalSpy).not.toHaveBeenCalled();

    // Last subscriber leaves — the shared timer is torn down.
    unmount2();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });

  // Leaving the board stops the shared clock. Every value a card renders is recorded, because
  // a wrong first one is on screen until the next one replaces it.
  describe("after a break (card 2c4d2a6a)", () => {
    const MINUTE = 60_000;

    function show(enabled = true) {
      const seen: number[] = [];
      const hook = renderHook(
        (props: { enabled: boolean }) => {
          const now = useNow(MINUTE, props.enabled);
          seen.push(now);
          return now;
        },
        { initialProps: { enabled } },
      );
      return { ...hook, seen };
    }

    function setVisibility(state: "hidden" | "visible") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
    }

    afterEach(() => vi.restoreAllMocks());

    it("reads the current time from the very first render after 30 minutes with nothing on screen", () => {
      show().unmount();
      vi.advanceTimersByTime(30 * MINUTE);

      const back = show();
      expect(back.seen).toEqual([base + 30 * MINUTE]);
    });

    it("is right at once when a card starts needing the clock after 30 minutes without it", () => {
      show().unmount();
      const card = show(false);
      vi.advanceTimersByTime(30 * MINUTE);
      const before = card.seen.length;

      card.rerender({ enabled: true });
      expect(card.seen.slice(before)).toEqual([base + 30 * MINUTE]);
    });

    it("never falls more than a minute behind when one board replaces another just before a tick", () => {
      const first = show();
      act(() => void vi.advanceTimersByTime(59_000));
      first.unmount();
      const second = show();
      act(() => void vi.advanceTimersByTime(59_000));

      expect(base + 118_000 - second.result.current).toBeLessThanOrEqual(MINUTE);
    });

    it("catches up when a tab whose timers were paused is shown, and not while it is hidden", () => {
      const { result } = show();
      const other = show();
      const atStart = result.current;
      setVisibility("hidden");
      vi.setSystemTime(base + 32 * MINUTE); // time passes, timers don't run
      setVisibility("hidden");
      expect(result.current).toBe(atStart);

      setVisibility("visible");
      expect(result.current).toBe(base + 32 * MINUTE);
      expect(other.result.current).toBe(base + 32 * MINUTE);
    });

    it("catches up when the window comes back to the front, as after the computer sleeps", () => {
      const { result } = show();
      vi.setSystemTime(base + 32 * MINUTE);
      act(() => void window.dispatchEvent(new Event("focus")));
      expect(result.current).toBe(base + 32 * MINUTE);
    });

    it("gives every card the same time and renders each at most once more on arrival", () => {
      show().unmount();
      vi.advanceTimersByTime(30 * MINUTE);
      const cards = Array.from({ length: 5 }, () => {
        vi.setSystemTime(Date.now() + 300); // a slow page: the cards are drawn over 1.5 seconds
        return show();
      });
      expect(new Set(cards.map((c) => c.result.current)).size).toBe(1);
      for (const c of cards) expect(c.seen.length).toBeLessThanOrEqual(2);
    });

    it("stops listening for the tab once no card needs the clock", () => {
      const added = vi.spyOn(document, "addEventListener");
      const removed = vi.spyOn(document, "removeEventListener");
      show().unmount();
      const count = (calls: unknown[][]) => calls.filter(([type]) => type === "visibilitychange").length;
      expect(count(removed.mock.calls)).toBe(count(added.mock.calls));
    });
  });
});
