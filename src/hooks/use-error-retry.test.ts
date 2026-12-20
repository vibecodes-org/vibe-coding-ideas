import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { useErrorRetry, useReloadRetry, isNetworkError } from "./use-error-retry";

const reload = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, reload },
  });
});

describe("isNetworkError", () => {
  it("recognises cut-off downloads and failed fetches", () => {
    expect(isNetworkError(new TypeError("network error"))).toBe(true);
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(isNetworkError(new Error("Cannot read properties of undefined"))).toBe(false);
  });
});

describe("useErrorRetry", () => {
  it("reloads the page for a network error, once, however many presses", () => {
    const reset = vi.fn();
    const { result } = renderHook(() => useErrorRetry(new TypeError("network error"), reset));
    act(() => {
      for (let i = 0; i < 5; i++) result.current.retry();
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it("refetches then resets for other errors, ignoring extra presses while in flight", () => {
    const reset = vi.fn();
    const { result } = renderHook(() => useErrorRetry(new Error("boom"), reset));
    act(() => {
      for (let i = 0; i < 5; i++) result.current.retry();
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("useReloadRetry", () => {
  it("reloads once", () => {
    const { result } = renderHook(() => useReloadRetry());
    act(() => {
      for (let i = 0; i < 5; i++) result.current.retry();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
