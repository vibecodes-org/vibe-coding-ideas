// Regression net for fix/terminal-popout-host-mounted: bring-back used to
// leave the dock terminal blank and input-dead because the poppedOut branch
// early-returned a DIFFERENT tree (the placeholder only), unmounting the
// xterm host div (`containerRef`) along with everything else. The hook's
// xterm.js `Terminal` instance survives that unmount detached from any DOM
// node, so nothing re-attaches on bring-back — buffer frozen, socket writing
// invisibly, keyboard handler unreachable.
//
// `useTerminalSession` itself is mocked out entirely (it owns xterm.js/
// WebSocket/posthog wiring already covered by use-terminal-session.test.ts)
// so this file can focus purely on TerminalSessionView's own render
// structure: does the host div's DOM node survive a poppedOut toggle, and is
// visibility driven by CSS (`hidden`/`aria-hidden`) rather than mount/unmount?
//
// The mock hook calls a real `useRef` for `containerRef` — since it's invoked
// in the same hook slot on every render of the SAME component instance,
// React preserves that ref object across re-renders exactly like the real
// hook would. Capturing `containerRef.current` (the actual DOM node React
// assigns the ref to) lets the tests assert real node identity, not just
// object-reference stability of the ref container.

import { useRef } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type {
  ReopenTarget,
  UseTerminalSessionResult,
  TerminalSessionActions,
} from "./use-terminal-session";
import { RELAY_CLOSE, PREEMPTED_CLOSE_REASON, type TerminalConnectionState } from "@/lib/terminal/connection";
import type { BrowserLaunchPayload } from "@/lib/terminal/launch-mode";
import { E2EE_COPY } from "@/lib/terminal/e2ee-copy";
import { resolveTerminalPlatform } from "@/lib/terminal/platform";

vi.mock("./use-terminal-session", () => ({
  useTerminalSession: vi.fn(),
}));

import { useTerminalSession } from "./use-terminal-session";
import { TerminalSessionView } from "./terminal-session-view";
import type { SessionEntry } from "./terminal-tabs";

const mockedUseTerminalSession = vi.mocked(useTerminalSession);

// Captured on every mock hook invocation so tests can read the DOM node
// React actually attached to `containerRef` after a render.
let lastContainerRef: React.RefObject<HTMLDivElement | null> | null = null;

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

function installMockSession() {
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    // Same hook slot every render of the same fiber → React hands back the
    // SAME ref object it did last render, exactly like the real hook.
    const containerRef = useRef<HTMLDivElement | null>(null);
    lastContainerRef = containerRef;
    return {
      state: {
        status: "connected",
        sessionId: "sess-1",
        errorKind: null,
        endedReason: null,
        closeCode: null,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
      },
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
    };
  });
}

// Card cbe60db5 rework 10 (stuck-pairing watchdog, 2026-08-14 incident):
// installs the mock hook in the "legacy-waiting" condition
// (status: "waiting-to-pair", launchPhase: "idle") with a caller-supplied
// `pairingTimedOut` — standing in for whatever the real hook's watchdog
// effect (use-terminal-session.test.ts covers that timing logic directly)
// decided. This file only checks TerminalSessionView renders the right
// body for a given `pairingTimedOut` value and wires Retry correctly.
// Terminal P2 (E2EE) — same shape as installMockSession, but with a
// caller-supplied `notEncryptedYet`, standing in for whatever the real hook
// decided (use-terminal-session.test.ts covers that logic directly). Used to
// prove the chip/nudge actually key off this flag rather than always being
// on or off.
function installMockSessionWithE2eeState(notEncryptedYet: boolean) {
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    lastContainerRef = containerRef;
    return {
      state: {
        status: "connected",
        sessionId: "sess-1",
        errorKind: null,
        endedReason: null,
        closeCode: null,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
      },
      launchPhase: "idle",
      peerDegraded: false,
      helperVersion: null,
      notEncryptedYet,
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
    };
  });
}

function installMockWaitingSession(pairingTimedOut: boolean) {
  const actions = mockActions();
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    lastContainerRef = containerRef;
    return {
      state: {
        status: "waiting-to-pair",
        sessionId: "sess-1",
        errorKind: null,
        endedReason: null,
        closeCode: null,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
      },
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
      inputEnabled: false,
      platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: true,
      xtermReady: true,
      containerRef,
      pairingTimedOut,
      actions,
    };
  });
  return actions;
}

// Card cbe60db5 rework 6: installs the mock hook in an "error" state with a
// caller-supplied closeCode/closeReason, standing in for whatever
// isSameOwnerPreemptedClose (connection.ts) needs to discriminate a same-owner
// takeover from a genuine attach-rejection — this file never reaches into the
// real reducer/socket (that's use-terminal-session.test.ts / connection.test.ts);
// it only checks TerminalSessionView renders the right branch for a given state.
function installMockErrorSession(
  state: Partial<TerminalConnectionState> & {
    cwd?: string | null;
    claudeSessionId?: string | null;
    tryAgainReopens?: ReopenTarget;
  } = {},
) {
  const { cwd = null, claudeSessionId = null, tryAgainReopens = null, ...stateOverrides } = state;
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    lastContainerRef = containerRef;
    return {
      state: {
        status: "error",
        sessionId: "sess-1",
        errorKind: "duplicate",
        endedReason: null,
        closeCode: RELAY_CLOSE.DUP_BROWSER,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
        ...stateOverrides,
      },
      launchPhase: "idle",
      peerDegraded: false,
      helperVersion: null,
      notEncryptedYet: false,
      e2eeActive: false,
      pair: { sessionId: "sess-1", bridgeToken: "bridge-tok", browserToken: "browser-tok" },
      cwd,
      claudeSessionId,
      readOnly: false,
      autoAccept: false,
      remoteControlEarlyExit: false,
      inputEnabled: false,
      platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: true,
      xtermReady: true,
      containerRef,
      pairingTimedOut: false,
      actions: { ...mockActions(), tryAgainReopens: () => tryAgainReopens },
    };
  });
}

// Card cbe60db5 rework 9 (Bug A): installs the mock hook in a "session-ended"
// state with a caller-supplied endedReason/cwd/claudeSessionId, standing in
// for the ended session's own resume bookkeeping (use-terminal-session.ts's
// `sessionCwd`/`claudeSessionId`) — this file never reaches into the real
// reducer/socket, it only checks TerminalSessionView renders the right
// Resume-vs-Launch-again branch for a given state.
function installMockEndedSession(
  overrides: Partial<TerminalConnectionState> & {
    cwd?: string | null;
    claudeSessionId?: string | null;
    remoteControlEarlyExit?: boolean;
  } = {},
) {
  const { cwd = null, claudeSessionId = null, remoteControlEarlyExit = false, ...stateOverrides } = overrides;
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    lastContainerRef = containerRef;
    return {
      state: {
        status: "session-ended",
        sessionId: "sess-1",
        errorKind: null,
        endedReason: "idle",
        closeCode: 1000,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
        ...stateOverrides,
      },
      launchPhase: "idle",
      peerDegraded: false,
      helperVersion: null,
      notEncryptedYet: false,
      e2eeActive: false,
      pair: { sessionId: "sess-1", bridgeToken: "bridge-tok", browserToken: "browser-tok" },
      cwd,
      claudeSessionId,
      readOnly: false,
      autoAccept: false,
      remoteControlEarlyExit,
      inputEnabled: false,
      platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: true,
      xtermReady: true,
      containerRef,
      pairingTimedOut: false,
      actions: mockActions(),
    };
  });
}

function baseEntry(overrides: Partial<SessionEntry> = {}): SessionEntry {
  return {
    key: "tab-1",
    origin: "toolbar",
    createdAt: Date.now(),
    launchSeq: 0,
    launchPayload: null,
    ...overrides,
  };
}

function renderView(
  poppedOut: boolean,
  onRetryReconnect?: (sid: string) => void,
  entryOverrides: Partial<SessionEntry> = {},
) {
  return render(
    <TerminalSessionView
      entry={baseEntry(entryOverrides)}
      descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
      label="Session 1"
      isActive
      expanded
      onRequestExpand={vi.fn()}
      autoConnectWhenExpanded={false}
      onReportSummary={vi.fn()}
      onRegisterActions={vi.fn()}
      onAnnounce={vi.fn()}
      poppedOut={poppedOut}
      onBringBack={vi.fn()}
      onRetryReconnect={onRetryReconnect}
    />,
  );
}

function renderErrorView(
  onReconnectTakenOver: (sid: string) => void = vi.fn(),
  onCapExceeded?: () => void,
  extra: {
    onBrowseSessions?: () => void;
    onResumeEndedSession?: (payload: BrowserLaunchPayload, sid: string | null) => void;
    wakeResume?: { cwd: string; claudeSessionId: string | null } | null;
    capList?: import("./terminal-session-view").CapListProps | null;
  } = {},
) {
  return render(
    <TerminalSessionView
      entry={baseEntry()}
      descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
      label="Session 1"
      isActive
      expanded
      onRequestExpand={vi.fn()}
      autoConnectWhenExpanded={false}
      onReportSummary={vi.fn()}
      onRegisterActions={vi.fn()}
      onAnnounce={vi.fn()}
      onReconnectTakenOver={onReconnectTakenOver}
      onCapExceeded={onCapExceeded}
      capList={extra.capList}
      onBrowseSessions={extra.onBrowseSessions}
      onResumeEndedSession={extra.onResumeEndedSession}
      wakeResume={extra.wakeResume}
    />,
  );
}

function renderEndedView(
  onResumeEndedSession: (payload: BrowserLaunchPayload, sid: string | null) => void = vi.fn(),
  onBrowseSessions?: () => void,
  entryOverrides: Partial<SessionEntry> = {},
) {
  return render(
    <TerminalSessionView
      entry={baseEntry(entryOverrides)}
      descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
      label="Session 1"
      isActive
      expanded
      onRequestExpand={vi.fn()}
      autoConnectWhenExpanded={false}
      onReportSummary={vi.fn()}
      onRegisterActions={vi.fn()}
      onAnnounce={vi.fn()}
      onResumeEndedSession={onResumeEndedSession}
      onBrowseSessions={onBrowseSessions}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  lastContainerRef = null;
});

describe("TerminalSessionView — pop-out host mounting", () => {
  it("preserves the terminal host element's identity across a poppedOut true→false toggle", () => {
    installMockSession();
    const { rerender } = renderView(false);
    const hostBeforePopout = lastContainerRef?.current;
    expect(hostBeforePopout).not.toBeNull();

    rerender(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        poppedOut
        onBringBack={vi.fn()}
      />,
    );
    const hostWhilePoppedOut = lastContainerRef?.current;

    rerender(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        poppedOut={false}
        onBringBack={vi.fn()}
      />,
    );
    const hostAfterBringBack = lastContainerRef?.current;

    // The bug this guards against: the old poppedOut early-return replaced
    // the whole subtree, so the host div was a genuinely NEW DOM node after
    // every toggle. It must now be the SAME node throughout.
    expect(hostWhilePoppedOut).toBe(hostBeforePopout);
    expect(hostAfterBringBack).toBe(hostBeforePopout);
  });

  it("keeps the host div in the document (merely hidden) while poppedOut, and shows the placeholder", () => {
    installMockSession();
    renderView(true);

    expect(screen.getByText("Popped out")).toBeInTheDocument();
    expect(
      screen.getByText(/Running in another window/),
    ).toBeInTheDocument();

    const host = lastContainerRef?.current ?? null;
    expect(host).not.toBeNull();
    // Still mounted in the document...
    expect(document.body.contains(host)).toBe(true);
    // ...but under an ancestor the component has explicitly hidden.
    expect(host?.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("shows the host (not hidden) and hides the placeholder once poppedOut is false", () => {
    installMockSession();
    renderView(false);

    const host = lastContainerRef?.current ?? null;
    expect(host).not.toBeNull();
    expect(document.body.contains(host)).toBe(true);
    // Nothing between the host and the outer (visible, active-tab) wrapper is
    // aria-hidden — the normal body is the one showing.
    expect(host?.closest('[aria-hidden="true"]')).toBeNull();

    // The placeholder text is still in the DOM (never unmounted — see the
    // component's "always mounted, CSS hidden" idiom) but sits behind an
    // aria-hidden wrapper.
    const placeholder = screen.getByText("Popped out");
    expect(placeholder.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("does not size the popped-out placeholder to the dock's `--vc-term-dock-h` — it must size to its own content so the dock (and the board's reserved padding) shrinks when popped out (card 534d2049 AC3)", () => {
    installMockSession();
    renderView(true);

    const placeholder = screen.getByTestId("popped-out-placeholder");
    // The live face's terminal body (h-[var(--vc-term-dock-h,38vh)]) is what
    // used to be mirrored here — reusing it was the exact reason popping out
    // never gave the board any height back. The placeholder must have no
    // fixed/dock-linked height at all, only natural content sizing.
    expect(placeholder.className).not.toContain("--vc-term-dock-h");
    expect(placeholder.className).not.toMatch(/\bh-\[/);
    expect(placeholder.className).not.toMatch(/\bmin-h-\[/);
  });
});

// Card cbe60db5 rework 6 (Nick's field-test item 4): the abandoned tab a
// same-owner reconnect took over used to show the alarming, wrongly-worded
// "This session is already open elsewhere" error. These pin the calm branch
// to the discriminated "takeover" state only, and confirm the genuine
// attach-rejection error is completely unchanged.
describe("TerminalSessionView — same-owner takeover state", () => {
  it("renders the calm 'Taken over' state — no Error text — and wires Reconnect here to the sid", () => {
    const onReconnectTakenOver = vi.fn();
    installMockErrorSession({ closeCode: RELAY_CLOSE.DUP_BROWSER, closeReason: PREEMPTED_CLOSE_REASON });
    renderErrorView(onReconnectTakenOver);

    expect(screen.getByText("This session was taken over in another tab.")).toBeInTheDocument();
    // The header pill: a neutral "Taken over" label, never the rose "Error".
    expect(screen.getAllByText("Taken over").length).toBeGreaterThan(0);
    expect(screen.queryByText("Error")).not.toBeInTheDocument();
    expect(screen.queryByText(/already open elsewhere/)).not.toBeInTheDocument();

    // Exactly one action, and it reattaches THIS sid via the reconnect/
    // take-over flow — not "Try again" (that button belongs to the honest
    // error state only).
    expect(screen.queryByText("Try again")).not.toBeInTheDocument();
    const button = screen.getByRole("button", { name: /Reconnect here/ });
    fireEvent.click(button);
    expect(onReconnectTakenOver).toHaveBeenCalledWith("sess-1");
  });

  it("keeps the genuine attach-rejection error state and copy unchanged — no takeover framing", () => {
    const onReconnectTakenOver = vi.fn();
    // Same 4001 code, but the relay's real "someone else already has this"
    // rejection reason — not the same-owner preemption signal.
    installMockErrorSession({ closeCode: RELAY_CLOSE.DUP_BROWSER, closeReason: "session already attached (single-attach)" });
    renderErrorView(onReconnectTakenOver);

    expect(screen.getByText("This session is already open elsewhere")).toBeInTheDocument();
    expect(
      screen.getByText("Another browser tab is already attached to this session. Close it, then launch again."),
    ).toBeInTheDocument();
    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.queryByText("Taken over")).not.toBeInTheDocument();
    expect(screen.queryByText(/taken over in another tab/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reconnect here/ })).not.toBeInTheDocument();

    // The existing "Try again" affordance is untouched.
    const tryAgain = screen.getByRole("button", { name: /Try again/ });
    fireEvent.click(tryAgain);
    expect(onReconnectTakenOver).not.toHaveBeenCalled();
  });

  it("also treats a missing close reason (older relay / raw abnormal close) as the honest error, not a guess", () => {
    installMockErrorSession({ closeCode: RELAY_CLOSE.DUP_BROWSER, closeReason: null });
    renderErrorView();

    expect(screen.getByText("This session is already open elsewhere")).toBeInTheDocument();
    expect(screen.queryByText("Taken over")).not.toBeInTheDocument();
  });

  // Ghost-sessions fix B: a genuine bad/tampered token during FIRST
  // establishment must still show the scary verify error — only a refused
  // RECONNECT to a previously-live session (see the "reconnect-failed" ended
  // copy above) gets the calm treatment.
  it("still shows the verify-error copy for a genuine bad-token failure (first establishment)", () => {
    installMockErrorSession({ errorKind: "bad-token", closeCode: RELAY_CLOSE.BAD_TOKEN, closeReason: null });
    renderErrorView();

    expect(screen.getByText("Couldn't verify this session")).toBeInTheDocument();
    expect(screen.getByText("The session couldn't be verified. Try again.")).toBeInTheDocument();
  });

  // Ghost-sessions fix C: a cap refusal (409 cap_exceeded) used to dispatch the
  // same generic errorKind as any other mint failure, so the persistent pane
  // always said "check your connection" — wrong when the real reason was
  // "you're already running the max". Pins the pane's own copy, separate from
  // the toast (covered in use-terminal-session.test.ts).
  it("renders cap-specific copy — not the generic connection-check message — for errorKind cap-reached", () => {
    installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null });
    renderErrorView();

    expect(screen.getByText("You're at your session limit")).toBeInTheDocument();
    expect(screen.getByText(/end one to start another/i)).toBeInTheDocument();
    expect(screen.getByText(/My sessions/)).toBeInTheDocument();
    expect(screen.queryByText(/check your connection/i)).not.toBeInTheDocument();
  });

  // Card 695c2c54: the pane shows the number the refusing route itself
  // reported — a deliberately non-default cap proves state.refusalCap wins
  // over the client's configured default (5).
  it("renders the server-supplied cap number when the refusal carried one", () => {
    installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null, refusalCap: 3 });
    renderErrorView();

    expect(screen.getByText(/3 terminals running/)).toBeInTheDocument();
  });

  // Card 695c2c54: the pane's copy names the fix — this button IS the fix,
  // wired to the same My-sessions opener the cap toast uses, and still
  // available long after the toast has auto-dismissed.
  it("offers a working 'View my sessions' button on the cap-reached pane", () => {
    installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null });
    const onCapExceeded = vi.fn();
    renderErrorView(vi.fn(), onCapExceeded);

    const button = screen.getByRole("button", { name: "View my sessions" });
    fireEvent.click(button);
    expect(onCapExceeded).toHaveBeenCalled();
  });

  // Card 1142: the limit screen lists the running sessions it is counting.
  describe("limit screen session list (card 1142)", () => {
    const mk = (sid: string, ideaId: string, ideaTitle: string, openHere: boolean) => ({
      sid,
      ideaId,
      ideaTitle,
      taskId: null,
      taskTitle: null,
      machineLabel: "Mac",
      cwd: "/p/x",
      claudeSessionId: null,
      createdAt: new Date().toISOString(),
      status: "active" as const,
      endedAt: null,
      displayName: null,
      openHere,
    });
    const groups = [
      { ideaId: "idea-1", ideaTitle: "Board A", isCurrent: true, rows: [mk("s1", "idea-1", "Board A", true), mk("s2", "idea-1", "Board A", false)] },
      { ideaId: "idea-2", ideaTitle: "Board B", isCurrent: false, rows: [mk("s3", "idea-2", "Board B", false)] },
    ];

    it("shows the not-open count, board headers, open-here rows and Reconnect buttons", () => {
      installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null });
      renderErrorView(vi.fn(), vi.fn(), {
        capList: { groups, notOpenHereCount: 2, roomAvailable: false, onReconnect: vi.fn(), onEnd: vi.fn(async () => {}) },
      });
      expect(screen.getByText("2 of them aren't open in this window.")).toBeInTheDocument();
      expect(screen.getByText("Board B")).toBeInTheDocument();
      expect(screen.getByText(/this board/)).toBeInTheDocument();
      expect(screen.getAllByText("open in this window")).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: /^Reconnect:/ })).toHaveLength(2);
      // Rows with no name read as when they started, never "No card" or a piece of the id.
      expect(screen.getAllByText(/^Session · \d/)).toHaveLength(3);
      expect(screen.queryByText("No card")).not.toBeInTheDocument();
      expect(screen.queryByText(/There's room now/)).not.toBeInTheDocument();
      expect(screen.queryByText(/End one from My sessions/)).not.toBeInTheDocument();
    });

    it("End calls onEnd for that session only; room-now line makes Try again primary", () => {
      installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null });
      const onEnd = vi.fn(async () => {});
      renderErrorView(vi.fn(), vi.fn(), {
        capList: { groups, notOpenHereCount: 2, roomAvailable: true, onReconnect: vi.fn(), onEnd },
      });
      fireEvent.click(screen.getAllByRole("button", { name: /^End session:/ })[2]);
      expect(onEnd).toHaveBeenCalledWith("s3");
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/There's room now/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Try again/ }).className).toContain("bg-emerald-500");
      // The outline look's own dark background wins over the green in dark mode.
      expect(screen.getByRole("button", { name: /Try again/ }).className).not.toContain("dark:bg-");
    });

    it("falls back to the old wording and View my sessions button with an empty list", () => {
      installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null });
      renderErrorView(vi.fn(), vi.fn(), {
        capList: { groups: [], notOpenHereCount: 0, roomAvailable: false, onReconnect: vi.fn(), onEnd: vi.fn(async () => {}) },
      });
      expect(screen.getByText(/End one from My sessions/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "View my sessions" })).toBeInTheDocument();
    });
  });

  it("renders no 'View my sessions' button without a handler, or on non-cap errors", () => {
    installMockErrorSession({ errorKind: "cap-reached", closeCode: null, closeReason: null });
    renderErrorView(); // no onCapExceeded wired (e.g. a host that has no My-sessions panel)
    expect(screen.queryByRole("button", { name: "View my sessions" })).not.toBeInTheDocument();
    cleanup();

    installMockErrorSession({ errorKind: "session-mint-failed", closeCode: null, closeReason: null });
    renderErrorView(vi.fn(), vi.fn());
    expect(screen.queryByRole("button", { name: "View my sessions" })).not.toBeInTheDocument();
  });
});

// Card cbe60db5 rework 9 (Bug A, Nick's field test 2026-08-14): a timed-out
// session's only option used to be a blind "Launch again" mint, with no way
// back to the conversation that just ended. These pin the new "Resume this
// conversation" primary action for the non-user endings we know a
// cwd/claudeSessionId for, its graceful fallback when we don't, and that a
// deliberate user End never offers it.
describe("TerminalSessionView — Remote Control early-exit line (task 5c8969cc §4)", () => {
  const HINT =
    'Claude Code stopped straight away — if it\'s out of date, run "claude update", or turn off Remote Control in Settings.';

  it("renders the hint directly under the existing ended message", () => {
    installMockEndedSession({ endedReason: "remote", remoteControlEarlyExit: true });
    renderEndedView();
    const hint = screen.getByTestId("remote-control-early-exit");
    expect(hint).toHaveTextContent(HINT);
    expect(hint).toHaveClass("max-w-md", "text-[13px]", "text-zinc-400");
    expect(hint.previousElementSibling).toHaveTextContent("Claude Code on your machine stopped. The scrollback above is kept.");
  });

  it("leaves the existing title and message unchanged", () => {
    installMockEndedSession({ endedReason: "remote", remoteControlEarlyExit: true });
    renderEndedView();
    // The title also appears in the status pill, so check the panel's own copy.
    const message = screen.getByText("Claude Code on your machine stopped. The scrollback above is kept.");
    expect(message.previousElementSibling).toHaveTextContent(/^Session ended$/);
  });

  it("shows no hint when the flag is false", () => {
    installMockEndedSession({ endedReason: "remote", remoteControlEarlyExit: false });
    renderEndedView();
    expect(screen.queryByTestId("remote-control-early-exit")).not.toBeInTheDocument();
  });

  it("shows no hint while popped out", () => {
    installMockEndedSession({ endedReason: "remote", remoteControlEarlyExit: true });
    renderView(true);
    expect(screen.queryByTestId("remote-control-early-exit")).not.toBeInTheDocument();
  });
});

describe("TerminalSessionView — session-ended resume (Bug A)", () => {
  it.each(["claude", "codex", "antigravity"] as const)("resumes a %s conversation in the same program", (agent) => {
    const onResumeEndedSession = vi.fn();
    installMockEndedSession({ endedReason: "max-duration", cwd: "/projects/recipe-box", claudeSessionId: "conv-1" });
    renderEndedView(onResumeEndedSession, undefined, { agent });
    fireEvent.click(screen.getByRole("button", { name: /Resume this conversation/ }));
    expect(onResumeEndedSession).toHaveBeenCalledWith(expect.objectContaining({ resumeId: "conv-1", agent }), "sess-1");
  });

  it("offers Resume as the primary action for an idle ending with a known cwd + claudeSessionId, wired with the exact-conversation payload shape", () => {
    const onResumeEndedSession = vi.fn();
    installMockEndedSession({
      endedReason: "idle",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderEndedView(onResumeEndedSession);

    const resumeButton = screen.getByRole("button", { name: /Resume this conversation/ });
    fireEvent.click(resumeButton);
    expect(onResumeEndedSession).toHaveBeenCalledWith(
      {
        resume: undefined,
        resumeId: "claude-conv-abc",
        cwd: "/Users/nick/projects/vibe-coding-ideas",
        taskId: undefined,
        taskTitle: undefined,
        ideaId: undefined,
        agent: "claude",
      },
      "sess-1",
    );

    // The blind mint stays available too, but relabelled so it's never
    // confused with Resume.
    expect(screen.getByRole("button", { name: /Start fresh/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Start again$/ })).not.toBeInTheDocument();
  });

  it("falls back to the legacy --continue shape (resume:true, no resumeId) when only cwd is known", () => {
    const onResumeEndedSession = vi.fn();
    installMockEndedSession({
      endedReason: "max-duration",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: null,
    });
    renderEndedView(onResumeEndedSession);

    fireEvent.click(screen.getByRole("button", { name: /Resume this conversation/ }));
    expect(onResumeEndedSession).toHaveBeenCalledWith(
      {
        resume: true,
        resumeId: undefined,
        cwd: "/Users/nick/projects/vibe-coding-ideas",
        taskId: undefined,
        taskTitle: undefined,
        ideaId: undefined,
        agent: "claude",
      },
      "sess-1",
    );
  });

  it("carries this tab's own recorded board (entry.ideaId) so the dock can route a resume of an already-mis-filed session back to its true board (propagation fix, bug 62e57071)", () => {
    const onResumeEndedSession = vi.fn();
    installMockEndedSession({
      endedReason: "idle",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderEndedView(onResumeEndedSession, undefined, { ideaId: "idea-other-board" });

    fireEvent.click(screen.getByRole("button", { name: /Resume this conversation/ }));
    expect(onResumeEndedSession).toHaveBeenCalledWith(
      expect.objectContaining({ ideaId: "idea-other-board" }),
      "sess-1",
    );
  });

  it("gives the session its automatic name, and a resume carries it on (card e90cd22f)", () => {
    const onResumeEndedSession = vi.fn();
    installMockEndedSession({ endedReason: "idle", cwd: "/projects/recipe-box", claudeSessionId: "claude-conv-abc" });
    renderEndedView(onResumeEndedSession, undefined, { autoName: "List sharing" });

    expect(mockedUseTerminalSession).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ autoName: "List sharing" }));
    fireEvent.click(screen.getByRole("button", { name: /Resume this conversation/ }));
    expect(onResumeEndedSession).toHaveBeenCalledWith(expect.objectContaining({ autoName: "List sharing" }), "sess-1");
  });

  it("hides Resume entirely and keeps the plain 'Start again' button when no cwd is known (legacy pre-0.3.3 session)", () => {
    installMockEndedSession({ endedReason: "idle", cwd: null, claudeSessionId: null });
    renderEndedView();

    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Start again$/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start fresh/ })).not.toBeInTheDocument();
  });

  it("never offers Resume for a deliberate user-initiated end, even with a known cwd + claudeSessionId", () => {
    installMockEndedSession({
      endedReason: "user",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderEndedView();

    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Start again$/ })).toBeInTheDocument();
  });

  // Bug cbe60db5-followup-2 (low-medium): the ended panel had no path to a
  // user's other live/recent sessions in either button configuration
  // (Resume+Start-fresh, or Launch-again-alone). The callback it fires is
  // deliberately NOT onCapExceeded's "My sessions" trigger any more (Nick's
  // field report 2026-08-19) — that panel is running-only, so it could never
  // show the ended sessions this link's wording promises. The dock now points
  // it at the chooser; see terminal-dock.test.tsx for that half.
  it("renders a 'View my other sessions' link that calls onBrowseSessions, alongside the Resume+Start-fresh buttons", () => {
    const onBrowseSessions = vi.fn();
    installMockEndedSession({
      endedReason: "idle",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderEndedView(vi.fn(), onBrowseSessions);

    const link = screen.getByRole("button", { name: /View my other sessions/ });
    fireEvent.click(link);
    expect(onBrowseSessions).toHaveBeenCalledTimes(1);
  });

  it("also renders the link alongside the plain 'Start again' button (no cwd known)", () => {
    const onBrowseSessions = vi.fn();
    installMockEndedSession({ endedReason: "idle", cwd: null, claudeSessionId: null });
    renderEndedView(vi.fn(), onBrowseSessions);

    expect(screen.getByRole("button", { name: /View my other sessions/ })).toBeInTheDocument();
  });

  // Ghost-sessions fix B: a wake-reconnect refused 4006 now maps to
  // endedReason "reconnect-failed" (connection.ts's mapCloseCode) instead of
  // errorKind "bad-token" — this pins that the ended panel renders the calm
  // "ended while you were away" copy for it, not the scary verify-error copy
  // ("Couldn't verify this session", pinned separately below for the genuine
  // first-establishment case).
  it("renders the calm 'reconnect-failed' copy, not a scary verify-error, for a refused wake-reconnect", () => {
    installMockEndedSession({ endedReason: "reconnect-failed", cwd: null, claudeSessionId: null });
    renderEndedView();

    expect(screen.getByText("This session ended")).toBeInTheDocument();
    expect(
      screen.getByText(
        "We couldn't reattach in time after the connection dropped. Your saved work is safe — start a new session to pick things back up.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Couldn't verify this session")).not.toBeInTheDocument();
  });

  it("omits the link entirely when onBrowseSessions isn't wired (matches the optional-callback-gated-UI pattern used elsewhere in this file)", () => {
    installMockEndedSession({
      endedReason: "idle",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderEndedView();

    expect(screen.queryByRole("button", { name: /View my other sessions/ })).not.toBeInTheDocument();
  });
});

// Card dccd6c95 (sleep/resume routing — "Sleeping the Mac kills the session
// with no way back"): the generic error panel used to be a dead end whose
// only action ("Try again") started an unrelated session. These pin the
// two additions: the same "View my other sessions" escape hatch the
// ended/integrity-failed panels already have, and a Resume affordance that
// reuses the ended panel's EXACT copy/payload machinery whenever this tab
// still knows its own cwd (from the hook directly, or from the dock's
// wake-recheck fallback) — never on owner-mismatch. Since card 00a803b6 it
// shows only when "Try again" wouldn't reopen that conversation itself.
describe("TerminalSessionView — generic error panel escape hatches (card dccd6c95)", () => {
  it("renders the 'View my other sessions' link on a generic error and fires onBrowseSessions", () => {
    const onBrowseSessions = vi.fn();
    installMockErrorSession({ errorKind: "session-mint-failed" });
    renderErrorView(vi.fn(), undefined, { onBrowseSessions });

    const link = screen.getByRole("button", { name: /View my other sessions/ });
    fireEvent.click(link);
    expect(onBrowseSessions).toHaveBeenCalledTimes(1);
  });

  it("omits the browse link when onBrowseSessions isn't wired (e.g. the pop-out window)", () => {
    installMockErrorSession({ errorKind: "session-mint-failed" });
    renderErrorView();

    expect(screen.queryByRole("button", { name: /View my other sessions/ })).not.toBeInTheDocument();
  });

  it("offers Resume as the primary action, above 'Try again', when Try again would start something else", () => {
    const onResumeEndedSession = vi.fn();
    installMockErrorSession({
      errorKind: "session-mint-failed",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderErrorView(vi.fn(), undefined, { onResumeEndedSession });

    const resumeButton = screen.getByRole("button", { name: /Resume this conversation/ });
    fireEvent.click(resumeButton);
    expect(onResumeEndedSession).toHaveBeenCalledWith(
      {
        resume: undefined,
        resumeId: "claude-conv-abc",
        cwd: "/Users/nick/projects/vibe-coding-ideas",
        taskId: undefined,
        taskTitle: undefined,
        ideaId: undefined,
        agent: "claude",
      },
      "sess-1",
    );
    expect(screen.getByRole("button", { name: /Try again/ }).className).not.toContain("bg-emerald-500");
  });

  // Card 00a803b6.
  it.each([
    ["the same conversation and folder", { resumeId: "conv-1", cwd: "/p" }, false],
    ["another conversation", { resumeId: "conv-2", cwd: "/p" }, true],
    ["the same conversation with no folder known", { resumeId: "conv-1", cwd: null }, true],
    ["the last one in the folder instead", { resumeId: null, cwd: "/p" }, true],
  ])("Try again reopening %s", (_what, reopens, resumeShown) => {
    installMockErrorSession({ errorKind: "relay-unreachable", cwd: "/p", claudeSessionId: "conv-1", tryAgainReopens: reopens });
    renderErrorView(vi.fn(), undefined, { onResumeEndedSession: vi.fn() });

    expect(!!screen.queryByRole("button", { name: /Resume this conversation/ })).toBe(resumeShown);
    const tryAgain = screen.getByRole("button", { name: /Try again/ });
    expect(tryAgain.className.includes("bg-emerald-500")).toBe(!resumeShown);
    if (!resumeShown) expect(tryAgain.className).not.toContain("dark:bg-");
  });

  it("falls back to the dock's wake-recheck resume material when this tab's own hook state has no cwd", () => {
    const onResumeEndedSession = vi.fn();
    installMockErrorSession({ errorKind: "session-mint-failed", cwd: null, claudeSessionId: null });
    renderErrorView(vi.fn(), undefined, {
      onResumeEndedSession,
      wakeResume: { cwd: "/Users/nick/projects/other-idea", claudeSessionId: null },
    });

    fireEvent.click(screen.getByRole("button", { name: /Resume this conversation/ }));
    expect(onResumeEndedSession).toHaveBeenCalledWith(
      expect.objectContaining({ resume: true, resumeId: undefined, cwd: "/Users/nick/projects/other-idea" }),
      "sess-1",
    );
  });

  it("hides Resume when neither this tab's own state nor wake-recheck knows a cwd", () => {
    installMockErrorSession({ errorKind: "session-mint-failed", cwd: null, claudeSessionId: null });
    renderErrorView(vi.fn(), undefined, { onResumeEndedSession: vi.fn() });

    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeInTheDocument();
  });

  it("never offers Resume for an owner-mismatch error, even with a known cwd", () => {
    installMockErrorSession({
      errorKind: "owner-mismatch",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderErrorView(vi.fn(), undefined, { onResumeEndedSession: vi.fn() });

    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    // owner-mismatch also hides "Try again" already (pre-existing behaviour,
    // see canLaunch's `state.errorKind !== "owner-mismatch"` guard) — pinned
    // here too so this test fails loudly if that guard ever regresses.
    expect(screen.queryByRole("button", { name: /Try again/ })).not.toBeInTheDocument();
  });

  // QA rework: a session-limit refusal (cap-reached) leaves an EARLIER tab's
  // hook state still holding its own sessionCwd (set before the cap ever
  // hit) — so without this guard the cap pane could show "Resume this
  // conversation" right next to its own "View my sessions" button, and
  // clicking Resume would just re-fire the identical capped mint. Never
  // offered here, even with both sessionCwd AND wake-recheck material
  // present — mirrors the owner-mismatch exclusion above.
  it("never offers Resume for a cap-reached error, even with a known cwd and wake-recheck material", () => {
    installMockErrorSession({
      errorKind: "cap-reached",
      cwd: "/Users/nick/projects/vibe-coding-ideas",
      claudeSessionId: "claude-conv-abc",
    });
    renderErrorView(vi.fn(), vi.fn(), {
      onResumeEndedSession: vi.fn(),
      wakeResume: { cwd: "/Users/nick/projects/other-idea", claudeSessionId: null },
    });

    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    // The cap pane's own dedicated action is untouched.
    expect(screen.getByRole("button", { name: "View my sessions" })).toBeInTheDocument();
  });

  // Same rework: the cap pane's "View my sessions" button (card 695c2c54)
  // already covers what "View my other sessions" promises here — showing
  // both would be a redundant duplicate action.
  it("omits the duplicate 'View my other sessions' link on cap-reached when the dedicated cap button is showing", () => {
    const onCapExceeded = vi.fn();
    const onBrowseSessions = vi.fn();
    installMockErrorSession({ errorKind: "cap-reached" });
    renderErrorView(vi.fn(), onCapExceeded, { onBrowseSessions });

    expect(screen.getByRole("button", { name: "View my sessions" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /View my other sessions/ })).not.toBeInTheDocument();
  });

  // But when the host has no My-sessions panel wired (onCapExceeded
  // omitted — e.g. the pop-out window), the browse link is the only escape
  // hatch left, so it must still render rather than vanish entirely.
  it("keeps the 'View my other sessions' link on cap-reached when onCapExceeded isn't wired", () => {
    const onBrowseSessions = vi.fn();
    installMockErrorSession({ errorKind: "cap-reached" });
    renderErrorView(vi.fn(), undefined, { onBrowseSessions });

    expect(screen.queryByRole("button", { name: "View my sessions" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /View my other sessions/ })).toBeInTheDocument();
  });
});

// Card cbe60db5 rework 10 (stuck-pairing watchdog, 2026-08-14 incident): a
// session stuck on "Waiting for your machine to attach" (legacy-waiting)
// used to have no timeout at all. Once the hook's watchdog reports
// `pairingTimedOut`, the body must swap to the existing TimeoutPanel's
// "returning" copy — reusing it exactly, not the open-ended waiting panel.
// The watchdog's OWN timing (does it actually fire after RECONNECT_GRACE_MS,
// does the opt-out manual flow ever arm it) is covered in
// use-terminal-session.test.ts; this file only checks the presentational
// swap and the Retry wiring, same division of labour as every other view
// test in here.
//
// Reconnect-relaunch fix: Retry used to be wired to a blind fresh
// connect({autoLaunch:true}) — minting an entirely unrelated NEW session
// instead of re-attempting the one stuck on screen. It's now wired to
// `onRetryReconnect` (terminal-dock.tsx's performReattach, the SAME reattach
// flow "My sessions"/chooser Reconnect use) with a defensive fallback to the
// old connect() behaviour for a caller that doesn't wire it.
describe("TerminalSessionView — stuck-pairing watchdog timeout panel", () => {
  it("shows the normal 'Waiting for your machine to attach' panel while pairingTimedOut is false", () => {
    installMockWaitingSession(false);
    renderView(false);

    expect(screen.getByText("Waiting for your machine to attach")).toBeInTheDocument();
    expect(screen.queryByText("Couldn’t reach the helper on this Mac")).not.toBeInTheDocument();
  });

  it("swaps to the TimeoutPanel's 'returning' copy once pairingTimedOut is true, wiring Retry to re-attempt the ORIGINAL sid", () => {
    const actions = installMockWaitingSession(true);
    const onRetryReconnect = vi.fn();
    renderView(false, onRetryReconnect);

    // The existing "returning" variant's copy, reused exactly — not the
    // open-ended legacy-waiting text.
    expect(screen.getByText("Couldn’t reach the helper on this Mac")).toBeInTheDocument();
    expect(screen.queryByText("Waiting for your machine to attach")).not.toBeInTheDocument();
    expect(screen.queryByText("Didn’t connect yet")).not.toBeInTheDocument();

    const retry = screen.getByRole("button", { name: /Retry/ });
    fireEvent.click(retry);
    // The stuck session's own sid ("sess-1", installMockWaitingSession's pair)
    // — never a blind fresh mint, which orphans the stuck session and burns a
    // new cap slot for no reason (the bug this fixes).
    expect(onRetryReconnect).toHaveBeenCalledWith("sess-1");
    expect(actions.connect).not.toHaveBeenCalled();
    expect(actions.reconnectNow).not.toHaveBeenCalled();
  });

  it("falls back to a fresh connect({autoLaunch:true}) when no reattach handler is wired (defensive)", () => {
    const actions = installMockWaitingSession(true);
    renderView(false); // no onRetryReconnect passed

    const retry = screen.getByRole("button", { name: /Retry/ });
    fireEvent.click(retry);
    // Card 6b2cb8ac: with the tab's own agent (Claude when none was recorded).
    expect(actions.connect).toHaveBeenCalledWith({ autoLaunch: true, agent: "claude" });
  });
});

// ── agent chip (Nick, 7 Sep 2026) ────────────────────────────────────────
// Every in-browser session names its agent in the panel header — Claude Code
// as well as Codex — and the old per-agent tab-strip pill and the "Auto mode"
// header chip were both removed as redundant.

function installMockSessionWithStatus(status: TerminalConnectionState["status"], autoAccept: boolean) {
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    return {
      state: {
        status,
        sessionId: "sess-1",
        errorKind: null,
        endedReason: null,
        closeCode: null,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
      },
      launchPhase: "idle",
      peerDegraded: false,
      helperVersion: null,
      notEncryptedYet: false,
      e2eeActive: false,
      pair: { sessionId: "sess-1", bridgeToken: "bridge-tok", browserToken: "browser-tok" },
      cwd: null,
      claudeSessionId: null,
      readOnly: false,
      autoAccept,
      remoteControlEarlyExit: false,
      inputEnabled: true,
      platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: true,
      xtermReady: true,
      containerRef,
      pairingTimedOut: false,
      actions: mockActions(),
    };
  });
}

describe("TerminalSessionView — agent chip (Nick, 7 Sep 2026)", () => {
  it("names a Codex session in the panel header", () => {
    installMockSessionWithStatus("connected", true);
    renderView(false, undefined, { agent: "codex" });
    expect(screen.getByText("Codex")).toBeInTheDocument();
  });

  it("names a Claude Code session in the panel header (previously unlabelled)", () => {
    installMockSessionWithStatus("connected", true);
    renderView(false, undefined, { agent: "claude" });
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
  });

  it("defaults a legacy entry with no recorded agent to Claude Code", () => {
    installMockSessionWithStatus("connected", true);
    renderView(false); // no agent override
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
  });

  it("no longer shows the 'Auto mode' header chip, even when launched with auto-accept", () => {
    installMockSessionWithStatus("connected", true);
    renderView(false, undefined, { agent: "claude" });
    expect(screen.queryByText("Auto mode")).not.toBeInTheDocument();
  });
});

// Nick, 2026-08-25: "When I close the last terminal, and the panel correctly
// collapses, when I open it I see [the one-time setup wizard]". The dock
// replaces the last-closed tab with a pristine entry whose paired
// auto-connect is deliberately suppressed (ending a session must never
// relaunch one), so the hook sits at idle + paired — and resolveDockView
// used to send that straight to the install wizard. It now renders a
// resting "Ready" screen whose primary button is the same connect the
// wizard's own Connect fires.
describe("TerminalSessionView — idle + paired shows the Ready screen, not the install wizard", () => {
  function installMockIdlePairedSession() {
    const actions = mockActions();
    mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
      const containerRef = useRef<HTMLDivElement | null>(null);
      lastContainerRef = containerRef;
      return {
        state: { status: "idle", sessionId: null, errorKind: null, endedReason: null, closeCode: null, closeReason: null, refusalCap: null, endedDetail: null },
        launchPhase: "idle",
        peerDegraded: false,
        helperVersion: null,
        notEncryptedYet: false,
        e2eeActive: false,
        pair: null,
        cwd: null,
        claudeSessionId: null,
        readOnly: false,
        autoAccept: false,
        remoteControlEarlyExit: false,
        inputEnabled: false,
        platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
        paired: true,
        xtermReady: true,
        containerRef,
        pairingTimedOut: false,
        actions,
      };
    });
    return actions;
  }

  function renderIdleView(onBrowseSessions?: () => void) {
    return render(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        onBrowseSessions={onBrowseSessions}
      />,
    );
  }

  it("renders the Ready screen and NOT the download/setup wizard for a paired Mac", () => {
    installMockIdlePairedSession();
    renderIdleView();
    expect(screen.getByTestId("ready-panel")).toBeInTheDocument();
    expect(screen.queryByText(/Download for Mac/)).not.toBeInTheDocument();
    expect(screen.queryByText(/one-time setup/i)).not.toBeInTheDocument();
  });

  // Card cbc28975: the overlay centres its content in a scrolling box. Plain
  // `justify-center` pushes content that is taller than the box off the TOP
  // where scrolling can't reach it; `justify-center-safe` centres only when
  // it fits and otherwise starts at the top and scrolls.
  it("the first-run overlay scrolls and only centres when the content fits", () => {
    installMockIdlePairedSession();
    renderIdleView();
    const overlay = screen.getByTestId("ready-panel").closest(".absolute.inset-0") as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(overlay.className).toContain("overflow-y-auto");
    expect(overlay.className).toContain("justify-center-safe");
    expect(overlay.className.split(/\s+/)).not.toContain("justify-center");
  });

  it("'Start new session' fires the same connect the wizard's Connect does; the browse link opens the chooser", () => {
    const actions = installMockIdlePairedSession();
    const onBrowseSessions = vi.fn();
    renderIdleView(onBrowseSessions);
    fireEvent.click(screen.getByRole("button", { name: "Start new session" }));
    expect(actions.connect).toHaveBeenCalledWith({ autoLaunch: true });
    fireEvent.click(screen.getByRole("button", { name: "View my other sessions" }));
    expect(onBrowseSessions).toHaveBeenCalledTimes(1);
  });
});

// Nick, 2026-08-25: "The download link should behave the same as the Update
// now button, which also ends the sessions. The download link just downloads
// the helper but doesn't end the sessions so the helper can never be
// installed." Every download affordance in this view now runs the shared
// stand-down-first flow (helper-update-flow.ts) instead of being a bare link.
describe("TerminalSessionView — helper download affordances run the Update-now flow", () => {
  // Card 6b2cb8ac: the update flow ends sessions only when this browser knows
  // which Mac it's on (a session launched from it announced the name).
  beforeEach(() => {
    window.localStorage.setItem("vc:term:machines", JSON.stringify(["mac-a"]));
  });
  afterEach(() => {
    window.localStorage.removeItem("vc:term:machines");
  });

  function renderWithLiveCount(liveSessionCount: number) {
    return render(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        liveSessionCount={liveSessionCount}
      />,
    );
  }

  it("the in-session nudge offers 'Update now' (the shared button), never a bare download link", () => {
    installMockSession(); // connected, helperVersion: null → nudge shows
    renderWithLiveCount(2);
    expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
  });

  it("with sessions running, the nudge's button asks to end them first — and 'Not now' backs out", () => {
    installMockSession();
    renderWithLiveCount(2);
    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    expect(screen.getByTestId("helper-update-confirm")).toBeInTheDocument();
    expect(screen.getByText(/Your 2 running sessions on this Mac will end first/)).toBeInTheDocument();
    // The nudge itself steps aside while the flow is in progress.
    expect(screen.queryByRole("button", { name: "Update now" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByTestId("helper-update-confirm")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
  });

  it("the one-time-setup wizard's download is a button on the same flow, not a bare link", () => {
    const actions = mockActions();
    mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
      const containerRef = useRef<HTMLDivElement | null>(null);
      lastContainerRef = containerRef;
      return {
        state: { status: "idle", sessionId: null, errorKind: null, endedReason: null, closeCode: null, closeReason: null, refusalCap: null, endedDetail: null },
        launchPhase: "idle",
        peerDegraded: false,
        helperVersion: null,
        notEncryptedYet: false,
        e2eeActive: false,
        pair: null,
        cwd: null,
        claudeSessionId: null,
        readOnly: false,
        autoAccept: false,
        remoteControlEarlyExit: false,
        inputEnabled: false,
        platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download for Mac", downloadUrl: null },
        paired: false,
        xtermReady: true,
        containerRef,
        pairingTimedOut: false,
        actions,
      };
    });
    renderWithLiveCount(1);
    const download = screen.getByRole("button", { name: /Download for Mac/ });
    expect(screen.queryByRole("link", { name: /Download for Mac/ })).not.toBeInTheDocument();
    fireEvent.click(download);
    expect(screen.getByText(/Your 1 running session on this Mac will end first/)).toBeInTheDocument();
  });
});

// Terminal P2 (E2EE) — every scenario elsewhere in this file stubs
// `notEncryptedYet: false`, so the chip/nudge branch itself (terminal-
// session-view.tsx's `{notEncryptedYet && ...}` blocks) was never actually
// exercised true. This closes that gap: proves the chip/nudge render when
// the flag is true, and that they disappear the moment a rerender flips it
// back to false (the real hook does this once the bridge confirms e2ee).
describe("TerminalSessionView — 'not encrypted yet' chip (Terminal P2 E2EE)", () => {
  it("shows the chip and dismissable nudge when notEncryptedYet is true", () => {
    installMockSessionWithE2eeState(true);
    renderView(false);

    expect(screen.getByTitle(E2EE_COPY.chip.notE2eeTooltip)).toBeInTheDocument();
    expect(screen.getByText(E2EE_COPY.chip.notE2ee)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(E2EE_COPY.nudge.body);
  });

  it("hides the chip and nudge when notEncryptedYet is false", () => {
    installMockSessionWithE2eeState(false);
    renderView(false);

    expect(screen.queryByTitle(E2EE_COPY.chip.notE2eeTooltip)).not.toBeInTheDocument();
    expect(screen.queryByText(E2EE_COPY.chip.notE2ee)).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("the chip and nudge disappear on rerender once the bridge confirms e2ee (notEncryptedYet flips true → false)", () => {
    installMockSessionWithE2eeState(true);
    const { rerender } = renderView(false);
    expect(screen.getByText(E2EE_COPY.chip.notE2ee)).toBeInTheDocument();

    installMockSessionWithE2eeState(false);
    rerender(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        poppedOut={false}
        onBringBack={vi.fn()}
      />,
    );

    expect(screen.queryByText(E2EE_COPY.chip.notE2ee)).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("dismissing the nudge does not hide the persistent chip above it", () => {
    installMockSessionWithE2eeState(true);
    renderView(false);

    fireEvent.click(screen.getByLabelText("Dismiss not-encrypted notice"));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText(E2EE_COPY.chip.notE2ee)).toBeInTheDocument();
  });
});

// Split view — pane visual order (Nick's field report, 7 Sep 2026: after a
// resume/reconnect the two tabs showed each other's session id, because the
// tab strip lays out in `paneKeys` order while the body maps `sessions` array
// order). `paneOrder` (the pane's index within `paneKeys`) is applied as CSS
// `order` so the body's visual left→right always follows `paneKeys` too —
// then the two can never cross. Style-only, so no live xterm node moves.
describe("TerminalSessionView pane order", () => {
  function renderPane(paneOrder: number | undefined) {
    return render(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        poppedOut={false}
        onBringBack={vi.fn()}
        // A defined `paneFocused` is what marks this view as one of the split's
        // panes (`inPane`), which is when `paneOrder` is honoured.
        paneFocused={false}
        paneOrder={paneOrder}
      />,
    );
  }

  it("applies paneOrder as the pane's CSS order so the body follows paneKeys", () => {
    installMockSession();
    renderPane(1);
    // The pane root is the tabpanel (only present when inPane).
    expect(screen.getByRole("tabpanel").style.order).toBe("1");
  });

  it("honours order 0 (a paneKeys[0] pane must not be treated as 'no order')", () => {
    installMockSession();
    renderPane(0);
    expect(screen.getByRole("tabpanel").style.order).toBe("0");
  });

  it("sets no order when paneOrder is omitted (tabbed mode)", () => {
    installMockSession();
    renderPane(undefined);
    expect(screen.getByRole("tabpanel").style.order).toBe("");
  });
});

// ── Card 6b2cb8ac ────────────────────────────────────────────────────────────
function installMockSessionWith(
  partial: Omit<Partial<UseTerminalSessionResult>, "state"> & { state?: Partial<TerminalConnectionState> },
) {
  const actions = mockActions();
  mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    lastContainerRef = containerRef;
    const { state, ...rest } = partial;
    return {
      launchPhase: "idle",
      peerDegraded: false,
      helperVersion: "0.3.25",
      notEncryptedYet: false,
      e2eeActive: false,
      pair: { sessionId: "sess-1", bridgeToken: "bridge-tok", browserToken: "browser-tok" },
      cwd: null,
      claudeSessionId: null,
      readOnly: false,
      autoAccept: false,
      remoteControlEarlyExit: false,
      inputEnabled: false,
      platform: { os: "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: true,
      xtermReady: true,
      containerRef,
      pairingTimedOut: false,
      actions,
      ...rest,
      state: {
        status: "session-ended",
        sessionId: "sess-1",
        errorKind: null,
        endedReason: "remote",
        endedDetail: null,
        closeCode: 1000,
        closeReason: null,
        refusalCap: null,
        ...state,
      },
    };
  });
  return actions;
}

function renderCardView(
  opts: {
    entry?: Partial<SessionEntry>;
    agent?: "claude" | "codex";
    ideaGithubUrl?: string | null;
    onResumeEndedSession?: (payload: BrowserLaunchPayload, sid: string | null) => void;
  } = {},
) {
  return render(
    <TerminalSessionView
      entry={baseEntry(opts.entry)}
      descriptor={{ ideaId: "idea-1", ideaTitle: "Example app", ideaGithubUrl: opts.ideaGithubUrl ?? null }}
      label="Session 1"
      isActive
      expanded
      onRequestExpand={vi.fn()}
      autoConnectWhenExpanded={false}
      onReportSummary={vi.fn()}
      onRegisterActions={vi.fn()}
      onAnnounce={vi.fn()}
      onBrowseSessions={vi.fn()}
      onResumeEndedSession={opts.onResumeEndedSession ?? vi.fn()}
      agent={opts.agent}
      onAgentChange={vi.fn()}
    />,
  );
}

// Regression test 13 (view half): the tab's own agent, not the dock-wide
// remembered one, is what the Setup panel's Connect launches.
describe("TerminalSessionView — Setup Connect uses the tab's own agent (card 6b2cb8ac)", () => {
  it("a Claude tab with a remembered Codex pick connects Claude", () => {
    const actions = installMockSessionWith({ paired: false, pair: null, state: { status: "idle", endedReason: null, sessionId: null, closeCode: null } });
    renderCardView({ entry: { agent: "claude" }, agent: "codex" });
    fireEvent.click(screen.getByRole("button", { name: /connect/i }));
    expect(actions.connect).toHaveBeenCalledWith(expect.objectContaining({ agent: "claude" }));
  });

  it("a tab with no recorded agent falls back to the picker's agent, then Claude", () => {
    const actions = installMockSessionWith({ paired: false, pair: null, state: { status: "idle", endedReason: null, sessionId: null, closeCode: null } });
    renderCardView({ agent: "codex" });
    fireEvent.click(screen.getByRole("button", { name: /connect/i }));
    expect(actions.connect).toHaveBeenCalledWith(expect.objectContaining({ agent: "codex" }));
  });
});

describe("TerminalSessionView — ended screens from the approved mock (card 6b2cb8ac)", () => {
  it("2b: agent not installed, helper old → old-helper setup screen with Update now and the new install page", () => {
    const actions = installMockSessionWith({ cwd: "/Users/you/p", state: { endedReason: "agent-not-installed" } });
    renderCardView({ entry: { agent: "claude" } });
    expect(screen.getByText("Set up Claude Code on this Mac")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "How to install Claude Code" })).toHaveAttribute(
      "href",
      "https://code.claude.com/docs/en/setup",
    );
    expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
    expect(screen.getByText("curl -fsSL https://claude.ai/install.sh | bash")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(actions.beginBrowserLaunch).toHaveBeenCalledTimes(1);
  });

  it("2c: Codex, old helper → Codex install page", () => {
    installMockSessionWith({ state: { endedReason: "agent-not-installed" } });
    renderCardView({ entry: { agent: "codex" } });
    expect(screen.getByText("Set up Codex on this Mac")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "How to install Codex" })).toHaveAttribute(
      "href",
      "https://learn.chatgpt.com/docs/codex/cli",
    );
  });

  it("setup start screen: helper 0.3.32 is too old, 0.3.33 gets the one-click install", () => {
    installMockSessionWith({ helperVersion: "0.3.32", state: { endedReason: "agent-not-installed" } });
    const old = renderCardView({ entry: { agent: "claude" } });
    expect(screen.queryByRole("button", { name: "Install Claude Code" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
    old.unmount();

    const actions = installMockSessionWith({ helperVersion: "0.3.33", state: { endedReason: "agent-not-installed" } });
    renderCardView({ entry: { agent: "claude" } });
    expect(screen.getByText("Set up Claude Code on this Mac")).toBeInTheDocument();
    expect(screen.getByRole("list")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Step 1 of 3/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Install Claude Code" }));
    expect(actions.beginSetup).toHaveBeenCalledWith("install", "claude");
  });

  it("setup screens after a setup session ends", () => {
    const cases: [string, string, string][] = [
      ["setup-installed", "Claude Code is installed", "Sign in to Claude Code"],
      ["setup-signed-in", "", "Start Claude Code"],
    ];
    for (const [reason, title, button] of cases) {
      const actions = installMockSessionWith({ helperVersion: "0.3.33", state: { endedReason: reason as never } });
      const r = renderCardView({ entry: { agent: "claude" } });
      if (title) expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: button })).toBeInTheDocument();
      expect(actions.beginSetup).not.toHaveBeenCalled();
      r.unmount();
    }
  });

  it("2a: folder missing on resume shows the folder, ~-shortened", () => {
    installMockSessionWith({ cwd: "/Users/you/projects/vibe-coding-ideas", state: { endedReason: "folder-missing" } });
    renderCardView();
    expect(screen.getByText("~/projects/vibe-coding-ideas")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
  });

  it("2e: old helper → Update now first, Start again as the outline button", () => {
    installMockSessionWith({ helperVersion: "0.3.24", state: { endedReason: "agent-stopped-early", endedDetail: "old-helper" } });
    renderCardView();
    expect(
      screen.getByText("The VibeCodes helper on this Mac is out of date, so it can't tell us why. Update it, then start again."),
    ).toBeInTheDocument();
    const buttons = screen.getAllByRole("button").map((b) => b.textContent?.trim());
    expect(buttons.indexOf("Update now")).toBeGreaterThanOrEqual(0);
    expect(buttons.indexOf("Update now")).toBeLessThan(buttons.indexOf("Start again"));
  });

  it("3a: private repo copy uses the board's repo; Show what happened swaps to the bar and back", () => {
    const actions = installMockSessionWith({ state: { endedReason: "clone-no-access" } });
    renderCardView({ ideaGithubUrl: "https://github.com/you/example-app" });
    expect(screen.getByText("Couldn't download example-app")).toBeInTheDocument();
    expect(screen.getByText("git clone https://github.com/you/example-app.git ~/projects/example-app")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show what happened" }));
    expect(screen.queryByText("Couldn't download example-app")).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't download example-app.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(actions.beginBrowserLaunch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show the message" }));
    expect(screen.getByText("Couldn't download example-app")).toBeInTheDocument();
  });

  it("4b: helper closed keeps Resume + Start fresh", () => {
    installMockSessionWith({ cwd: "/Users/you/p", state: { endedReason: "helper-closed" } });
    renderCardView();
    expect(screen.getByText("The helper on your Mac was closed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Resume this conversation/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start fresh/ })).toBeInTheDocument();
  });

  it("the plain ended panel's button is now 'Start again' (was 'Launch again')", () => {
    installMockSessionWith({ state: { endedReason: "user" } });
    renderCardView();
    expect(screen.getByRole("button", { name: "Start again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Launch again/ })).not.toBeInTheDocument();
  });
});

// Card f4be2981: the pill must never say "Connected" while the Mac is away.
describe("peer away (card f4be2981)", () => {
  afterEach(() => cleanup());

  function installDegraded(longWait: boolean) {
    installMockSession();
    const base = mockedUseTerminalSession.getMockImplementation()!;
    mockedUseTerminalSession.mockImplementation(
      (...args) => ({ ...base(...args), peerDegraded: true, longWait }),
    );
  }

  it("shows Reconnecting… and not Connected, with the kept-session wording and no End session link", () => {
    installDegraded(false);
    renderView(false);
    expect(screen.getAllByText("Reconnecting…").length).toBeGreaterThan(0);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.getByText("Reconnecting to your session…")).toBeTruthy();
    expect(screen.getByText("Reconnect now")).toBeTruthy();
    expect(screen.queryByText("Still waiting for your Mac.")).toBeNull();
  });

  it("after the long wait shows Still waiting for your Mac and an End session link", () => {
    installDegraded(true);
    renderView(false);
    expect(screen.getByText("Still waiting for your Mac.")).toBeTruthy();
    expect(screen.getByText("Reconnect now")).toBeTruthy();
    expect(screen.getAllByText("End session").length).toBeGreaterThan(0);
  });
});

// Card f4be2981 stage 2 (12 Nov 2026): after a Wi-Fi switch the tab showed
// "Resume" for a session the server still had as running; the server refuses
// a Resume of a running conversation, so it could never work.
describe("TerminalSessionView — a session still running is offered Reconnect, not Resume", () => {
  function renderLive(sessionStillLive: boolean) {
    return render(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        onResumeEndedSession={vi.fn()}
        sessionStillLive={sessionStillLive}
      />,
    );
  }
  const lastActions = () => {
    const results = mockedUseTerminalSession.mock.results;
    return (results[results.length - 1].value as UseTerminalSessionResult).actions;
  };

  it("ended panel: Reconnect into the same tab when the server says it is running", () => {
    installMockEndedSession({ endedReason: "reconnect-failed", cwd: "/Users/nick/p", claudeSessionId: "conv-1" });
    renderLive(true);
    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    expect(screen.getByText("This session is still running on your Mac.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Reconnect$/ }));
    expect(lastActions().reattachLiveSession).toHaveBeenCalledTimes(1);
  });

  it("ended panel: Resume as before when the server says it has ended", () => {
    installMockEndedSession({ endedReason: "reconnect-failed", cwd: "/Users/nick/p", claudeSessionId: "conv-1" });
    renderLive(false);
    expect(screen.getByRole("button", { name: /Resume this conversation/ })).toBeInTheDocument();
    expect(screen.queryByTestId("reconnect-live")).not.toBeInTheDocument();
  });

  it("error panel: Reconnect instead of Resume when the server says it is running", () => {
    installMockErrorSession({ errorKind: "relay-unreachable", closeCode: 1006, cwd: "/Users/nick/p", claudeSessionId: "conv-1" });
    renderLive(true);
    expect(screen.queryByRole("button", { name: /Resume this conversation/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Reconnect$/ }));
    expect(lastActions().reattachLiveSession).toHaveBeenCalledTimes(1);
  });

  it("never for a different account's session (owner mismatch)", () => {
    installMockErrorSession({ errorKind: "owner-mismatch", closeCode: 4005, cwd: "/Users/nick/p" });
    renderLive(true);
    expect(screen.queryByTestId("reconnect-live")).not.toBeInTheDocument();
  });
});

// Card 51d424f7 (Windows release 1b): the one-time setup screen per system,
// word for word from docs/design-windows-terminal-setup.html.
describe("TerminalSessionView — setup screen on Mac, Windows and other systems", () => {
  const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

  function renderSetup(userAgent: string) {
    const platform = resolveTerminalPlatform({ userAgent });
    mockedUseTerminalSession.mockImplementation((): UseTerminalSessionResult => {
      const containerRef = useRef<HTMLDivElement | null>(null);
      lastContainerRef = containerRef;
      return {
        state: { status: "idle", sessionId: null, errorKind: null, endedReason: null, closeCode: null, closeReason: null, refusalCap: null, endedDetail: null },
        launchPhase: "idle",
        peerDegraded: false,
        helperVersion: null,
        notEncryptedYet: false,
        e2eeActive: false,
        pair: null,
        cwd: null,
        claudeSessionId: null,
        readOnly: false,
        autoAccept: false,
        remoteControlEarlyExit: false,
        inputEnabled: false,
        platform,
        paired: false,
        xtermReady: true,
        containerRef,
        pairingTimedOut: false,
        actions: mockActions(),
      };
    });
    return render(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
      />,
    );
  }

  it("Windows: PC wording, the ARM link, the 'protected your PC' note and the preview line", () => {
    renderSetup(WIN_UA);
    expect(screen.getByText("Takes about a minute. You only do this once on this PC.")).toBeInTheDocument();
    expect(screen.getByText("Some features are still coming to Windows.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Download for Windows/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download the ARM version" })).toHaveAttribute(
      "href",
      "/download/terminal-helper?os=win&arch=arm64",
    );
    expect(screen.getByText("Open the file to install VibeCodes")).toBeInTheDocument();
    const note = screen.getByTestId("setup-step2-note");
    expect(note).toHaveTextContent(
      "Windows may show “Windows protected your PC”. Click More info, then Run anyway. That’s expected while VibeCodes is new to Windows.",
    );
    expect(note.querySelectorAll("b")).toHaveLength(3);
    expect(screen.getByText(/your browser may ask “Open VibeCodes\?”/)).toBeInTheDocument();
    expect(screen.queryByText(/Mac/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Applications/)).not.toBeInTheDocument();
  });

  it("Mac: unchanged — Intel link, drag to Applications, no Windows note or preview line", () => {
    renderSetup(MAC_UA);
    expect(screen.getByText("Takes about a minute. You only do this once on this Mac.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download the x64 version" })).toHaveAttribute(
      "href",
      "/download/terminal-helper?arch=x64",
    );
    expect(screen.getByText("Open the file and drag VibeCodes to Applications")).toBeInTheDocument();
    expect(screen.queryByTestId("setup-step2-note")).not.toBeInTheDocument();
    expect(screen.queryByText("Some features are still coming to Windows.")).not.toBeInTheDocument();
  });

  it("other systems: the coming-soon panel says Mac and Windows, with no greyed download button", () => {
    renderSetup(LINUX_UA);
    expect(screen.getByText("The in-browser terminal works on Mac and Windows for now")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Windows support is coming/i)).not.toBeInTheDocument();
  });
});

describe("TerminalSessionView - approval bar placement (card 688)", () => {
  function renderWith(poppedOut: boolean) {
    return render(
      <TerminalSessionView
        entry={baseEntry()}
        descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
        label="Session 1"
        isActive
        expanded
        onRequestExpand={vi.fn()}
        autoConnectWhenExpanded={false}
        onReportSummary={vi.fn()}
        onRegisterActions={vi.fn()}
        onAnnounce={vi.fn()}
        poppedOut={poppedOut}
        onBringBack={vi.fn()}
        offerStrip={<div data-testid="offer-x" />}
        approvalStrip={<div data-testid="approval-x" />}
      />,
    );
  }

  it("keeps the approval bar while the tab is reconnecting, but not the next-card bar", () => {
    installMockWaitingSession(false);
    renderWith(false);
    expect(screen.getByTestId("approval-x")).toBeInTheDocument();
    expect(screen.queryByTestId("offer-x")).not.toBeInTheDocument();
  });

  it("shows both while connected", () => {
    installMockSessionWithStatus("connected", false);
    renderWith(false);
    expect(screen.getByTestId("approval-x")).toBeInTheDocument();
    expect(screen.getByTestId("offer-x")).toBeInTheDocument();
  });

  it("shows neither in a pop-out", () => {
    installMockSessionWithStatus("connected", false);
    renderWith(true);
    expect(screen.queryByTestId("approval-x")).not.toBeInTheDocument();
    expect(screen.queryByTestId("offer-x")).not.toBeInTheDocument();
  });
});

describe("TerminalSessionView — what an older helper left out (card ea6519ad)", () => {
  const LINE =
    "Your VibeCodes Mac app is too old to give Codex its own copy, so this session is sharing the project folder.";

  function installOlderHelper(leftOutNotices: string[]) {
    installMockSession();
    const base = mockedUseTerminalSession.getMockImplementation()!;
    mockedUseTerminalSession.mockImplementation((...args) => ({
      ...base(...args),
      helperVersion: "0.4.0",
      leftOutNotices,
    }));
  }

  it("shows the line above the terminal with the usual update button, instead of the general nudge", () => {
    installOlderHelper([LINE]);
    renderEndedView();
    expect(screen.getByText(LINE)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Update now" })).toHaveLength(1);
    expect(screen.queryByText(/Update your terminal helper/)).not.toBeInTheDocument();
  });

  it("can be dismissed, and the general nudge comes back", () => {
    installOlderHelper([LINE]);
    renderEndedView();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));
    expect(screen.queryByText(LINE)).not.toBeInTheDocument();
    expect(screen.getByText(/Update your terminal helper/)).toBeInTheDocument();
  });
});
