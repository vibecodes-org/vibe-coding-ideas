import { describe, it, expect, vi } from "vitest";
import {
  type BrowserLaunchPayload,
  defaultLaunchTarget,
  launchModeOptions,
  requestBrowserLaunch,
  subscribeBrowserLaunch,
} from "./launch-mode";

describe("defaultLaunchTarget", () => {
  it("supported machine → browser", () => {
    expect(defaultLaunchTarget({ platformSupported: true })).toBe("browser");
  });
  it("unsupported machine → terminal-window", () => {
    expect(defaultLaunchTarget({ platformSupported: false })).toBe("terminal-window");
  });
});

describe("launchModeOptions ordering by platform", () => {
  it("supported machine → browser first", () => {
    expect(launchModeOptions(true)).toEqual(["browser", "terminal-window"]);
  });
  it("unsupported machine → terminal-window first", () => {
    expect(launchModeOptions(false)).toEqual(["terminal-window", "browser"]);
  });
  it("platform unknown (default) → terminal-window first, browser still offered", () => {
    expect(launchModeOptions()).toEqual(["terminal-window", "browser"]);
  });
});

describe("launch bus payload (bootstrap-prompt transport)", () => {
  it("delivers the compact-prompt essentials AND the launch cwd from the button to the dock", () => {
    const handler = vi.fn<(payload?: BrowserLaunchPayload) => void>();
    const unsubscribe = subscribeBrowserLaunch(handler);
    const payload: BrowserLaunchPayload = {
      essentials: { head: "Set up VibeCodes…\n\n1. connect\n", tail: "2. work the task" },
      cwd: "/Users/me/projects/my-idea",
    };
    requestBrowserLaunch(payload);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(payload);
    unsubscribe();
  });

  it("the essentials' isolate flag rides the payload too (so the dock can fire the launch with --worktree)", () => {
    const handler = vi.fn<(payload?: BrowserLaunchPayload) => void>();
    const unsubscribe = subscribeBrowserLaunch(handler);
    const payload: BrowserLaunchPayload = {
      essentials: { head: "h", tail: "t", isolate: true },
      cwd: "/Users/me/projects/my-idea",
    };
    requestBrowserLaunch(payload);
    expect(handler.mock.calls[0][0]?.essentials?.isolate).toBe(true);
    unsubscribe();
  });

  it("cwd is optional — a payload without one arrives without one", () => {
    const handler = vi.fn<(payload?: BrowserLaunchPayload) => void>();
    const unsubscribe = subscribeBrowserLaunch(handler);
    requestBrowserLaunch({ essentials: { head: "h", tail: "t" } });
    expect(handler).toHaveBeenCalledWith({ essentials: { head: "h", tail: "t" } });
    expect(handler.mock.calls[0][0]?.cwd).toBeUndefined();
    unsubscribe();
  });

  it("a payload-less request still fires, with an undefined payload (dock builds its own prompt)", () => {
    const handler = vi.fn<(payload?: BrowserLaunchPayload) => void>();
    const unsubscribe = subscribeBrowserLaunch(handler);
    requestBrowserLaunch();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(undefined);
    unsubscribe();
  });

  it("unsubscribe stops delivery", () => {
    const handler = vi.fn();
    const unsubscribe = subscribeBrowserLaunch(handler);
    unsubscribe();
    requestBrowserLaunch({ essentials: { head: "h", tail: "t" } });
    expect(handler).not.toHaveBeenCalled();
  });
});
