// Regression net for card 101bbb2d: the popped-out window used to sit on the
// calm "Brought back to the dock — you can close this window" screen forever,
// leaving Nick to close it by hand. It's opened BY SCRIPT (window.open in the
// dock), so `window.close()` from its own script is browser-permitted; this
// file pins that TerminalPopoutView actually calls it, on a delay, once
// `broughtBack` (this window's own 4001 preempted close) is true — and that a
// browser refusing the close leaves the fallback screen's Close button intact.
//
// `useTerminalSession` is mocked out entirely, same idiom as
// terminal-session-view.test.tsx — this file only cares about
// TerminalPopoutView's own effect wiring, not xterm/WebSocket internals.

import { useRef } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { UseTerminalSessionResult, TerminalSessionActions } from "./use-terminal-session";
import { RELAY_CLOSE } from "@/lib/terminal/connection";
import { BROUGHT_BACK_AUTO_CLOSE_MS } from "@/lib/terminal/popout-channel";
import type { PopoutPayload } from "@/lib/terminal/popout-channel";

vi.mock("./use-terminal-session", () => ({
  useTerminalSession: vi.fn(),
}));

const approvalState = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("./use-session-approvals", () => ({
  useSessionApprovals: () => ({
    approvalsBySid: approvalState.rows.length ? new Map([["sid-1", approvalState.rows]]) : new Map(),
    setStatus: vi.fn(),
  }),
}));

import { useTerminalSession } from "./use-terminal-session";
import { TerminalPopoutView } from "./terminal-popout-view";

const mockedUseTerminalSession = vi.mocked(useTerminalSession);

const PAYLOAD: PopoutPayload = {
  sid: "sid-1",
  browserToken: "tok",
  relayUrl: "wss://relay.example",
  ideaId: "idea-1",
  ideaTitle: "Recipe Saver",
  label: "Session 1",
  identity: "Recipe Saver · session sid-1",
  readOnly: false,
  autoAccept: false,
};

function mockActions(): TerminalSessionActions {
  return {
    connect: vi.fn(),
    beginBrowserLaunch: vi.fn(),
    beginSetup: vi.fn(),
    launchFromBus: vi.fn(),
    retryLaunch: vi.fn(),
    tryAgainReopens: vi.fn(() => null),
    stopWaiting: vi.fn(),
    reconnectNow: vi.fn(),
    reattachLiveSession: vi.fn(),
    end: vi.fn(),
    setReadOnly: vi.fn(),
    setAutoAccept: vi.fn(),
    copyBridgeCommand: vi.fn(),
    refreshView: vi.fn(),
    typeLine: vi.fn(() => true),
    serializeNow: vi.fn(),
    restoreBuffer: vi.fn(),
    sendCarryOn: vi.fn(() => true),
  };
}

/** `status: "error"` + `closeCode: RELAY_CLOSE.DUP_BROWSER` is exactly `isPreemptedClose` — the "brought back to the dock" case. */
function installMockSession(status: "connected" | "error", closeCode: number | null, extra: Partial<UseTerminalSessionResult> = {}) {
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    return {
      state: { status, sessionId: "sess-1", errorKind: null, endedReason: null, closeCode, closeReason: null, refusalCap: null, endedDetail: null },
      launchPhase: "idle",
      peerDegraded: false,
      helperVersion: null,
      notEncryptedYet: false,
      e2eeActive: false,
      pair: { sessionId: "sess-1", bridgeToken: "bridge-tok", browserToken: "browser-tok" },
      cwd: null,
      claudeSessionId: null,
      readOnly: false,
      autoAccept: false,
      remoteControlEarlyExit: false,
      inputEnabled: true,
      platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: true,
      xtermReady: true,
      containerRef,
      pairingTimedOut: false,
      actions: mockActions(),
      ...extra,
    };
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  approvalState.rows = [];
});

// Card 1145 (D5): a popped-out window shows the same approval bar as the dock.
describe("TerminalPopoutView — approval bar", () => {
  const row = (status: string, autoContinue: boolean) => ({
    step_id: "11111111-1111-4111-8111-111111111111",
    sid: "sid-1",
    user_id: "u1",
    idea_id: "idea-1",
    task_id: "task-1",
    task_number: 12,
    card_title: "Talk back",
    step_title: "Plan",
    status,
    auto_continue: autoContinue,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  it("shows the waiting bar for this window's session", () => {
    installMockSession("connected", null);
    approvalState.rows = [row("waiting", false)];
    render(<TerminalPopoutView payload={PAYLOAD} />);
    expect(screen.getByRole("status").textContent).toContain("Waiting for your approval:");
  });

  it("shows no bar when nothing is waiting", () => {
    installMockSession("connected", null);
    render(<TerminalPopoutView payload={PAYLOAD} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("an approval made by someone else falls back to today's Carry on button", () => {
    installMockSession("connected", null);
    approvalState.rows = [row("approved", false)];
    render(<TerminalPopoutView payload={PAYLOAD} />);
    expect(screen.getByRole("button", { name: "Carry on" })).toBeInTheDocument();
  });
});

describe("TerminalPopoutView — carry on by itself, no false busy bar", () => {
  const owned = {
    step_id: "11111111-1111-4111-8111-111111111111",
    sid: "sid-1",
    user_id: "u1",
    idea_id: "idea-1",
    task_id: "task-1",
    task_number: 12,
    card_title: "Talk back",
    step_title: "Plan",
    status: "approved",
    auto_continue: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  it("sends one request and shows no bar until the Mac app reports", () => {
    installMockSession("connected", null, { canCarryOn: true, carryOnStatus: {}, carryOnEpoch: 0 });
    approvalState.rows = [owned];
    render(<TerminalPopoutView payload={PAYLOAD} />);
    expect(screen.queryByTestId("approval-strip")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Carry on" })).toBeNull();
  });
});

describe("TerminalPopoutView — auto-close on bring-back", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not close the window while merely connected", () => {
    installMockSession("connected", null);
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
    render(<TerminalPopoutView payload={PAYLOAD} />);

    vi.advanceTimersByTime(BROUGHT_BACK_AUTO_CLOSE_MS * 2);
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it("shows the fallback screen immediately, then calls window.close() after the delay once brought back", () => {
    installMockSession("error", RELAY_CLOSE.DUP_BROWSER);
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
    render(<TerminalPopoutView payload={PAYLOAD} />);

    // The calm fallback copy is on screen from the first render — it's also
    // what's visible during the delay, not just what's left if closing fails.
    expect(screen.getByText("Brought back to the dock")).toBeInTheDocument();
    expect(closeSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(BROUGHT_BACK_AUTO_CLOSE_MS);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("leaves the fallback screen (and its Close button) intact when the browser refuses the scripted close", () => {
    installMockSession("error", RELAY_CLOSE.DUP_BROWSER);
    vi.spyOn(window, "close").mockImplementation(() => {
      throw new Error("scripts may not close this window");
    });
    render(<TerminalPopoutView payload={PAYLOAD} />);

    expect(() => vi.advanceTimersByTime(BROUGHT_BACK_AUTO_CLOSE_MS)).not.toThrow();
    expect(screen.getByText("Brought back to the dock")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close window" })).toBeInTheDocument();
  });
});

describe("TerminalPopoutView: Bring back to dock button", () => {
  it("calls onBringBack when pressed", () => {
    installMockSession("connected", null);
    const onBringBack = vi.fn();
    render(<TerminalPopoutView payload={PAYLOAD} onBringBack={onBringBack} />);
    fireEvent.click(screen.getByRole("button", { name: "Bring back to dock" }));
    expect(onBringBack).toHaveBeenCalledTimes(1);
  });

  it("can't be pressed again while the session is on its way back", () => {
    installMockSession("connected", null);
    render(<TerminalPopoutView payload={PAYLOAD} onBringBack={vi.fn()} bringingBack />);
    expect(screen.getByRole("button", { name: "Bring back to dock" })).toBeDisabled();
  });

  it("is gone once the session has moved back", () => {
    installMockSession("error", RELAY_CLOSE.DUP_BROWSER);
    render(<TerminalPopoutView payload={PAYLOAD} onBringBack={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Bring back to dock" })).toBeNull();
  });
});
