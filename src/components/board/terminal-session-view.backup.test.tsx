// Card #1121: "Open Claude Code in a terminal instead" on the screens where a
// browser session can't start. One case per screen that shows it, one per
// screen that must not, nothing when the dock passes no handler, and a click
// calls the handler. useTerminalSession is mocked like the main view test.

import { useRef } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { UseTerminalSessionResult, TerminalSessionActions } from "./use-terminal-session";
import type { TerminalConnectionState } from "@/lib/terminal/connection";
import type { LaunchPhase } from "@/lib/terminal/first-run-flow";
import { FIRST_RUN_COPY, FIRST_RUN_COPY_WINDOWS, collectFirstRunCopy } from "@/lib/terminal/first-run-copy";
import { FORBIDDEN_ENDED_COPY } from "@/lib/terminal/ended-copy";
import type { SessionEntry } from "./terminal-tabs";

vi.mock("./use-terminal-session", () => ({ useTerminalSession: vi.fn() }));

import { useTerminalSession } from "./use-terminal-session";
import { TerminalSessionView, errorOffersTerminalBackup } from "./terminal-session-view";

const mocked = vi.mocked(useTerminalSession);
const BUTTON = FIRST_RUN_COPY.backup.button;

function actions(): TerminalSessionActions {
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
    sendCarryOn: vi.fn(() => true),
    serializeNow: vi.fn(),
    restoreBuffer: vi.fn(),
  };
}

interface Scene {
  state: Partial<TerminalConnectionState>;
  launchPhase?: LaunchPhase;
  paired?: boolean;
  pairingTimedOut?: boolean;
  os?: "mac" | "windows";
}

function install(scene: Scene) {
  mocked.mockImplementation((): UseTerminalSessionResult => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    return {
      state: {
        status: "idle",
        sessionId: "sess-1",
        errorKind: null,
        endedReason: null,
        closeCode: null,
        closeReason: null,
        refusalCap: null,
        endedDetail: null,
        ...scene.state,
      },
      launchPhase: scene.launchPhase ?? "idle",
      peerDegraded: false,
      helperVersion: null,
      notEncryptedYet: false,
      e2eeActive: false,
      pair: { sessionId: "sess-1", bridgeToken: "b", browserToken: "t" },
      cwd: null,
      claudeSessionId: null,
      readOnly: false,
      autoAccept: false,
      remoteControlEarlyExit: false,
      inputEnabled: false,
      platform: { os: scene.os ?? "mac", isAppleSilicon: true, supported: true, downloadLabel: "Download", downloadUrl: null },
      paired: scene.paired ?? true,
      xtermReady: true,
      containerRef,
      pairingTimedOut: scene.pairingTimedOut ?? false,
      actions: actions(),
    } as UseTerminalSessionResult;
  });
}

function entry(): SessionEntry {
  return {
    key: "k1",
    ideaId: "idea-1",
    ideaTitle: "My Idea",
    sessionId: "sess-1",
    createdAt: Date.now(),
    launchSeq: 0,
    launchPayload: null,
  } as unknown as SessionEntry;
}

function renderView(onOpenInTerminal?: () => void, poppedOut = false) {
  return render(
    <TerminalSessionView
      entry={entry()}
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
      onOpenInTerminal={onOpenInTerminal}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SHOWS: Array<[string, Scene]> = [
  ["one-time setup", { state: { status: "idle" }, paired: false }],
  ["Didn't connect yet", { state: { status: "waiting-to-pair" }, launchPhase: "helper-timeout", paired: false }],
  ["Couldn't reach the helper", { state: { status: "waiting-to-pair" }, launchPhase: "helper-timeout", paired: true }],
  ["pairing timed out", { state: { status: "waiting-to-pair" }, pairingTimedOut: true }],
  ["connect-timeout", { state: { status: "error", errorKind: "connect-timeout" } }],
  ["relay-unreachable", { state: { status: "error", errorKind: "relay-unreachable" } }],
  ["session-mint-failed", { state: { status: "error", errorKind: "session-mint-failed" } }],
  ["default error", { state: { status: "error", errorKind: "unknown" } }],
  ["update the helper to reconnect", { state: { status: "error", errorKind: "e2ee-required" } }],
  [
    "stopped straight away, old helper",
    { state: { status: "session-ended", endedReason: "agent-stopped-early", endedDetail: "old-helper" } },
  ],
];

const HIDES: Array<[string, Scene]> = [
  ["session limit", { state: { status: "error", errorKind: "cap-reached" } }],
  ["already open elsewhere", { state: { status: "error", errorKind: "duplicate" } }],
  ["another account", { state: { status: "error", errorKind: "owner-mismatch" } }],
  ["couldn't verify", { state: { status: "error", errorKind: "bad-token" } }],
  ["ended: idle", { state: { status: "session-ended", endedReason: "idle" } }],
  ["ready", { state: { status: "idle" }, paired: true }],
];

describe("TerminalSessionView — terminal-window backup (card #1121)", () => {
  it.each(SHOWS)("shows the backup on: %s", (_name, scene) => {
    install(scene);
    renderView(vi.fn());
    expect(screen.getByRole("button", { name: new RegExp(BUTTON) })).toBeInTheDocument();
    expect(screen.getByText(FIRST_RUN_COPY.backup.fine)).toBeInTheDocument();
  });

  it.each(HIDES)("does not show the backup on: %s", (_name, scene) => {
    install(scene);
    renderView(vi.fn());
    expect(screen.queryByRole("button", { name: new RegExp(BUTTON) })).toBeNull();
  });

  it("shows nothing when the dock passes no handler (pop-out, other board)", () => {
    for (const [, scene] of SHOWS) {
      install(scene);
      const { unmount } = renderView(undefined);
      expect(screen.queryByRole("button", { name: new RegExp(BUTTON) })).toBeNull();
      expect(screen.queryByTestId("terminal-backup")).toBeNull();
      unmount();
    }
  });

  it("the setup screen asks its own question", () => {
    install({ state: { status: "idle" }, paired: false });
    renderView(vi.fn());
    expect(screen.getByText(FIRST_RUN_COPY.backup.setupQuestion)).toBeInTheDocument();
  });

  it("a failure screen asks the shared question", () => {
    install({ state: { status: "error", errorKind: "relay-unreachable" } });
    renderView(vi.fn());
    expect(screen.getByText(FIRST_RUN_COPY.backup.question)).toBeInTheDocument();
  });

  it("clicking calls the handler once and leaves Retry in place", () => {
    install({ state: { status: "waiting-to-pair" }, launchPhase: "helper-timeout", paired: true });
    const onOpen = vi.fn();
    renderView(onOpen);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(BUTTON) }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });

  it("Windows keeps the same button text", () => {
    install({ state: { status: "waiting-to-pair" }, launchPhase: "helper-timeout", paired: true, os: "windows" });
    renderView(vi.fn());
    expect(screen.getByRole("button", { name: new RegExp(FIRST_RUN_COPY_WINDOWS.backup.button) })).toBeInTheDocument();
  });

  it("error allow-list covers exactly the helper/secure-link failures", () => {
    expect(errorOffersTerminalBackup("connect-timeout")).toBe(true);
    expect(errorOffersTerminalBackup("relay-unreachable")).toBe(true);
    expect(errorOffersTerminalBackup("session-mint-failed")).toBe(true);
    expect(errorOffersTerminalBackup("unknown")).toBe(true);
    expect(errorOffersTerminalBackup(null)).toBe(true);
    for (const k of ["cap-reached", "duplicate", "owner-mismatch", "bad-token"] as const) {
      expect(errorOffersTerminalBackup(k)).toBe(false);
    }
  });

  it("the new copy uses none of the banned words", () => {
    const text = Object.values(FIRST_RUN_COPY.backup).join(" ");
    for (const word of FORBIDDEN_ENDED_COPY) {
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    }
    // And it is covered by the shared first-run jargon sweep.
    expect(collectFirstRunCopy()).toContain(FIRST_RUN_COPY.backup.button);
  });
});
