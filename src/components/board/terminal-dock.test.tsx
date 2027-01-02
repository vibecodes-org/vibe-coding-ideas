// Card cbe60db5 rework 9 (Bug B — RELEASE-BLOCKING, Nick's field test
// 2026-08-14): the toolbar's "Launch Claude Code" fires the launch bus,
// which `TerminalDock`'s `deliverLaunch` is supposed to route into EITHER a
// direct mint (nothing to choose between) OR the session entry chooser
// (there's live/recent sessions elsewhere worth knowing about first) —
// never both, never neither. The bug: `deliverLaunch`'s gate checked
// `entryDecisionRef.current?.kind === "chooser"`, and `entryDecisionRef` is
// `null` while the registry fetch that DECIDES that is still in flight.
// `null?.kind === "chooser"` is `false`, so a click that lands during that
// window fell through to an unconditional mint — bypassing the chooser with
// zero visibility into other live sessions, exactly the failure mode QA
// pinned.
//
// This file is a FOCUSED harness for that race and for rework 11 (card
// cbe60db5, same card — QA's follow-up root cause): `deliverLaunch`'s
// chooser-vs-mint decision was ALSO wrongly gated on
// `sessionsRef.current.length === 0` (this pageview's own tab count) — once
// any local tab existed, every subsequent launch (toolbar, "+", task launch)
// fell straight through to `mintAndDeliver`, bypassing the chooser entirely,
// regardless of what the registry still knew about. The fix always consults
// `entryDecisionRef.current`; visibility is now separate from that decision
// — `showingChooser` keeps the unchanged full-body swap when no local tab
// exists, and a new `chooserOpen`-gated Dialog overlays the SAME chooser
// over an already-open tab without ever unmounting it.
//
// Not a full dock test suite (no existing terminal-dock test file to extend
// — see the card). `TerminalSessionView` / `TerminalMySessionsPanel` /
// `TerminalSessionChooser` are stubbed so the test can assert purely on "did
// a session tab get minted" vs. "did the chooser render" vs. "did the
// overlay open", without pulling in the real hook's xterm/WebSocket
// machinery — that machinery is already covered by
// terminal-session-view.test.tsx and use-terminal-session.test.ts.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, waitFor, fireEvent, within } from "@testing-library/react";
import { useEffect } from "react";
import type {
  ChooserRegistryRow,
  ChooserLiveRow,
  ChooserRecentRow,
  ChooserSections,
  TaskSessionMatch,
} from "@/lib/terminal/chooser-data";
import type { BrowserLaunchPayload } from "@/lib/terminal/launch-mode";

// Shared spy (not a fresh vi.fn() per call) so cross-board resume/reconnect
// tests can assert on WHERE the dock navigated, not just that it did.
// `mockSearchParams` is mutable so a `?resume=<sid>` landing test can seed it
// before render — defaults to empty (today's every-other-test behaviour).
const { mockRouterPush, mockSearchParams } = vi.hoisted(() => ({
  mockRouterPush: vi.fn(),
  mockSearchParams: { current: new URLSearchParams() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush }),
  usePathname: () => "/ideas/idea-1/board",
  useSearchParams: () => mockSearchParams.current,
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

// Mount/unmount tracking (rework 11's non-disruption guarantee): a real
// `TerminalSessionView` keeps its xterm instance, socket, and connection
// state alive for the lifetime of the tab — an unmount+remount would lose
// all of that. These spies fire once per genuine mount/unmount (empty-deps
// effect), so a test can assert the overlay opening never triggers either.
const { sessionViewMountSpy, sessionViewUnmountSpy } = vi.hoisted(() => ({
  sessionViewMountSpy: vi.fn(),
  sessionViewUnmountSpy: vi.fn(),
}));

// Task 9f30ae15 (wrong-tab-closes-on-confirm bug): the dock's real
// `onRegisterActions` wiring is what `requestClose`'s confirmed click
// actually calls (`actionsMapRef.current.get(key)?.end()`) — this was
// previously never exercised by this file (the stub below dropped the prop
// entirely), so the exact close-mapping path the bug lives in had zero
// coverage. Registering a real per-key actions object here, keyed by the
// same `entry.key` the dock itself uses, lets the close-mapping tests assert
// EXACTLY which session's `end()` fired — full shape (not just `end`)
// because other dock code paths (e.g. split-view focus's `refreshView`)
// call other members of the SAME registered object.
type MockTerminalSessionActions = {
  connect: ReturnType<typeof vi.fn>;
  beginBrowserLaunch: ReturnType<typeof vi.fn>;
  launchFromBus: ReturnType<typeof vi.fn>;
  retryLaunch: ReturnType<typeof vi.fn>;
  tryAgainReopens: ReturnType<typeof vi.fn>;
  stopWaiting: ReturnType<typeof vi.fn>;
  reconnectNow: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  setReadOnly: ReturnType<typeof vi.fn>;
  setAutoAccept: ReturnType<typeof vi.fn>;
  copyBridgeCommand: ReturnType<typeof vi.fn>;
  refreshView: ReturnType<typeof vi.fn>;
  typeLine: ReturnType<typeof vi.fn>;
  sendCarryOn: ReturnType<typeof vi.fn>;
  serializeNow: ReturnType<typeof vi.fn>;
  restoreBuffer: ReturnType<typeof vi.fn>;
};
const { registeredActionsByKey } = vi.hoisted(() => ({
  registeredActionsByKey: new Map<string, MockTerminalSessionActions>(),
}));

// Card c0b790d6 (ended panel's Resume reattaching to its own stale registry
// row): lets a test drive `report-ended-${key}` to report a SPECIFIC sid
// (matching a real registry row a test seeded) instead of the default
// per-key `sid-for-${key}` — needed to prove the dock patches THAT exact
// row's status locally when this tab's own session reaches session-ended.
// Reset to null (falls back to the default) in `afterEach` below.
const { reportEndedSidOverride } = vi.hoisted(() => ({
  reportEndedSidOverride: { current: null as string | null },
}));

// Card 7c728159: the "next card" offers hook talks to Supabase, so the dock
// tests drive it through a controllable map instead.
const { offersMock, setOfferStatusMock } = vi.hoisted(() => ({
  offersMock: { current: new Map<string, Record<string, unknown>>() },
  setOfferStatusMock: vi.fn(async () => {}),
}));
vi.mock("./use-session-offers", () => ({
  useSessionOffers: () => ({ offers: offersMock.current, setStatus: setOfferStatusMock }),
}));
// Card 688: the "waiting for your approval" notices hook, same approach.
const { approvalsMock, setApprovalStatusMock } = vi.hoisted(() => ({
  approvalsMock: { current: new Map<string, Record<string, unknown>[]>() },
  setApprovalStatusMock: vi.fn(async () => {}),
}));
vi.mock("./use-session-approvals", () => ({
  useSessionApprovals: () => ({ approvalsBySid: approvalsMock.current, setStatus: setApprovalStatusMock }),
}));
vi.mock("@/actions/launch-path", () => ({
  listRecordedProjectPaths: vi.fn(async () => []),
}));

// Card c0b790d6: lets a test give the "resume-ended-" button's payload a
// `resumeId` (the ended row's own `claudeSessionId`) so a click actually
// exercises `reconnectIfConversationLive` — without this the payload never
// carries one, matching every test that predates this fix. Reset in
// `afterEach` below.
const { reportConnectedSidOverride } = vi.hoisted(() => ({
  reportConnectedSidOverride: { current: null as string | null },
}));

// Card 1145: extra summary fields (canCarryOn, carryOnStatus, ...) the connected
// stub reports, so a test can drive the carry-on-by-itself path. Reset in afterEach.
const { carryOnSummary } = vi.hoisted(() => ({
  carryOnSummary: { current: {} as Record<string, unknown> },
}));

const { resumeEndedConvOverride } = vi.hoisted(() => ({
  resumeEndedConvOverride: { current: undefined as string | undefined },
}));

// Card c0b790d6: lets a test change the sid the "resume-ended-" button
// passes as its OWN tab's last-known session id (2nd arg to
// `onResumeEndedSession`) away from the fixed default every pre-existing
// test relies on — needed to isolate the registry-row-patch fix from the
// separate `excludeSid` fix: a test can mark a DIFFERENT sid ended locally
// and then Resume with an excludeSid that does NOT match it, so a match
// would only be prevented by the row's patched status, not by exclusion.
// Reset to the shared default in `afterEach` below.
const { resumeEndedOwnSidOverride } = vi.hoisted(() => ({
  resumeEndedOwnSidOverride: { current: "sid-ended-own-tab" },
}));

// Renders just enough of a real TerminalSessionView for the test to see HOW
// MANY tabs actually got minted, and with what payload — the real component
// (and the hook underneath it) is exercised elsewhere. The `resume-ended-*`
// button stands in for the real component's ended-session "Resume this
// conversation" action (terminal-session-view.tsx's `handleResume`) —
// mirrors its exact payload shape (`ideaId: entry.ideaId`, see SessionEntry's
// doc) so a click here exercises the DOCK's real `handleResumeEndedSession`
// routing decision, not just the payload-building terminal-session-view.test.tsx
// already covers (mutation-tested rework round 2: gutting that routing
// decision must FAIL this file, not just terminal-session-view's own tests).
vi.mock("./terminal-session-view", () => ({
  TerminalSessionView: ({
    entry,
    agent,
    onResumeEndedSession,
    onBrowseSessions,
    capList,
    onReportSummary,
    onPopOut,
    onBringBack,
    onRegisterActions,
    paneFocused,
    grabFocus,
    onPaneFocusChange,
    autoConnectWhenExpanded,
    isActive,
    poppedOut,
    wakeResume,
    offerStrip,
    approvalStrip,
  }: {
    entry: {
      key: string;
      taskId?: string;
      ideaId?: string;
      agent?: string;
      launchPayload?: BrowserLaunchPayload | null;
    };
    agent?: string;
    onResumeEndedSession?: (
      payload: { cwd?: string; taskId?: string; ideaId?: string; resumeId?: string },
      sid: string | null,
    ) => void;
    onBrowseSessions?: () => void;
    // Card 1142: the limit screen's list, as the dock hands it down.
    capList?: {
      groups: { rows: { sid: string }[] }[];
      onReconnect: (sid: string, ideaId: string) => void;
    } | null;
    onReportSummary: (key: string, summary: Record<string, unknown>) => void;
    onPopOut?: () => void;
    // Bug a9c37241 (Nick's field report, 2 Sep 2026): a popped-out session in
    // split view can never surface its "Bring back to dock" placeholder,
    // because `isActive` never goes true for it there (see terminal-dock.tsx's
    // `isEntryVisible` and split-view.ts's `eligiblePaneKeys`, which excludes
    // popped-out keys from every pane). Surfacing both flags here lets a test
    // assert on the DOCK's computed visibility for a popped-out entry without
    // needing the real TerminalSessionView's placeholder markup.
    isActive?: boolean;
    poppedOut?: boolean;
    onBringBack?: () => void;
    offerStrip?: React.ReactNode;
    approvalStrip?: React.ReactNode;
    // Card dccd6c95 (sleep/resume routing, wake recheck): the dock's own
    // `computeWakeRecheck` derivation is exercised directly by
    // wake-recheck.test.ts; this stub only needs to prove the dock actually
    // THREADS the result down to the right tab's view, via a data attribute
    // a test can read (mirrors every other "surfaced as a data attribute"
    // prop in this stub, e.g. `autoConnectWhenExpanded` above).
    wakeResume?: { cwd: string; claudeSessionId: string | null } | null;
    // Task 9f30ae15: the real prop the dock always passes — wired here (not
    // just accepted and dropped) so requestClose's `actionsMapRef.current
    // .get(key)?.end()` has a real spy to resolve, keyed exactly like the
    // dock keys it. See `registeredActionsByKey` above.
    onRegisterActions: (key: string, actions: MockTerminalSessionActions | null) => void;
    // Bug fix (last-tab-close auto-relaunch): the real hook's own paired
    // auto-connect effect (use-terminal-session.ts) lives entirely inside the
    // component this stub replaces, so it can't be exercised here — surfaced
    // as a data attribute instead so a test can assert the DOCK computed the
    // right value for `autoConnectWhenExpanded` (the only thing the dock
    // itself is responsible for; the hook's own reaction to it is covered by
    // use-terminal-session.test.ts).
    autoConnectWhenExpanded?: boolean;
    // Split-view focus-sync defect fix (task df7a0134, QA rework): a real
    // focusable element stands in for xterm's own hidden input, so a test
    // can drive the SAME real focus/blur events the fix listens for (not
    // just clicks) and assert `grabFocus`'s tabIndex consequence — the
    // dock's own logic is what's under test here, the real xterm/hook
    // wiring is covered by use-terminal-session.test.ts.
    paneFocused?: boolean;
    grabFocus?: boolean;
    onPaneFocusChange?: (focused: boolean) => void;
  }) => {
    useEffect(() => {
      sessionViewMountSpy(entry.key);
      const actions: MockTerminalSessionActions = {
        connect: vi.fn(),
        beginBrowserLaunch: vi.fn(),
        launchFromBus: vi.fn(),
        retryLaunch: vi.fn(),
        tryAgainReopens: vi.fn(() => null),
        stopWaiting: vi.fn(),
        reconnectNow: vi.fn(),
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
      registeredActionsByKey.set(entry.key, actions);
      onRegisterActions(entry.key, actions);
      return () => {
        sessionViewUnmountSpy(entry.key);
        registeredActionsByKey.delete(entry.key);
        onRegisterActions(entry.key, null);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div
        data-testid="session-view"
        data-key={entry.key}
        data-task-id={entry.taskId ?? ""}
        data-idea-id={entry.ideaId ?? ""}
        data-auto-connect-when-expanded={autoConnectWhenExpanded ? "true" : "false"}
        data-active={isActive ? "true" : "false"}
        data-popped-out={poppedOut ? "true" : "false"}
        data-wake-resume-cwd={wakeResume?.cwd ?? ""}
        data-entry-agent={entry.agent ?? ""}
        data-launch-agent={entry.launchPayload?.agent ?? ""}
        data-launch-instructions={
          entry.launchPayload?.essentials ? `${entry.launchPayload.essentials.head}${entry.launchPayload.essentials.tail}` : ""
        }
        data-agent-prop={agent ?? ""}
      >
        {/* Stands in for the in-panel "Bring back to dock" button. */}
        {onBringBack && (
          <button data-testid={`panel-bring-back-${entry.key}`} onClick={onBringBack}>
            Bring back to dock
          </button>
        )}
        <button
          data-testid={`resume-ended-${entry.key}`}
          onClick={() =>
            onResumeEndedSession?.(
              {
                cwd: "/Users/nick/projects/here",
                taskId: entry.taskId,
                ideaId: entry.ideaId,
                resumeId: resumeEndedConvOverride.current,
              },
              resumeEndedOwnSidOverride.current,
            )
          }
        >
          Resume this conversation
        </button>
        {/* Stands in for the ended panel's "View my other sessions" link —
            the real panel only renders it on the session-ended view, which
            needs the whole xterm/socket machinery this stub deliberately
            omits. What matters here is WHERE the dock points the callback. */}
        {onBrowseSessions && (
          <button data-testid="view-my-other-sessions" onClick={onBrowseSessions}>
            View my other sessions
          </button>
        )}
        {/* Card 1142: lets a test put this tab on the limit screen (no session
            of its own), and stands in for the limit list's Reconnect buttons. */}
        <button
          data-testid={`report-cap-${entry.key}`}
          onClick={() =>
            onReportSummary(entry.key, {
              status: "error",
              sessionId: null,
              errorKind: "cap-reached",
              launchPhase: "idle",
              platformSupported: true,
              paired: false,
              browserToken: null,
              sessionKey: null,
              readOnly: false,
              autoAccept: false,
            })
          }
        >
          report cap
        </button>
        {capList?.groups.flatMap((g) =>
          g.rows.map((r) => (
            <button
              key={r.sid}
              data-testid={`cap-reconnect-${r.sid}`}
              onClick={() => capList.onReconnect(r.sid, (r as { ideaId?: string }).ideaId ?? "")}
            >
              cap reconnect
            </button>
          )),
        )}
        {/* Lets a test drive this tab to a real ENDED status. Without it every
            stubbed tab reports nothing and the dock defaults it to "idle" —
            which counts as live, so the panel-vs-overlay branch would never
            be exercised. */}
        <button
          data-testid={`report-ended-${entry.key}`}
          onClick={() =>
            onReportSummary(entry.key, {
              status: "session-ended",
              sessionId: reportEndedSidOverride.current ?? `sid-for-${entry.key}`,
              errorKind: null,
              launchPhase: "idle",
              platformSupported: true,
              paired: true,
              browserToken: null,
              sessionKey: null,
              readOnly: false,
              autoAccept: false,
            })
          }
        >
          report ended
        </button>
        {/* Card df29b85e regression test (ended-tab reclaim): `report-ended`
            above reports a per-key sid (`sid-for-${entry.key}`), which never
            lines up with THIS tab's own "Resume this conversation" button —
            that button always fires the fixed "sid-ended-own-tab" (mirrors
            the real ended panel's `pair.sessionId`, a single tab's own last
            session, not derived from its dock key). A dedicated button
            reports the matching sid so a test can put this tab into the
            exact state `mintAndDeliver`'s reclaim check needs before
            clicking Resume. */}
        <button
          data-testid={`report-ended-own-sid-${entry.key}`}
          onClick={() =>
            onReportSummary(entry.key, {
              status: "session-ended",
              sessionId: "sid-ended-own-tab",
              errorKind: null,
              launchPhase: "idle",
              platformSupported: true,
              paired: true,
              browserToken: null,
              sessionKey: null,
              readOnly: false,
              autoAccept: false,
            })
          }
        >
          report ended (own sid)
        </button>
        {/* Lets a test drive this tab to a real MINTED-and-connected status —
            `handlePopOut` (terminal-dock.tsx) bails out silently unless the
            summary carries both a sessionId and a browserToken, so the
            resize-handle-hides-on-popout test needs this to reach the pop-out
            call at all. */}
        <button
          data-testid={`report-connected-${entry.key}`}
          onClick={() =>
            onReportSummary(entry.key, {
              status: "connected",
              sessionId: reportConnectedSidOverride.current ?? `sid-for-${entry.key}`,
              errorKind: null,
              launchPhase: "idle",
              platformSupported: true,
              paired: true,
              browserToken: `token-for-${entry.key}`,
              sessionKey: `key-for-${entry.key}`,
              readOnly: false,
              autoAccept: false,
              ...carryOnSummary.current,
            })
          }
        >
          report connected
        </button>
        {approvalStrip}
        {offerStrip}
        {onPopOut && (
          <button data-testid={`pop-out-${entry.key}`} onClick={onPopOut}>
            Pop out
          </button>
        )}
        {/* Split-view focus-sync defect fix (task df7a0134, QA rework):
            `paneFocused` only renders (true or false) while this stub is one
            of the split's two panes — mirrors the real component's `inPane`
            gate. The indicator text is the SAME words a real user reads
            (paneFocusWord); the input is a real focusable element wired to
            `onPaneFocusChange` exactly like the real xterm textarea is
            wired via use-terminal-session.ts, with `grabFocus` driving its
            tabIndex the same way the real fix does — so a test here can
            assert BOTH "the indicator never lies" and "Tab can't reach the
            watching pane" without needing the real xterm/hook machinery. */}
        {paneFocused !== undefined && (
          <>
            <span data-testid={`pane-indicator-${entry.key}`}>{paneFocused ? "Typing here" : "Watching"}</span>
            <input
              data-testid={`pane-input-${entry.key}`}
              tabIndex={grabFocus ? 0 : -1}
              onFocus={() => onPaneFocusChange?.(true)}
              onBlur={() => onPaneFocusChange?.(false)}
              readOnly
            />
          </>
        )}
      </div>
    );
  },
  dockStatusMeta: () => ({ label: "Terminal", Icon: () => null, className: "" }),
}));

vi.mock("./terminal-my-sessions-panel", () => ({
  TerminalMySessionsPanel: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Real enough to drive rework 11's overlay tests — exposes one button per
// action the dock wires up (`onStartNew`/`onReconnectHere`/
// `onOpenBoardAndReconnect`/`onResume`), skipping the real component's
// layout/copy (covered by terminal-session-chooser.test.tsx).
vi.mock("./terminal-session-chooser", () => ({
  TerminalSessionChooser: ({
    sections,
    onStartNew,
    onReconnectHere,
    onOpenBoardAndReconnect,
    onResume,
    agent,
    onAgentChange,
  }: {
    sections: ChooserSections;
    onStartNew: () => void;
    onReconnectHere: (row: ChooserLiveRow) => void;
    onOpenBoardAndReconnect: (row: ChooserLiveRow) => void;
    onResume: (row: ChooserRecentRow) => void;
    agent: string;
    onAgentChange?: (agent: "claude" | "codex") => void;
  }) => (
    <div data-testid="chooser" data-agent={agent}>
      <button data-testid="chooser-start-new" onClick={onStartNew}>
        Start new
      </button>
      <button data-testid="chooser-pick-claude" onClick={() => onAgentChange?.("claude")}>
        Claude Code
      </button>
      {sections.liveHere.map((row) => (
        <button key={row.sid} data-testid={`chooser-reconnect-here-${row.sid}`} onClick={() => onReconnectHere(row)}>
          Reconnect here
        </button>
      ))}
      {sections.liveElsewhere.map((row) => (
        <button key={row.sid} data-testid={`chooser-open-board-${row.sid}`} onClick={() => onOpenBoardAndReconnect(row)}>
          Open board & reconnect
        </button>
      ))}
      {sections.recent.map((row) => (
        <button key={row.sid} data-testid={`chooser-resume-${row.sid}`} onClick={() => onResume(row)}>
          Resume
        </button>
      ))}
    </div>
  ),
}));

// Task-launch-skip-chooser (2026-08-16): the minimal task-scoped choice —
// exposes one button per action (`onReconnect`/`onStartFresh`) and the
// match's `kind`, skipping the real component's layout/copy (covered by
// terminal-task-launch-choice.test.tsx).
vi.mock("./terminal-task-launch-choice", () => ({
  TerminalTaskLaunchChoice: ({
    open,
    match,
    onReconnect,
    onStartFresh,
    agent,
    onAgentChange,
  }: {
    open: boolean;
    match: TaskSessionMatch;
    onReconnect: () => void;
    onStartFresh: () => void;
    agent?: string;
    onAgentChange?: (agent: "claude" | "codex") => void;
  }) =>
    open ? (
      <div data-testid="task-choice" data-match-kind={match.kind} data-match-sid={match.row.sid} data-agent={agent ?? ""}>
        <button data-testid="task-choice-reconnect" onClick={onReconnect}>
          Reconnect
        </button>
        <button data-testid="task-choice-pick-claude" onClick={() => onAgentChange?.("claude")}>
          Claude Code
        </button>
        <button data-testid="task-choice-start-fresh" onClick={onStartFresh}>
          Start fresh anyway
        </button>
      </div>
    ) : null,
}));

import { TerminalDock } from "./terminal-dock";
import { requestBrowserLaunch } from "@/lib/terminal/launch-mode";
import { buildCompactPromptEssentials } from "@/lib/launch-claude-code";
import { markTabSidHeld, rememberLastTabSid, rememberTabSid, saveSessionSnapshot } from "@/lib/terminal/session-snapshot";
import { toast } from "sonner";

// Pop-out fix (2 Sep 2026): capture the dock's hand-off payload builder so a
// test can assert exactly what the popped window would be sent, without
// depending on BroadcastChannel delivery semantics in jsdom/node.
const capturedPopout = vi.hoisted(() => ({
  getPayload: null as null | (() => unknown),
  onReturnToDock: undefined as undefined | (() => void),
}));
vi.mock("@/lib/terminal/popout-channel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/terminal/popout-channel")>();
  return {
    ...actual,
    createDockPopoutMessageHandler: (opts: Parameters<typeof actual.createDockPopoutMessageHandler>[0]) => {
      capturedPopout.getPayload = opts.getPayload;
      capturedPopout.onReturnToDock = opts.onReturnToDock;
      return actual.createDockPopoutMessageHandler(opts);
    },
  };
});

function deferredRegistryResponse() {
  let resolve!: (rows: ChooserRegistryRow[]) => void;
  const promise = new Promise<ChooserRegistryRow[]>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Every OTHER fetch the dock's own effects fire (helper status) fails open
 * to null/[] — never hangs the test, and is irrelevant to this race. Only
 * `/api/terminal/session/list` (the registry — the ONE fetch this bug races
 * against) is wired to the caller-controlled deferred promise. Reattach
 * (rework 11's Reconnect-inside-the-overlay test) always succeeds — its own
 * failure handling is covered elsewhere. */
function stubFetch(registryPromise: Promise<ChooserRegistryRow[]>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/terminal/session/list") {
        return registryPromise.then((sessions) => ({ ok: true, json: async () => ({ sessions }) }));
      }
      if (url === "/api/terminal/session/reattach") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ sessionId: "reattached-session-id", browserToken: "reattached-token" }),
        });
      }
      return Promise.resolve({ ok: false, json: async () => ({}) });
    }),
  );
}

/** Registry fetch that fails `failCount` times before resolving with `rows`
 * (or fails on every attempt within the retry budget when `rows` is
 * omitted) — drives Bug A's retry-then-fail-closed path. Every other
 * endpoint behaves like `stubFetch`'s defaults. */
function stubFlakyRegistryFetch(failCount: number, rows?: ChooserRegistryRow[]) {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/terminal/session/list") {
        calls += 1;
        if (calls <= failCount) return Promise.reject(new Error("network down"));
        return Promise.resolve({ ok: true, json: async () => ({ sessions: rows ?? [] }) });
      }
      if (url === "/api/terminal/session/reattach") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ sessionId: "reattached-session-id", browserToken: "reattached-token" }),
        });
      }
      return Promise.resolve({ ok: false, json: async () => ({}) });
    }),
  );
}

function liveElsewhereRow(): ChooserRegistryRow {
  return {
    sid: "sid-live-elsewhere",
    ideaId: "idea-OTHER",
    ideaTitle: "Another Idea",
    taskId: null,
    taskTitle: null,
    machineLabel: null,
    cwd: "/Users/nick/projects/other",
    claudeSessionId: null,
    displayName: null,
    createdAt: new Date().toISOString(),
    status: "active",
    endedAt: null,
  };
}

/** A live session on THIS board — belongs in `liveHere`, exercises
 * `onReconnectHere` → `performReattach` (rather than `onOpenBoardAndReconnect`,
 * which navigates away instead). */
function liveHereRow(): ChooserRegistryRow {
  return {
    sid: "sid-live-here",
    ideaId: "idea-1",
    ideaTitle: "My Idea",
    taskId: null,
    taskTitle: null,
    machineLabel: null,
    cwd: "/Users/nick/projects/here",
    claudeSessionId: null,
    displayName: null,
    createdAt: new Date().toISOString(),
    status: "active",
    endedAt: null,
  };
}

/** A live session on THIS board, scoped to `taskId` — the exact-task match
 * task-launch-skip-chooser's dedupe should find. */
function liveHereRowForTask(taskId: string): ChooserRegistryRow {
  return { ...liveHereRow(), sid: `sid-live-here-${taskId}`, taskId };
}

/** An ENDED session (within the 48h a launch asks about), scoped to `taskId`. */
function recentRowForTask(taskId: string): ChooserRegistryRow {
  return {
    sid: `sid-recent-${taskId}`,
    ideaId: "idea-1",
    ideaTitle: "My Idea",
    taskId,
    taskTitle: "Do the thing",
    machineLabel: null,
    cwd: "/Users/nick/projects/here",
    claudeSessionId: null,
    displayName: null,
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    status: "ended",
    endedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(), // 1h ago — well within 48h
  };
}

/** Same as `recentRowForTask`, but on a DIFFERENT board (`idea-OTHER`) —
 * cross-board resume fix coverage: chooser-data.ts's Recent is never
 * idea-scoped, so this row is still offered on `idea-1`'s dock even though
 * it belongs elsewhere. */
function recentRowForTaskElsewhere(taskId: string): ChooserRegistryRow {
  return { ...recentRowForTask(taskId), sid: `sid-recent-elsewhere-${taskId}`, ideaId: "idea-OTHER" };
}

/** An ENDED, board-level (no taskId) session on THIS board — exercises the
 * general chooser's Resume action (not the task-scoped choice). */
function recentRowHere(): ChooserRegistryRow {
  return {
    sid: "sid-recent-here",
    ideaId: "idea-1",
    ideaTitle: "My Idea",
    taskId: null,
    taskTitle: null,
    machineLabel: null,
    cwd: "/Users/nick/projects/here",
    claudeSessionId: null,
    displayName: null,
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    status: "ended",
    endedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  };
}

/** Same as `recentRowHere`, but on a DIFFERENT board. */
function recentRowElsewhere(): ChooserRegistryRow {
  return { ...recentRowHere(), sid: "sid-recent-elsewhere", ideaId: "idea-OTHER" };
}

/**
 * Wait for the dock's seeded (pristine) tab, AND for React to flush the
 * passive effect that mirrors `sessions` into `sessionsRef` (card e4f3bfa2).
 * A bare `waitFor(...session-view)` can resolve in the gap between the commit
 * and that effect; a launch fired then can't see the pristine tab and appends
 * a 2nd one ("Found multiple elements by session-view"). Use this before any
 * `requestBrowserLaunch` that expects to reuse the seeded tab.
 */
async function waitForSeededTab() {
  await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
  await act(async () => {});
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  mockSearchParams.current = new URLSearchParams();
  // The dock reads this tab's remembered sids/snapshots (session-snapshot.ts)
  // straight from sessionStorage on mount — clear it so one test's tab state
  // never leaks into the next.
  window.sessionStorage.clear();
  reportEndedSidOverride.current = null;
  reportConnectedSidOverride.current = null;
  carryOnSummary.current = {};
  offersMock.current = new Map();
  approvalsMock.current = new Map();
  resumeEndedConvOverride.current = undefined;
  resumeEndedOwnSidOverride.current = "sid-ended-own-tab";
});

describe("TerminalDock — launch-bus race with the still-loading registry (Bug B)", () => {
  it("never mints while the registry fetch is in flight, then delivers the queued launch once it resolves to empty-launch", async () => {
    const registry = deferredRegistryResponse();
    stubFetch(registry.promise);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // The registry fetch is still in flight — nothing has minted yet.
    expect(screen.getByText(/Checking your sessions/)).toBeInTheDocument();
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();

    // The toolbar's "Launch Claude Code" fires the launch bus WHILE the
    // fetch is still unresolved — the exact race QA pinned. The old bug
    // minted here, synchronously, before the fetch ever landed.
    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();

    // The registry resolves with nothing live/recent anywhere → the decision
    // is "empty-launch" (nothing to choose between) — NOW it's safe to
    // deliver the queued launch, exactly as if the fetch had finished before
    // the click.
    registry.resolve([]);

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9");
    expect(screen.getAllByTestId("session-view")).toHaveLength(1); // never double-minted
  });

  it("routes a raced BOARD-LEVEL launch into the chooser (never a blind mint) once the resolved decision has something to choose between", async () => {
    const registry = deferredRegistryResponse();
    stubFetch(registry.promise);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // No taskId — a board-level launch (toolbar / dock "+"), unlike the
    // task-scoped tests further down (task-launch-skip-chooser, 2026-08-16):
    // a task-scoped launch now keys ONLY on whether ITS task has a match,
    // never on the global "is anything worth choosing between" decision this
    // test exercises.
    act(() => {
      requestBrowserLaunch();
    });
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();

    // A live session on another board resolves once the fetch lands — the
    // decision is "chooser" (something worth choosing between), so the
    // queued launch must route there, never straight to a blind mint.
    registry.resolve([liveElsewhereRow()]);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });

  // Regression (Nick, 7 Sep 2026): "Codex → In the browser" opened the chooser
  // with the toggle on Claude Code (the remembered pick), ignoring the explicit
  // Codex click — and handleChooserStartNew would then overwrite the payload's
  // agent with that stale toggle. The chooser's toggle must reflect the agent
  // the launch actually carried.
  it("seeds the chooser toggle from the explicit launch agent (Codex), not the remembered pick — registry already loaded", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    // A live session elsewhere → the resolved decision is "chooser".
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    // Default toggle before any launch is Claude (no remembered override in this test).
    expect(screen.getByTestId("chooser").dataset.agent).toBe("claude");

    act(() => {
      requestBrowserLaunch({ agent: "codex" });
    });

    await waitFor(() => expect(screen.getByTestId("chooser").dataset.agent).toBe("codex"));
  });

  // Card 89f64254 (14 Nov 2026): a board launch built for Codex waited in the
  // chooser, the picker was switched to Claude Code, and "Start new session"
  // started Claude Code with Codex's instructions (codex mcp add, AGENTS.md,
  // "pass agent: codex"). The instructions must follow the picker.
  it("starts Claude Code with Claude's instructions when a Codex launch is switched to Claude in the chooser", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());

    const essentials = buildCompactPromptEssentials({
      appUrl: "https://vibecodes.co.uk",
      ideaId: "idea-1",
      ideaTitle: "My Idea",
      mode: "existing",
      repoUrl: null,
      existingPath: "/Users/me/projects/my-idea",
      agent: "codex",
      guideBootstrap: true,
    });
    expect(`${essentials.head}${essentials.tail}`).toContain("codex mcp add vibecodes");
    act(() => {
      requestBrowserLaunch({ essentials, cwd: "/Users/me/projects/my-idea", agent: "codex" });
    });
    await waitFor(() => expect(screen.getByTestId("chooser").dataset.agent).toBe("codex"));

    fireEvent.click(screen.getByTestId("chooser-pick-claude"));
    await waitFor(() => expect(screen.getByTestId("chooser").dataset.agent).toBe("claude"));
    fireEvent.click(screen.getByTestId("chooser-start-new"));

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const view = screen.getByTestId("session-view");
    expect(view.dataset.launchAgent).toBe("claude");
    const instructions = view.dataset.launchInstructions ?? "";
    expect(instructions).toContain("claude mcp add -s local");
    expect(instructions).toContain("idea_id idea-1");
    expect(instructions).not.toMatch(/codex/i);
    expect(instructions).not.toContain("AGENTS.md");
  });

  it("seeds the chooser toggle from the explicit launch agent (Codex) even when the launch races the still-loading registry", async () => {
    const registry = deferredRegistryResponse();
    stubFetch(registry.promise);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // Launch fires before the registry resolves — deliverLaunch queues it
    // (deferredLaunchPendingRef) without yet knowing it's a chooser outcome.
    act(() => {
      requestBrowserLaunch({ agent: "codex" });
    });
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();

    // Resolving to something worth choosing between replays the queued launch
    // into the chooser — the deferred-replay branch must seed the toggle too.
    registry.resolve([liveElsewhereRow()]);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    // The chooser renders as soon as the decision is "chooser" — the toggle's
    // own state flush can trail by a tick, so poll for it (not a bare expect).
    await waitFor(() => expect(screen.getByTestId("chooser").dataset.agent).toBe("codex"));
  });

  it("mints immediately with no race when the registry is already loaded before the click (unchanged behaviour)", async () => {
    stubFetch(Promise.resolve([]));

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    // Registry already resolved to "empty-launch" — the dock seeds its usual
    // pristine tab with no launch-bus event involved at all.
    await waitForSeededTab();
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    // The empty-registry common case never shows the overlay, chooser, or
    // any other UI (rework 11 no-regression check).
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    // The pristine slot is reused in place — still exactly one tab, now
    // carrying the task launch (never a 2nd tab).
    await waitFor(() => expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9"));
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("TerminalDock — chooser overlay when a tab is already open (rework 11, card cbe60db5)", () => {
  /** Gets the dock's registry-loaded chooser to mint a first, genuinely
   * local tab via its own "Start new session" action — the same path a real
   * user takes, and the only way to reach a non-empty `sessions` list
   * without relying on the bug this rework fixes. */
  async function openFirstTabViaChooser() {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    return screen.getByTestId("session-view").dataset.key;
  }

  it("routes a launch into the chooser overlay even though a local tab is already open — no longer gated on sessions.length === 0", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The old bug: once ANY tab existed, `deliverLaunch` fell straight
    // through to `mintAndDeliver`, bypassing the chooser regardless of what
    // the registry still knew about (here, a live session on another
    // board). Firing the toolbar's launch again must still route through
    // the chooser — as an overlay, since a tab now exists.
    act(() => {
      requestBrowserLaunch();
    });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    // Never a blind 2nd mint — the overlay is showing instead of minting.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });

  it("never unmounts the already-open tab's TerminalSessionView when the overlay opens", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const firstKey = await openFirstTabViaChooser();
    expect(sessionViewMountSpy).toHaveBeenCalledTimes(1);
    expect(sessionViewMountSpy).toHaveBeenCalledWith(firstKey);

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    // Same tab, same key — never torn down and remounted underneath the
    // overlay. A real TerminalSessionView losing its mount would drop the
    // xterm buffer, the socket, and the heartbeat watchdog.
    expect(screen.getByTestId("session-view").dataset.key).toBe(firstKey);
    expect(sessionViewMountSpy).toHaveBeenCalledTimes(1);
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
  });

  it("Start new inside the overlay mints a 2nd tab and closes the overlay, leaving the first tab untouched", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const firstKey = await openFirstTabViaChooser();
    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chooser-start-new"));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key);
    expect(keys).toContain(firstKey); // appended a 2nd tab, never replaced the first
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
  });

  // Card 1141: a newly added tab must be scrolled into view in the tab row.
  it("scrolls the newly added, selected tab into view (card 1141)", async () => {
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      stubFetch(Promise.resolve([liveElsewhereRow()]));
      render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
      await openFirstTabViaChooser();
      act(() => {
        requestBrowserLaunch();
      });
      await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
      scrollSpy.mockClear();
      fireEvent.click(screen.getByTestId("chooser-start-new"));
      await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));

      const selected = screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true");
      expect(selected).toBeTruthy();
      await waitFor(() => expect(scrollSpy.mock.contexts).toContain(selected));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("Reconnect inside the overlay performs a non-destructive reattach (appends a tab) and closes the overlay, leaving the first tab untouched", async () => {
    stubFetch(Promise.resolve([liveHereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const firstKey = await openFirstTabViaChooser();
    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId(`chooser-reconnect-here-${liveHereRow().sid}`));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key);
    expect(keys).toContain(firstKey); // appended, never replaced the existing tab
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
  });

  it("Open board & reconnect inside the overlay closes it without minting or touching the existing tab", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const firstKey = await openFirstTabViaChooser();
    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId(`chooser-open-board-${liveElsewhereRow().sid}`));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Navigates to the other board — nothing local minted, first tab intact.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.getByTestId("session-view").dataset.key).toBe(firstKey);
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
  });
});

// Card 7ee218b1, Nick's field report 2026-08-23: with only one terminal
// open, the whole tab strip — including the rename pencil and the "+"
// button that starts a 2nd terminal — used to be hidden entirely (gated on
// `sessions.length > 1`). That made the side-by-side feature undiscoverable
// (its only entry point was invisible until a 2nd tab already existed) and
// made a lone session impossible to rename. The strip now shows at 1
// session too.
describe("TerminalDock — tab strip shows at a single session too (card 7ee218b1)", () => {
  async function openFirstTabViaChooser() {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    return screen.getByTestId("session-view").dataset.key as string;
  }

  it("shows the tab strip, the rename pencil and the '+' button with just one terminal open", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await openFirstTabViaChooser();

    expect(screen.getByRole("tablist", { name: "Terminal sessions" })).toBeInTheDocument();
    expect(screen.getByRole("tab")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Rename session/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New terminal session" })).toBeInTheDocument();
  });

  it("clicking '+' with only one terminal open delivers a launch — same routing every launch goes through (chooser, since another live session exists elsewhere)", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const firstKey = await openFirstTabViaChooser();

    fireEvent.click(screen.getByRole("button", { name: "New terminal session" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chooser-start-new"));

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key);
    expect(keys).toContain(firstKey);
  });

  it("the split-view toggle is a no-op with only one terminal open — nothing to split against", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await openFirstTabViaChooser();

    fireEvent.click(screen.getByRole("button", { name: "Split view: show two sessions side by side" }));

    // Still exactly one tab, still tabbed (not paned) — the toggle must not
    // leave `paneKeys`/`splitPreferred` in a state that only a 2nd session
    // arriving would silently repair.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.getByRole("tablist", { name: "Terminal sessions" })).toBeInTheDocument();
  });
});

// Card cbe60db5, Nick's field report 2026-08-15 (Bug A): a hard refresh
// silently minted a brand-new session instead of reattaching, because the
// registry fetch's catch block collapsed EVERY failure into `[]` —
// indistinguishable from a genuinely empty registry, so `decideEntryBehaviour`
// routed to `empty-launch` and the seed effect auto-minted with no chooser
// and no visible error. This is the SAME null-vs-`[]` bug rework 9 already
// fixed for the still-loading path, reintroduced on the error path.
describe("TerminalDock — registry fetch failure never collapses into confirmed-empty (Bug A)", () => {
  it("keeps registryRows unresolved (never auto-mints) and surfaces a retryable error once every retry is exhausted", async () => {
    stubFlakyRegistryFetch(99); // fails every attempt within the retry budget

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // Still "checking…" throughout — a failed fetch must never masquerade as
    // a confirmed-empty registry.
    expect(screen.getByText(/Checking your sessions/)).toBeInTheDocument();

    await waitFor(() => expect(toast.error).toHaveBeenCalled(), { timeout: 5000 });
    const [, opts] = vi.mocked(toast.error).mock.calls[0] as [string, { action?: { label: string } }];
    expect(opts.action?.label).toBe("Retry");

    // Never auto-minted a fresh session — the old bug's exact failure mode —
    // and the dock is still honestly showing "still checking", not a chooser
    // or an empty-launch tab.
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
    expect(screen.getByText(/Checking your sessions/)).toBeInTheDocument();
  });

  it("recovers once a retry succeeds and proceeds with the resolved decision", async () => {
    stubFlakyRegistryFetch(1, []); // first attempt fails, the retry succeeds with a genuinely empty registry

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument(), { timeout: 5000 });
    expect(toast.error).not.toHaveBeenCalled();
  });
});

// Task-launch-skip-chooser (Nick's explicit product decision, 2026-08-16):
// QA confirmed the cross-board chooser was working exactly as originally
// designed for EVERY launch source, task-scoped or not — Nick then decided
// that's wrong for a task-specific launch specifically. Clicking "Launch
// Claude Code" on a specific task is unambiguous intent: it must start
// immediately with NO chooser, UNLESS this EXACT task already has a
// live-or-recent session, in which case a small task-scoped choice (never
// the full cross-board chooser) is the only interstitial allowed.
describe("TerminalDock — task-launch-skip-chooser (Nick's explicit product decision, 2026-08-16)", () => {
  it("auto-starts a task launch with no chooser at all when this exact task has no existing session, even though other sessions exist elsewhere", async () => {
    // A live session exists (on another board, for no particular task) —
    // under the OLD behaviour this alone put the global decision at
    // "chooser" and would have blocked every launch, task-scoped or not.
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9");
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-choice")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the minimal task-scoped choice (never the full chooser) when this exact task already has a LIVE session", async () => {
    stubFetch(Promise.resolve([liveHereRowForTask("task-9"), liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());
    expect(screen.getByTestId("task-choice").dataset.matchKind).toBe("live-here");
    expect(screen.getByTestId("task-choice").dataset.matchSid).toBe("sid-live-here-task-9");
    // Never the full generic chooser — no cross-board content, no other tasks.
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });

  it("shows the minimal task-scoped choice when this exact task has a RECENT (ended, ≤48h) session", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());
    expect(screen.getByTestId("task-choice").dataset.matchKind).toBe("recent");
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });

  // Card 79a0046c (Nick's field report, 2026-08-19): the ended session for
  // this task had no recorded folder, so the choice dialog opened with Resume
  // hidden and "Start fresh anyway" as its ONLY button — an interstitial in
  // front of the exact mint it was gating. Nothing to choose between → don't
  // ask; just start, same as if no session existed.
  it("auto-starts when this task's only RECENT session has no recorded folder — no dead-end one-button dialog", async () => {
    stubFetch(Promise.resolve([{ ...recentRowForTask("task-9"), cwd: null }]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9");
    expect(screen.queryByTestId("task-choice")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  // The skip is scoped to unresumable ENDED sessions. A RUNNING one still
  // stops the launch even with no folder recorded — reattaching to a live
  // session never needed one, so Reconnect is a genuine second option.
  it("still shows the task choice when this task's LIVE session has no recorded folder", async () => {
    stubFetch(Promise.resolve([{ ...liveHereRowForTask("task-9"), cwd: null }]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());
    expect(screen.getByTestId("task-choice").dataset.matchKind).toBe("live-here");
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });

  it("auto-starts (no false-positive dedupe) when the only existing session belongs to a DIFFERENT task", async () => {
    stubFetch(Promise.resolve([liveHereRowForTask("task-OTHER")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9");
    expect(screen.queryByTestId("task-choice")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
  });

  it("Reconnect inside the task choice reattaches the exact-task live session", async () => {
    stubFetch(Promise.resolve([liveHereRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });
    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("task-choice-reconnect"));

    await waitFor(() => expect(screen.queryByTestId("task-choice")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
  });

  it("Start fresh anyway inside the task choice mints a brand-new session for the task, ignoring the match", async () => {
    stubFetch(Promise.resolve([liveHereRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });
    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("task-choice-start-fresh"));

    await waitFor(() => expect(screen.queryByTestId("task-choice")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9");
  });

  // Card 89f64254 (14 Nov 2026), the card dialog's side of it: a card launch
  // built for Codex, switched to Claude Code in the dialog, then "Start fresh
  // anyway". The instructions must follow the dialog's picker, card kept.
  it("Start fresh anyway starts Claude Code with Claude's instructions when a Codex card launch is switched to Claude in the dialog", async () => {
    stubFetch(Promise.resolve([liveHereRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const essentials = buildCompactPromptEssentials({
      appUrl: "https://vibecodes.co.uk",
      ideaId: "idea-1",
      ideaTitle: "My Idea",
      mode: "existing",
      repoUrl: null,
      existingPath: "/Users/me/projects/my-idea",
      taskId: "task-9",
      agent: "codex",
      guideBootstrap: true,
    });
    expect(`${essentials.head}${essentials.tail}`).toContain("codex mcp add vibecodes");
    act(() => {
      requestBrowserLaunch({
        essentials,
        cwd: "/Users/me/projects/my-idea",
        taskId: "task-9",
        taskTitle: "Do the thing",
        agent: "codex",
      });
    });
    await waitFor(() => expect(screen.getByTestId("task-choice").dataset.agent).toBe("codex"));

    fireEvent.click(screen.getByTestId("task-choice-pick-claude"));
    await waitFor(() => expect(screen.getByTestId("task-choice").dataset.agent).toBe("claude"));
    fireEvent.click(screen.getByTestId("task-choice-start-fresh"));

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const view = screen.getByTestId("session-view");
    expect(view.dataset.taskId).toBe("task-9");
    expect(view.dataset.launchAgent).toBe("claude");
    const instructions = view.dataset.launchInstructions ?? "";
    expect(instructions).toContain("claude mcp add -s local");
    expect(instructions).toContain("task_id task-9");
    expect(instructions).not.toMatch(/codex/i);
    expect(instructions).not.toContain("AGENTS.md");
  });

  it("still queues a task launch during the still-loading registry race, then resolves to the minimal task choice once the match is known", async () => {
    const registry = deferredRegistryResponse();
    stubFetch(registry.promise);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-choice")).not.toBeInTheDocument();

    registry.resolve([liveHereRowForTask("task-9")]);

    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });
});

// Card eaa55290 (Nick's field report, 2026-08-17): "no way to tell another
// session is already active on this board" — Nick ran two terminal tabs on
// the same board at once with no indication either existed, only noticing
// via one tab's own internal narration text. The persistent badge below is
// driven by `liveSessionsElsewhereOnThisBoard` (chooser-data.ts, unit-tested
// there); this suite covers it wired into the actual dock bar, which is
// ALWAYS rendered (collapsed and expanded both show the same top bar — only
// the body below it toggles).
describe("TerminalDock — another-session-here badge (card eaa55290)", () => {
  /** A registry fetch stub whose `/api/terminal/session/list` response
   * changes across calls (`sequence[n]`, clamped to the last entry) and
   * whose `/api/terminal/session/reattach` always fails — the same
   * `void refreshRegistry()`-on-failure fallback the "Bug A" retry tests
   * above exercise, reused here as the trigger for a live registry update. */
  function stubRegistrySequenceWithFailingReattach(sequence: ChooserRegistryRow[][]) {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list") {
          const rows = sequence[Math.min(call, sequence.length - 1)];
          call += 1;
          return Promise.resolve({ ok: true, json: async () => ({ sessions: rows }) });
        }
        if (url === "/api/terminal/session/reattach") {
          return Promise.resolve({ ok: false, json: async () => ({ error: "Session ended" }) });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
  }

  it("stays hidden when no session is live on this board", async () => {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.queryByText(/running here, not in this window/)).not.toBeInTheDocument();
  });

  it("stays hidden when the only live session here is this tab's own", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(Promise.resolve([{ ...liveHereRow(), sid: "own-sid" }]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    expect(screen.queryByText(/running here, not in this window/)).not.toBeInTheDocument();
  });

  it("shows singular copy for exactly one other live session on this board", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(
      Promise.resolve([
        { ...liveHereRow(), sid: "own-sid" },
        { ...liveHereRow(), sid: "other-sid" },
      ]),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByText("1 more running here, not in this window")).toBeInTheDocument());
    // Never worded as a stranger's session — Phase 1 is same-user-only (the
    // investigation step confirmed terminal_sessions RLS is owner-only).
    expect(screen.queryByText(/someone else/i)).not.toBeInTheDocument();
  });

  // Card 1141: with every warning showing, the folded bar used to push "My
  // sessions" and "Expand" off the right edge. jsdom has no layout, so this
  // pins the classes that make the warnings give way instead.
  it("keeps the My sessions and Expand buttons from being pushed out by the warning chips (card 1141)", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(
      Promise.resolve([
        { ...liveHereRow(), sid: "own-sid" },
        { ...liveHereRow(), sid: "other-sid" },
      ]),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const chip = await screen.findByTestId("hidden-here-note");
    const chipGroup = chip.parentElement as HTMLElement;
    expect(chipGroup.className).toMatch(/\bmin-w-0\b/);
    expect(chipGroup.className).toMatch(/\boverflow-hidden\b/);
    const my = screen.getByRole("button", { name: /^My terminal sessions/ });
    expect(my.className).toMatch(/\bshrink-0\b/);
    const toggle = screen.getByRole("button", { name: /^(Open terminal sessions|Expand terminal panel)$/ });
    expect(toggle.className).toMatch(/\bshrink-0\b/);
  });

  it("shows a count for 2+ other live sessions on this board", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(
      Promise.resolve([
        { ...liveHereRow(), sid: "own-sid" },
        { ...liveHereRow(), sid: "other-sid-1" },
        { ...liveHereRow(), sid: "other-sid-2" },
      ]),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByText("2 more running here, not in this window")).toBeInTheDocument());
  });

  it("the note opens a list of the hidden sessions with Reconnect (re-attach, never create) and End (card 1142)", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(
      Promise.resolve([
        { ...liveHereRow(), sid: "own-sid" },
        { ...liveHereRow(), sid: "other-sid-1" },
        { ...liveHereRow(), sid: "other-sid-2" },
      ]),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const note = await screen.findByTestId("hidden-here-note");
    fireEvent.click(note);
    expect(await screen.findByText("Running on this board, not in this window")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Reconnect:/ })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^End session:/ })).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: /^Reconnect:/ })[0]);
    const fetchMock = vi.mocked(globalThis.fetch);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === "/api/terminal/session/reattach")).toBe(true),
    );
    expect(fetchMock.mock.calls.some(([u]) => u === "/api/terminal/session")).toBe(false);
  });

  it("never counts a live session on a DIFFERENT board", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(Promise.resolve([{ ...liveHereRow(), sid: "own-sid" }, liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    expect(screen.queryByText(/running here, not in this window/)).not.toBeInTheDocument();
  });

  it("updates reactively — appears once a registry refresh reveals a 2nd live session here", async () => {
    rememberLastTabSid("own-sid");
    const ownRow = { ...liveHereRow(), sid: "own-sid" };
    const otherRow = { ...liveHereRow(), sid: "other-sid" };
    stubRegistrySequenceWithFailingReattach([[ownRow], [ownRow, otherRow]]);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    expect(screen.queryByText(/running here, not in this window/)).not.toBeInTheDocument();

    // Force a registry refresh via the same fallback `performReattach`'s
    // failure path already triggers (see the Bug A retry tests above) —
    // clicking "Reconnect here" on the sole (own) live-here row, whose
    // reattach is stubbed to fail, so the dock's own `refreshRegistry()`
    // runs and picks up the 2nd row.
    fireEvent.click(screen.getByTestId("chooser-reconnect-here-own-sid"));

    await waitFor(() => expect(screen.getByText("1 more running here, not in this window")).toBeInTheDocument());
  });
});

// Card 1142 — Reconnect from the limit screen re-attaches, never creates, and
// the failed limit tab goes away only when the re-attach worked.
describe("TerminalDock — limit screen Reconnect (card 1142)", () => {
  async function openLimitTab() {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const failedKey = screen.getByTestId("session-view").getAttribute("data-key")!;
    fireEvent.click(screen.getByTestId(`report-cap-${failedKey}`));
    return failedKey;
  }
  const calls = (url: string) => vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => u === url);

  it("same board: re-attaches, never creates, focuses the new tab and removes the failed one", async () => {
    stubFetch(Promise.resolve([liveHereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const failedKey = await openLimitTab();
    fireEvent.click(await screen.findByTestId("cap-reconnect-sid-live-here"));
    await waitFor(() => expect(calls("/api/terminal/session/reattach")).toHaveLength(1));
    await waitFor(() => {
      const views = screen.getAllByTestId("session-view");
      expect(views).toHaveLength(1);
      expect(views[0].getAttribute("data-key")).not.toBe(failedKey);
      expect(views[0].getAttribute("data-active")).toBe("true");
    });
    expect(calls("/api/terminal/session")).toHaveLength(0);
  });

  it("other board: routes to that board's ?reconnect= link", async () => {
    mockRouterPush.mockClear();
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await openLimitTab();
    fireEvent.click(await screen.findByTestId("cap-reconnect-sid-live-elsewhere"));
    await waitFor(() =>
      expect(mockRouterPush).toHaveBeenCalledWith("/ideas/idea-OTHER/board?reconnect=sid-live-elsewhere"),
    );
    expect(calls("/api/terminal/session")).toHaveLength(0);
  });

  it("a failed re-attach leaves the failed tab where it is", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list")
          return Promise.resolve({ ok: true, json: async () => ({ sessions: [liveHereRow()] }) });
        if (url === "/api/terminal/session/reattach")
          return Promise.resolve({ ok: false, json: async () => ({ error: "Session ended" }) });
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const failedKey = await openLimitTab();
    fireEvent.click(await screen.findByTestId("cap-reconnect-sid-live-here"));
    await waitFor(() => expect(calls("/api/terminal/session/reattach")).toHaveLength(1));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    const views = screen.getAllByTestId("session-view");
    expect(views).toHaveLength(1);
    expect(views[0].getAttribute("data-key")).toBe(failedKey);
  });
});

// Card 1142 — the board note's list and its three wordings.
describe("TerminalDock — hidden sessions note: End and wording (card 1142)", () => {
  const rows3 = () => [
    { ...liveHereRow(), sid: "own-sid" },
    { ...liveHereRow(), sid: "other-sid-1" },
    { ...liveHereRow(), sid: "other-sid-2" },
  ];

  it("End in the list posts once to the end route with that sid, and the row goes after the refresh", async () => {
    rememberLastTabSid("own-sid");
    let live = rows3();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list")
          return Promise.resolve({ ok: true, json: async () => ({ sessions: live }) });
        if (url === "/api/terminal/session/end") {
          live = live.filter((r) => r.sid !== "other-sid-1");
          return Promise.resolve({ ok: true, json: async () => ({}) });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    fireEvent.click(await screen.findByTestId("hidden-here-note"));
    expect(screen.getAllByRole("button", { name: /^End session:/ })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: /^End session:/ })[0]);
    const endCalls = () =>
      vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => u === "/api/terminal/session/end");
    await waitFor(() => expect(endCalls()).toHaveLength(1));
    expect(JSON.parse(String((endCalls()[0][1] as RequestInit).body)).sid).toBe("other-sid-1");
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^End session:/ })).toHaveLength(1));
    expect(endCalls()).toHaveLength(1);
  });

  it("the open tab row shows the short note; on a phone width it shrinks to the number with the long text for screen readers", async () => {
    stubFetch(
      Promise.resolve([
        { ...liveHereRow(), sid: "other-sid-1" },
        { ...liveHereRow(), sid: "other-sid-2" },
      ]),
    );
    const visibleText = (el: HTMLElement) => {
      const c = el.cloneNode(true) as HTMLElement;
      c.querySelectorAll(".sr-only").forEach((x) => x.remove());
      return (c.textContent ?? "").trim();
    };
    const original = window.innerWidth;
    try {
      render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
      await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("chooser-start-new"));
      await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
      const expandBtn = screen.queryByRole("button", { name: "Expand terminal panel" });
      if (expandBtn) fireEvent.click(expandBtn);
      const note = await screen.findByTestId("hidden-here-note");
      expect(visibleText(note)).toBe("⚠2 more here");

      window.innerWidth = 375;
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(visibleText(screen.getByTestId("hidden-here-note"))).toBe("⚠2"));
      const n = screen.getByTestId("hidden-here-note");
      expect(n.querySelector(".sr-only")?.textContent).toContain("2 more running here, not in this window");
    } finally {
      window.innerWidth = original;
    }
  });

  it("the folded bar shows the short wording on a phone and the long one from 768px of bar width up; screen readers get the long one", async () => {
    rememberLastTabSid("own-sid");
    stubFetch(Promise.resolve(rows3()));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const note = await screen.findByTestId("hidden-here-note");
    const long = within(note).getByText("2 more running here, not in this window");
    const short = within(note).getByText("2 more here");
    expect(long.className).toContain("hidden @3xl:inline");
    expect(short.className).toContain("@3xl:hidden");
    // The bar itself (not the window) decides, so the team chat narrowing it drops the long wording.
    expect(note.closest(".\\@container")).not.toBeNull();
    expect(note.textContent).toContain("(2 more running here, not in this window)");
  });
});

// Cross-board resume fix (bug 62e57071, Sentinel's investigation): resuming
// a Recent row belonging to a DIFFERENT board used to mint a session under
// WHICHEVER board's dock happened to be open, carrying the foreign row's
// task/cwd along with it. These pin the fix at both origination points
// (the general chooser's Resume, and the task-launch-skip-chooser's recent
// arm) — same-board resumes must mint exactly as before (no navigation, no
// extra click) — plus the `?resume=<sid>` pickup a cross-board navigation
// lands on.
describe("TerminalDock — cross-board resume (bug 62e57071)", () => {
  it("chooser Resume on a SAME-board Recent row mints locally, unchanged — no navigation", async () => {
    stubFetch(Promise.resolve([recentRowHere()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`chooser-resume-${recentRowHere().sid}`));

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it("chooser Resume on a CROSS-board Recent row navigates to that row's own board instead of minting here", async () => {
    stubFetch(Promise.resolve([recentRowElsewhere()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`chooser-resume-${recentRowElsewhere().sid}`));

    expect(mockRouterPush).toHaveBeenCalledWith(
      `/ideas/idea-OTHER/board?resume=${encodeURIComponent(recentRowElsewhere().sid)}`,
    );
    // Nothing minted locally under this (wrong) board.
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });

  it("the task-choice recent arm mints locally for a SAME-board task match, unchanged", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });
    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("task-choice-reconnect"));

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it("the task-choice recent arm ALSO navigates for a cross-board task match, instead of minting here (propagation: closes the 2nd origination point)", async () => {
    stubFetch(Promise.resolve([recentRowForTaskElsewhere("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
    });
    await waitFor(() => expect(screen.getByTestId("task-choice")).toBeInTheDocument());
    expect(screen.getByTestId("task-choice").dataset.matchKind).toBe("recent");

    fireEvent.click(screen.getByTestId("task-choice-reconnect"));

    expect(mockRouterPush).toHaveBeenCalledWith(
      `/ideas/idea-OTHER/board?resume=${encodeURIComponent(recentRowForTaskElsewhere("task-9").sid)}`,
    );
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
  });

  it("landing with ?resume=<sid> mints the matching Recent row from THIS board's own (idea-unscoped) registry fetch, with no chooser shown", async () => {
    mockSearchParams.current = new URLSearchParams({ resume: recentRowHere().sid });
    stubFetch(Promise.resolve([recentRowHere()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
  });

  // Card 93f562ae: the list shows a conversation once, but an ended tab's own
  // Resume button links to the session it ran, which may be an earlier one.
  it("landing with ?resume=<sid> of an earlier session of a conversation resumes the one that is listed", async () => {
    const earlier = { ...recentRowHere(), sid: "sid-earlier", claudeSessionId: "convo-1", endedAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString() };
    mockSearchParams.current = new URLSearchParams({ resume: earlier.sid });
    stubFetch(Promise.resolve([{ ...recentRowHere(), claudeSessionId: "convo-1" }, earlier]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("landing with ?resume=<sid> for a row that's no longer in the registry surfaces a toast instead of silently doing nothing", async () => {
    mockSearchParams.current = new URLSearchParams({ resume: "sid-long-gone" });
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/expired/)));
    // An empty registry is also "empty-launch" (F1's unchanged idle P1 slot)
    // — that pristine tab is expected here (never a resume-mint carrying the
    // vanished row's data), so only its shape is asserted, not its absence.
    expect(screen.getByTestId("session-view").dataset.taskId).toBe("");
  });

  // Perpetuation fix (Sentinel's finding — "perpetuates a mis-file forever"):
  // an already-mounted tab's OWN "Resume this conversation" button must
  // obey the same board-correctness the chooser/task-choice Resume actions
  // above do, or a session that was ever mis-filed onto the wrong board
  // keeps re-minting under that same wrong board every time someone clicks
  // Resume on it — this is the PERPETUATION point, not just the origination
  // point the tests above cover. QA mutation-tested `handleResumeEndedSession`
  // by gutting its routing decision to an unconditional mint; that mutation
  // survived every other test in this suite untouched, so this test exists
  // specifically to kill it.
  it("an already-mounted tab's own Resume navigates to the entry's own board when it differs from the current one — never an in-place mint", async () => {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // The dock auto-seeds one pristine tab for an empty registry (F1) — its
    // `entry.ideaId` starts unset (createPristineEntry never sets it). A
    // board-level launch carrying a FOREIGN `ideaId` reuses that pristine
    // slot (mintAndDeliver's pristine-reuse path), giving this tab a
    // recorded board that differs from the one currently open — exactly the
    // "already mis-filed" precondition this fix exists for.
    await waitForSeededTab();
    act(() => {
      requestBrowserLaunch({ ideaId: "idea-OTHER" });
    });
    await waitFor(() => expect(screen.getByTestId("session-view").dataset.ideaId).toBe("idea-OTHER"));
    expect(screen.getAllByTestId("session-view")).toHaveLength(1); // reused the pristine slot, no 2nd tab

    const key = screen.getByTestId("session-view").dataset.key;
    fireEvent.click(screen.getByTestId(`resume-ended-${key}`));

    expect(mockRouterPush).toHaveBeenCalledWith(
      `/ideas/idea-OTHER/board?resume=${encodeURIComponent("sid-ended-own-tab")}`,
    );
    // Never minted a 2nd tab in place under the wrong (currently open) board.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });

  it("an already-mounted tab's own Resume mints in place (no navigation) when its recorded board matches the current one", async () => {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitForSeededTab();
    // Same setup as the cross-board test above, but the launch's `ideaId`
    // matches the currently-open board this time.
    act(() => {
      requestBrowserLaunch({ ideaId: "idea-1" });
    });
    await waitFor(() => expect(screen.getByTestId("session-view").dataset.ideaId).toBe("idea-1"));

    const key = screen.getByTestId("session-view").dataset.key;
    fireEvent.click(screen.getByTestId(`resume-ended-${key}`));

    expect(mockRouterPush).not.toHaveBeenCalled();
    // A genuine local mint happened (never a silent no-op) — this board's
    // own dock delivered the resume itself instead of navigating away. This
    // test never puts the tab into a reported "ended" state (see the
    // dedicated reclaim test just below for that), so mintAndDeliver's
    // reclaim check can't match and it falls through to appending — the
    // pristine slot was already used by the `requestBrowserLaunch` above,
    // so this is a genuine 2nd tab.
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
  });

  // Card df29b85e (field report 22 Aug 2026): "Resuming an ended terminal
  // session correctly mints a NEW session, but the dock always opens it in a
  // NEW tab, leaving the dead tab behind." Same setup as the test just
  // above — same-board resume — but this one first drives the tab into a
  // reported "session-ended" state with the SAME sid the "Resume this
  // conversation" button fires (`report-ended-own-sid-${key}`, see the stub's
  // doc), so `mintAndDeliver`'s ended-tab reclaim (`findReclaimableEndedSlot`)
  // has what it needs to take this exact tab over instead of appending a
  // sibling next to it.
  it("an already-mounted tab's own Resume reclaims that SAME tab in place — never leaves the dead tab behind (card df29b85e)", async () => {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitForSeededTab();
    act(() => {
      requestBrowserLaunch({ ideaId: "idea-1" });
    });
    await waitFor(() => expect(screen.getByTestId("session-view").dataset.ideaId).toBe("idea-1"));

    const key = screen.getByTestId("session-view").dataset.key;
    fireEvent.click(screen.getByTestId(`report-ended-own-sid-${key}`));
    fireEvent.click(screen.getByTestId(`resume-ended-${key}`));

    // Still exactly one tab, and it's the SAME tab (same key) — reclaimed in
    // place, not replaced by a new one leaving the ended tab behind.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.getByTestId("session-view").dataset.key).toBe(key);
  });

  // Card e4f3bfa2 (flaky "Found multiple elements by session-view"): the
  // dock keeps `sessionsRef` in step with `sessions` from a passive effect,
  // so for a moment after the seeded tab lands in the DOM the ref still reads
  // []. A launch fired in exactly that gap (a MutationObserver callback runs
  // right after the commit, before React flushes passive effects — which is
  // what a bare `waitFor(...session-view)` does under load) can't see the
  // pristine tab and appends a 2nd one. This pins the interleaving, and
  // proves `waitForSeededTab` closes it, so the other tests can rely on it.
  // If the ref sync moves to useLayoutEffect, delete the first half (the
  // 2-tab assertion): it pins today's flaw, not a wanted behaviour.
  it("a launch fired the instant the seeded tab appears does not see it yet; waitForSeededTab waits that out", async () => {
    stubFetch(Promise.resolve([]));
    let launchedInTheGap = false;
    const observer = new MutationObserver(() => {
      if (launchedInTheGap || !document.querySelector('[data-testid="session-view"]')) return;
      launchedInTheGap = true;
      requestBrowserLaunch({ ideaId: "idea-1" });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    // The observer's launch above stands in for a test that proceeds the
    // moment the tab shows up. The dock must not have reused the pristine
    // slot — that is the (harmless, test-only) gap being pinned.
    await waitFor(() => expect(launchedInTheGap).toBe(true));
    observer.disconnect();
    await act(async () => {});
    expect(screen.getAllByTestId("session-view").length).toBe(2);
    cleanup();

    // Same sequence through the helper: the launch fires only after the
    // passive effects have flushed, so the pristine slot is reused.
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitForSeededTab();
    act(() => {
      requestBrowserLaunch({ ideaId: "idea-1" });
    });
    await waitFor(() => expect(screen.getByTestId("session-view").dataset.ideaId).toBe("idea-1"));
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });
});

// Card c0b790d6 (investigation: Sentinel; fix: Atlas). Root cause: an ended
// tab's "Resume this conversation" asks `reconnectIfConversationLive` before
// minting, but `registryRowsRef` is a SNAPSHOT that only refreshes on mount
// / visibilitychange / online / failed reattach / chooser fallback — a tab
// whose own session just ended can still see ITS OWN sid in that snapshot
// reading `status: "active"`. Without the fix, Resume "reconnects" to that
// stale row (i.e. itself), hits the relay's real 409 "This session has
// ended", and the user sees a reattach failure instead of a fresh session.
describe("TerminalDock — ended panel's Resume never reattaches to its own stale registry row (card c0b790d6)", () => {
  it("excludes a stale self-match and mints fresh instead of reattaching", async () => {
    let registryCallCount = 0;
    const fetchMock = vi.fn((url: string) => {
      if (url === "/api/terminal/session/list") {
        registryCallCount += 1;
        if (registryCallCount === 1) {
          // Mount: nothing live/recent — seeds a pristine tab (F1).
          return Promise.resolve({ ok: true, json: async () => ({ sessions: [] }) });
        }
        // Every later call (the wake-recheck refresh below) reports a STALE
        // "active" row for THIS TAB'S OWN sid, carrying the conversation id
        // its own "Resume" button is about to ask for — the bug's exact
        // precondition.
        return Promise.resolve({
          ok: true,
          json: async () => ({
            sessions: [
              {
                sid: "sid-ended-own-tab",
                ideaId: "idea-1",
                ideaTitle: "My Idea",
                taskId: null,
                taskTitle: null,
                machineLabel: null,
                cwd: "/Users/nick/projects/here",
                claudeSessionId: "conv-1",
                displayName: null,
                createdAt: new Date().toISOString(),
                status: "active",
                endedAt: null,
              },
            ],
          }),
        });
      }
      if (url === "/api/terminal/session/reattach") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ sessionId: "reattached-session-id", browserToken: "reattached-token" }),
        });
      }
      return Promise.resolve({ ok: false, json: async () => ({}) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const key = screen.getByTestId("session-view").dataset.key!;

    // Load the stale "active" self-row into registryRows — any of the
    // dock's own refresh triggers works; visibilitychange mirrors the
    // wake-recheck tests above.
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(registryCallCount).toBeGreaterThan(1));

    // This tab's own "Resume this conversation" always fires sid
    // "sid-ended-own-tab" (mirrors the real ended panel's `pair.sessionId`);
    // give its payload the SAME conversation id the stale row carries.
    resumeEndedConvOverride.current = "conv-1";
    fireEvent.click(screen.getByTestId(`resume-ended-${key}`));

    // Never reattaches to the stale self-match.
    expect(fetchMock.mock.calls.some(([u]) => u === "/api/terminal/session/reattach")).toBe(false);
    // Never shows the "already running — reconnecting" copy the live-match
    // branch fires (that copy would be a lie here — it IS this tab).
    expect(toast.info).not.toHaveBeenCalledWith(expect.stringContaining("already running"));
    // Mints fresh in place instead — same tab reclaimed (its own sid
    // matches), no navigation, no 2nd tab left behind.
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.getByTestId("session-view").dataset.key).toBe(key);
  });

  it("a tab reaching session-ended marks its own registry row ended locally, so it stops reading live-active elsewhere too", async () => {
    let registryCallCount = 0;
    const fetchMock = vi.fn((url: string) => {
      if (url === "/api/terminal/session/list") {
        registryCallCount += 1;
        if (registryCallCount === 1) {
          return Promise.resolve({ ok: true, json: async () => ({ sessions: [] }) });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            sessions: [
              {
                sid: "sid-ended-own-tab",
                ideaId: "idea-1",
                ideaTitle: "My Idea",
                taskId: null,
                taskTitle: null,
                machineLabel: null,
                cwd: "/Users/nick/projects/here",
                claudeSessionId: "conv-1",
                displayName: null,
                createdAt: new Date().toISOString(),
                status: "active",
                endedAt: null,
              },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: false, json: async () => ({}) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const key = screen.getByTestId("session-view").dataset.key!;

    // Load the "active" row for this tab's own sid into registryRows.
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(registryCallCount).toBeGreaterThan(1));

    // This tab's OWN session now reaches session-ended, reporting that SAME
    // sid — the dock must patch that row to "ended" locally, without an
    // extra registry fetch (no 3rd `/api/terminal/session/list` call).
    reportEndedSidOverride.current = "sid-ended-own-tab";
    fireEvent.click(screen.getByTestId(`report-ended-${key}`));
    expect(registryCallCount).toBe(2); // no refreshRegistry() fired by the patch itself

    // Prove the patch, not `excludeSid`, is what stops a match: fire Resume
    // with an excludeSid that does NOT equal the patched row's sid — if the
    // row were still reading "active", this would find and reconnect to it.
    resumeEndedOwnSidOverride.current = "sid-some-other-tab";
    resumeEndedConvOverride.current = "conv-1";
    fireEvent.click(screen.getByTestId(`resume-ended-${key}`));

    expect(fetchMock.mock.calls.some(([u]) => u === "/api/terminal/session/reattach")).toBe(false);
    expect(toast.info).not.toHaveBeenCalledWith(expect.stringContaining("already running"));
    expect(mockRouterPush).not.toHaveBeenCalled();
  });
});

// Nick's field report, 2026-08-19. From an ENDED session he clicked "View my
// other sessions" and got the "My sessions" popup — which filters to
// `status === "active"` by construction (terminal-my-sessions-panel.tsx's
// `running` memo), so it can never contain the ended/resumable rows the
// link's own wording promises. The list he wanted — "Recent — ended in the
// last 14 days", with a per-row Resume — lives in the CHOOSER, and until now the
// only way to reach it was the toolbar's Launch Claude Code.
//
// `onCapExceeded` keeps pointing at the My sessions panel on purpose: a cap
// refusal genuinely IS about what's running, so that list is the right one
// there. Only the ended panel's browse link moved.
describe("TerminalDock — ended panel's 'View my other sessions' opens the chooser, not the running-only panel (Nick's field report 2026-08-19)", () => {
  async function openFirstTabViaChooser() {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
  }

  it("opens the chooser overlay — the list that actually has resumable ended sessions in it", async () => {
    // A recent ENDED row is exactly what the old wiring could never show.
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("view-my-other-sessions"));

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    // The whole point: the ended row is present and offers Resume.
    expect(screen.getByTestId("chooser-resume-sid-recent-task-9")).toBeInTheDocument();
  });

  it("never mints a session just for looking", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    fireEvent.click(screen.getByTestId("view-my-other-sessions"));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
  });

  it("is dismissible — browsing has no pending launch to resolve, so Escape closes it", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    fireEvent.click(screen.getByTestId("view-my-other-sessions"));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Backed out of, not acted on — no new tab, and the open one is intact.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
  });

  it("a LAUNCH-opened overlay can be escaped too (Nick, 2026-08-19) — and abandoning it launches nothing", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape" });

    // Nothing is minted until a click inside the chooser, so backing out of a
    // fired launch is free — and a dialog with no exit is a trap, whatever
    // the launch was supposed to resolve to.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Backed out, not acted on: no new tab, and the open one is untouched.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });

  it("the launch overlay also offers an explicit Close, not just the corner X", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^Close$/ }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });

  it("resuming an ended session from the browse overlay closes it and launches with that row's own folder and conversation", async () => {
    const ended = { ...recentRowForTask("task-9"), claudeSessionId: "claude-conv-xyz" };
    stubFetch(Promise.resolve([ended]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await openFirstTabViaChooser();
    fireEvent.click(screen.getByTestId("view-my-other-sessions"));
    await waitFor(() => expect(screen.getByTestId("chooser-resume-sid-recent-task-9")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chooser-resume-sid-recent-task-9"));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    // Carries the ended row's task through, so the resumed tab is the same
    // piece of work — not a blank session in the same folder.
    const taskIds = screen.getAllByTestId("session-view").map((el) => el.dataset.taskId);
    expect(taskIds).toContain("task-9");
  });
});

// Nick's follow-up, 2026-08-19: "why do we have this brand new popup, rather
// than it just switching to show all this in the terminal panel?" The
// chooser already renders IN the panel — but the rule was `sessions.length
// === 0`, i.e. "no tabs at all", so an ended tab was enough to force the
// overlay. The overlay's actual purpose is protecting a LIVE terminal
// underneath (swapping the body would tear down its xterm instance, socket
// and scrollback); an ended tab has none of that to protect. The rule is now
// liveness, not tab count.
describe("TerminalDock — browsing renders IN the panel when nothing is running, overlay only when a live tab needs protecting (Nick's follow-up 2026-08-19)", () => {
  async function openFirstTabViaChooser() {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    return screen.getByTestId("session-view").dataset.key as string;
  }

  /** Drives the (stubbed) tab to a genuine "session-ended" status, the state
   * Nick was actually in when he followed the link. Synchronous — fireEvent
   * flushes the resulting setState — and it needs no assertion of its own:
   * every caller then asserts on the panel-vs-overlay branch, which only
   * takes the panel route if this actually landed. */
  function endTab(key: string) {
    fireEvent.click(screen.getByTestId(`report-ended-${key}`));
  }

  it("browsing from an ENDED tab renders the chooser in the panel — no dialog at all", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const key = await openFirstTabViaChooser();
    endTab(key);

    fireEvent.click(screen.getByTestId("view-my-other-sessions"));

    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Same list, same actions — it's the panel that changed, not the content.
    expect(screen.getByTestId("chooser-resume-sid-recent-task-9")).toBeInTheDocument();
  });

  it("keeps the ended tab MOUNTED underneath so 'Back to terminal' returns to its scrollback, not an empty terminal", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const key = await openFirstTabViaChooser();
    endTab(key);
    fireEvent.click(screen.getByTestId("view-my-other-sessions"));
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());

    // Hidden by CSS, never torn down — the ended panel promises "The
    // scrollback above is kept", and unmounting would break that promise the
    // moment someone glanced at their session list.
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("session-view")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Back to terminal/ }));

    await waitFor(() => expect(screen.queryByTestId("chooser")).not.toBeInTheDocument());
    expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("session-view").dataset.key).toBe(key);
  });

  it("still uses the OVERLAY while a tab is live — the panel must not be swapped out from under a running terminal", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // Tab left at its default (never reported ended) — the dock reads that as
    // live, exactly like a connected or still-connecting session.
    await openFirstTabViaChooser();

    fireEvent.click(screen.getByTestId("view-my-other-sessions"));

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Back to terminal/ })).not.toBeInTheDocument();
  });

  it("a LAUNCH still overlays even with every tab ended — but it can be escaped", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const key = await openFirstTabViaChooser();
    endTab(key);

    act(() => {
      requestBrowserLaunch();
    });

    // A launch still gets the overlay (it sits on top of a body that is about
    // to be replaced anyway) — but it is no longer a dead end.
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("resuming from the in-panel list works the same as from the overlay", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const key = await openFirstTabViaChooser();
    endTab(key);
    fireEvent.click(screen.getByTestId("view-my-other-sessions"));
    await waitFor(() => expect(screen.getByTestId("chooser-resume-sid-recent-task-9")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chooser-resume-sid-recent-task-9"));

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    const taskIds = screen.getAllByTestId("session-view").map((el) => el.dataset.taskId);
    expect(taskIds).toContain("task-9");
    // The list gave way to the terminal again once acted on.
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
  });

  it("Start New Session from an ended tab's own browse link takes over that tab instead of opening a second one (bug report 2026-08-23)", async () => {
    stubFetch(Promise.resolve([recentRowForTask("task-9")]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    const key = await openFirstTabViaChooser();
    endTab(key);
    fireEvent.click(screen.getByTestId("view-my-other-sessions"));
    await waitFor(() => expect(screen.getByTestId("chooser-start-new")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chooser-start-new"));

    await waitFor(() => expect(screen.queryByTestId("chooser")).not.toBeInTheDocument());
    // Reclaimed the SAME tab in place — not a sibling next to its corpse.
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
    expect(screen.getByTestId("session-view").dataset.key).toBe(key);
  });

  // Nick's field report, 2026-08-28 (task 466672d2). Two sessions side by
  // side, ended both, clicked "View my other sessions": the list rendered in
  // the panel — correct — but BOTH dead panes stayed visible under it, so the
  // dock grew to full height and covered the board. Root cause: the split
  // body's `inlineBrowse && "hidden"` and `splitActive && "flex
  // items-stretch"` are both `display` utilities, and `cn()` is
  // tailwind-merge, which keeps the LAST conflicting class — so split view
  // silently deleted the hide. Single-tab browse never hit it (no `flex`).
  describe("with a split view whose panes have all ended", () => {
    async function mintTwoSessions(): Promise<[string, string]> {
      const first = await openFirstTabViaChooser();
      act(() => {
        requestBrowserLaunch();
      });
      await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("chooser-start-new"));
      await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
      const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
      return [first, keys.find((k) => k !== first) as string];
    }

    it("hides the split body while browsing — the dead panes must not stack under the list and swallow the board", async () => {
      stubFetch(Promise.resolve([recentRowForTask("task-9")]));
      render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
      const [keyA, keyB] = await mintTwoSessions();

      fireEvent.click(screen.getByRole("button", { name: "Split view: show two sessions side by side" }));
      await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());
      // Split is genuinely rendering: the body carries its side-by-side layout.
      expect(screen.getByTestId("terminal-dock-split-body")).toHaveClass("flex");

      endTab(keyA);
      endTab(keyB);
      fireEvent.click(screen.getAllByTestId("view-my-other-sessions")[0]);

      // Nothing live to protect, so it's the in-panel list, not the overlay…
      await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      // …and the panes underneath are hidden, not laid out beside the list.
      // The exact regression: `flex` used to survive and evict `hidden`.
      const body = screen.getByTestId("terminal-dock-split-body");
      expect(body).toHaveClass("hidden");
      expect(body).not.toHaveClass("flex");
      // Still mounted, though — "Back to terminal" returns to their scrollback.
      expect(sessionViewUnmountSpy).not.toHaveBeenCalled();
      expect(screen.getAllByTestId("session-view")).toHaveLength(2);
    });

    it("'Back to terminal' restores the side-by-side layout it left", async () => {
      stubFetch(Promise.resolve([recentRowForTask("task-9")]));
      render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
      const [keyA, keyB] = await mintTwoSessions();

      fireEvent.click(screen.getByRole("button", { name: "Split view: show two sessions side by side" }));
      await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());
      endTab(keyA);
      endTab(keyB);
      fireEvent.click(screen.getAllByTestId("view-my-other-sessions")[0]);
      await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());

      fireEvent.click(screen.getByRole("button", { name: /Back to terminal/ }));

      await waitFor(() => expect(screen.queryByTestId("chooser")).not.toBeInTheDocument());
      const body = screen.getByTestId("terminal-dock-split-body");
      expect(body).toHaveClass("flex");
      expect(body).not.toHaveClass("hidden");
      expect(screen.getAllByTestId("session-view")).toHaveLength(2);
    });
  });
});

describe("TerminalDock — resize handle hidden while the active tab is popped out (card 534d2049, AC3 rework)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the drag handle for an expanded, docked session, then hides it the moment that session pops out", async () => {
    stubFetch(Promise.resolve([]));
    // jsdom has no real window.open — stand in a bare object `openPopoutWindow`
    // (popout-channel.ts) can set `.opener = null` on without throwing, so
    // `handlePopOut` proceeds past its popup-blocked guard exactly like a real
    // successful pop-out.
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const key = screen.getByTestId("session-view").dataset.key as string;

    fireEvent.click(screen.getByRole("button", { name: "Expand terminal panel" }));
    expect(screen.getByTestId("terminal-dock-resize-handle")).toBeInTheDocument();

    // `handlePopOut` bails out silently unless the tab already carries a
    // minted sessionId + browserToken — give it one before popping out.
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(screen.getByTestId(`pop-out-${key}`));

    // There is nothing to resize once the active face is the compact
    // placeholder (terminal-session-view.tsx) — a live handle over it would
    // invite a drag with no terminal body underneath.
    expect(screen.queryByTestId("terminal-dock-resize-handle")).not.toBeInTheDocument();
  });
});

// Card 3ddcbc2e (QA verify, closing the implementer's stated gap): the pure
// helpers (syncPopoutLabels / createPoppedWindowMessageHandler) are covered in
// popout-channel.test.ts, but nothing proved the DOCK actually runs the sync
// when a rename lands. These drive the real tab-rename editor through the real
// renameSession and assert what goes out on the pop-out channel.
describe("TerminalDock — a rename after pop-out reaches the popped window (card 3ddcbc2e)", () => {
  type Posted = { type: string; label?: string };
  const channels: { posted: Posted[] }[] = [];

  class FakeBroadcastChannel {
    posted: Posted[] = [];
    onmessage: ((ev: MessageEvent) => void) | null = null;
    constructor(public name: string) {
      channels.push(this);
    }
    postMessage(m: Posted) {
      this.posted.push(m);
    }
    close() {}
  }

  function stubFetchWithRename(renameOk: boolean) {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: { method?: string; body?: string }) => {
        if (url === "/api/terminal/session/list") return Promise.resolve({ ok: true, json: async () => ({ sessions: [] }) });
        if (init?.method === "PATCH") {
          if (!renameOk) return Promise.resolve({ ok: false, json: async () => ({}) });
          const { displayName } = JSON.parse(init.body ?? "{}") as { displayName: string };
          return Promise.resolve({ ok: true, json: async () => ({ displayName }) });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
  }

  async function popOutLoneTab(): Promise<{ key: string; posted: Posted[] }> {
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const key = screen.getByTestId("session-view").dataset.key as string;
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(screen.getByTestId(`pop-out-${key}`));
    expect(channels).toHaveLength(1);
    return { key, posted: channels[0].posted };
  }

  function renameActiveTab(name: string) {
    const activeTab = screen.getByRole("tab", { selected: true });
    fireEvent.click(within(activeTab).getByRole("button", { name: /^Rename session/ }));
    const input = within(activeTab).getByLabelText("Session name");
    fireEvent.change(input, { target: { value: name } });
    fireEvent.keyDown(input, { key: "Enter" });
  }

  beforeEach(() => {
    channels.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts exactly one 'rename' with the new name, and the hand-off payload carries it too", async () => {
    stubFetchWithRename(true);
    const { posted } = await popOutLoneTab();
    // Popping out alone must not post a rename (label unchanged since hand-off).
    expect(posted.filter((m) => m.type === "rename")).toHaveLength(0);

    renameActiveTab("Fixing the login bug");

    await waitFor(() => expect(posted).toContainEqual({ type: "rename", label: "Fixing the login bug" }));
    // No spam: the optimistic apply and the server confirmation resolve to the
    // same label, so only one message goes out.
    expect(posted.filter((m) => m.type === "rename")).toHaveLength(1);
    // A (re)sent hand-off payload — e.g. a late "ready" — carries the new name.
    expect((capturedPopout.getPayload?.() as { label: string }).label).toBe("Fixing the login bug");
  });

  it("a failed rename puts the popped window back on the old name too", async () => {
    stubFetchWithRename(false);
    const { posted } = await popOutLoneTab();
    const original = (capturedPopout.getPayload?.() as { label: string }).label;

    renameActiveTab("Will not stick");

    await waitFor(() => expect(posted.filter((m) => m.type === "rename")).toHaveLength(2));
    const renames = posted.filter((m) => m.type === "rename");
    expect(renames[0]).toEqual({ type: "rename", label: "Will not stick" });
    expect(renames[1]).toEqual({ type: "rename", label: original });
  });
});

// Split-view focus-sync defect fix (task df7a0134, QA rework — category-1,
// blocks-release). QA's finding: real DOM keyboard focus could diverge from
// the "Typing here"/"Watching" indicator — nothing in the previous
// implementation listened for focus arriving anywhere OTHER than a click,
// and native Tab order could walk straight into the "Watching" pane's real
// input, since nothing constrained its tabIndex either. These tests render
// BOTH panes (via the mock TerminalSessionView's `paneFocused`/`grabFocus`/
// `onPaneFocusChange` stand-ins above — real xterm/focus wiring is covered
// directly in use-terminal-session.test.ts) and assert the DOCK's own
// state — `focusedSide` + the new `keyboardLive` ground truth — follows
// SIMULATED real focus/blur events, not just clicks, including the exact
// Tab-into-the-watching-pane path from QA's repro.
describe("TerminalDock — split view keyboard-focus sync (defect fix, task df7a0134)", () => {
  /** Mints a 2nd local tab via the chooser's "Start new" (mirrors
   * `openFirstTabViaChooser` above, generalised to N tabs) — the only way to
   * reach 2+ eligible sessions without relying on the bug that describe
   * block covers. Returns every session's key, in mint order. */
  async function mintTwoSessions(): Promise<[string, string]> {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();
    const firstKey = screen.getByTestId("session-view").dataset.key as string;

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));

    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
    const secondKey = keys.find((k) => k !== firstKey) as string;
    return [firstKey, secondKey];
  }

  function enterSplitView() {
    fireEvent.click(screen.getByRole("button", { name: "Split view: show two sessions side by side" }));
  }

  function indicatorTextFor(key: string): string {
    return screen.getByTestId(`pane-indicator-${key}`).textContent ?? "";
  }

  function findFocused(keys: [string, string]): string {
    const [a, b] = keys;
    if (indicatorTextFor(a) === "Typing here") return a;
    if (indicatorTextFor(b) === "Typing here") return b;
    throw new Error("neither pane reports 'Typing here'");
  }

  it("entering split view marks exactly one pane 'Typing here' and removes the OTHER pane's input from native Tab order (tabIndex -1) — the fix for QA's exact repro", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintTwoSessions();

    enterSplitView();
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());

    const focused = findFocused([keyA, keyB]);
    const watching = focused === keyA ? keyB : keyA;
    expect(indicatorTextFor(watching)).toBe("Watching");

    // The invariant the defect broke: the pane the indicator calls "Typing
    // here" must be the ONLY one a native Tab press can reach. `tabIndex=-1`
    // excludes an element from sequential navigation entirely (it stays
    // reachable by click/chord, which use `.focus()` directly).
    expect((screen.getByTestId(`pane-input-${focused}`) as HTMLInputElement).tabIndex).toBe(0);
    expect((screen.getByTestId(`pane-input-${watching}`) as HTMLInputElement).tabIndex).toBe(-1);
  });

  it("real focus landing on the 'Watching' pane's input — exactly what native Tab does now that it CAN reach it, or anything else that moves DOM focus there — flips the indicator instead of leaving it lying", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintTwoSessions();

    enterSplitView();
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());
    const focused = findFocused([keyA, keyB]);
    const watching = focused === keyA ? keyB : keyA;

    // Simulates real DOM focus arriving on the watching pane's input with NO
    // click involved — before this fix, nothing was listening for this at
    // all, so `focusedSide` (and the indicator) would have kept claiming the
    // OTHER pane was "Typing here" while this one genuinely held the
    // keyboard. This is the class of bug QA reproduced with a real Tab press.
    fireEvent.focus(screen.getByTestId(`pane-input-${watching}`));

    await waitFor(() => expect(indicatorTextFor(watching)).toBe("Typing here"));
    expect(indicatorTextFor(focused)).toBe("Watching");
  });

  it("focus leaving BOTH panes (a blur with no followup focus — click elsewhere on the page, window blur) clears 'Typing here' from both, never leaving a stale claim", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintTwoSessions();

    enterSplitView();
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());
    const focused = findFocused([keyA, keyB]);

    // No pane refocuses afterwards — mirrors clicking outside the dock
    // entirely, or the browser window itself losing focus.
    fireEvent.blur(screen.getByTestId(`pane-input-${focused}`));

    await waitFor(() => {
      expect(indicatorTextFor(keyA)).toBe("Watching");
      expect(indicatorTextFor(keyB)).toBe("Watching");
    });
  });

  it("a focus move BETWEEN the two panes (blur old, focus new — the same tick, exactly like the browser does it) never dips through a false 'neither focused' state", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintTwoSessions();

    enterSplitView();
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());
    const focused = findFocused([keyA, keyB]);
    const other = focused === keyA ? keyB : keyA;

    // Native focus changes fire blur(old) then focus(new) synchronously in
    // the same tick — mirrored here in one `act`, the same way the real
    // browser (and jsdom's own focus() implementation) would deliver them.
    act(() => {
      fireEvent.blur(screen.getByTestId(`pane-input-${focused}`));
      fireEvent.focus(screen.getByTestId(`pane-input-${other}`));
    });

    expect(indicatorTextFor(other)).toBe("Typing here");
    expect(indicatorTextFor(focused)).toBe("Watching");
  });
});

// Requirements v3 (task eda6598b, docs/design-terminal-split-view.html §10):
// side by side supports EXACTLY 2 or 3 panes, all-or-nothing — every open
// dock session gets a pane, or the dock is entirely plain tabs.
describe("TerminalDock — a 3rd terminal gets its own pane (task eda6598b, D8/D3)", () => {
  /** Mints N local tabs via the chooser's "Start new", one at a time. */
  async function mintSessions(count: number): Promise<string[]> {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();

    for (let i = 1; i < count; i++) {
      act(() => {
        requestBrowserLaunch();
      });
      await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("chooser-start-new"));
      await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(i + 1));
    }
    return screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
  }

  function enterSplitView() {
    fireEvent.click(screen.getByRole("button", { name: /^Split view/ }));
  }

  it("2 sessions in split, then opening a 3rd gives it its own pane automatically and takes focus (D8)", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintSessions(2);
    enterSplitView();
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument());

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(3));

    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
    const keyC = keys.find((k) => k !== keyA && k !== keyB) as string;

    // All THREE sessions get a pane at once — never 2 panes + a 3rd tab
    // sitting out (the banned state D2 exists to prevent).
    await waitFor(() => {
      expect(screen.getByTestId(`pane-indicator-${keyA}`)).toBeInTheDocument();
      expect(screen.getByTestId(`pane-indicator-${keyB}`)).toBeInTheDocument();
      expect(screen.getByTestId(`pane-indicator-${keyC}`)).toBeInTheDocument();
    });
    // The new 3rd pane takes focus (D8).
    expect(screen.getByTestId(`pane-indicator-${keyC}`).textContent).toBe("Typing here");
  });

  it("a 4th session forces the WHOLE dock to plain tabs — no partial pane state survives (D3)", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await mintSessions(3);
    enterSplitView();
    await waitFor(() => expect(screen.getAllByTestId(/^pane-indicator-/)).toHaveLength(3));

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(4));

    // No pane survives — the dock is entirely plain tabs.
    await waitFor(() => expect(screen.queryAllByTestId(/^pane-indicator-/)).toHaveLength(0));
    expect(screen.getAllByText(/fits up to 3 terminals/).length).toBeGreaterThan(0);
    // The split toggle stays pressed — the preference is kept, not cleared.
    expect(screen.getByRole("button", { name: /^Split view/ })).toHaveAttribute("aria-pressed", "true");
  });
});

// Task 9f30ae15 (Nick's field report, 2026-08-22): with several tabs open,
// confirming "End session?" on the tab he meant to close ended a DIFFERENT
// one. The re-investigation proved the tab→session key mapping is correct —
// `actionsMapRef.current.get(key)?.end()` (requestClose, terminal-dock.tsx)
// always resolves the CLICKED tab's own session — and pinned the cause on
// the confirm/rename UI's old `flex-1`/`max-w-[300px]` growth: arming
// instantly reflowed the whole 110-190px tab strip, and since a click
// resolves at MOUSEUP, that reflow could land the confirm click on a
// NEIGHBOUR tab's button. The fix removes the growth entirely — arming and
// renaming now cause zero layout shift, full stop — plus two secondary
// hardenings (disarm on switching tabs, ~5s auto-expiry). These tests port
// the investigation's close-mapping proof permanently and cover the new
// zero-reflow invariant and the hardening behaviours.
describe("TerminalDock — wrong-tab-closes-on-confirm fix (task 9f30ae15)", () => {
  /** Mints 3 live tabs via the same chooser-overlay "Start new" flow
   * `mintTwoSessions` (above) uses, one step further — a live-elsewhere row
   * means the FIRST mint goes through the chooser, and every subsequent
   * `requestBrowserLaunch()` re-opens it as an overlay over the already-open
   * tab(s) rather than auto-minting silently, matching real multi-tab usage. */
  async function mintThreeSessions(): Promise<[string, string, string]> {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();
    const firstKey = screen.getByTestId("session-view").dataset.key as string;

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(3));

    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
    const [secondKey, thirdKey] = keys.filter((k) => k !== firstKey);
    return [firstKey, secondKey, thirdKey];
  }

  function tabContainer(key: string): HTMLElement {
    const el = document.getElementById(`terminal-tab-${key}`);
    if (!el) throw new Error(`tab element not found for key ${key}`);
    return el;
  }

  /** First × click — arms the confirm (never ends on its own). */
  function armClose(key: string) {
    fireEvent.click(within(tabContainer(key)).getByRole("button", { name: /^(End session and close tab|Close tab):/ }));
  }

  /** Second click, on an ALREADY-armed tab's ✓ — the actual end. */
  function confirmClose(key: string) {
    fireEvent.click(within(tabContainer(key)).getByRole("button", { name: /^Confirm end session:/ }));
  }

  function cancelArmedClose(key: string) {
    fireEvent.click(within(tabContainer(key)).getByRole("button", { name: "Cancel" }));
  }

  it("closing the MIDDLE of 3 live tabs ends exactly that tab's session — arm+confirm never lands on a neighbour", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB, keyC] = await mintThreeSessions();

    // Captured before the close removes keyB's entry (and with it, its
    // registry row) — the SAME spy instances requestClose's `end()` call
    // must resolve to.
    const endA = registeredActionsByKey.get(keyA)!.end;
    const endB = registeredActionsByKey.get(keyB)!.end;
    const endC = registeredActionsByKey.get(keyC)!.end;

    armClose(keyB);
    confirmClose(keyB);

    expect(endB).toHaveBeenCalledTimes(1);
    expect(endA).not.toHaveBeenCalled();
    expect(endC).not.toHaveBeenCalled();

    await waitFor(() => {
      const remaining = screen.getAllByTestId("session-view").map((el) => el.dataset.key);
      expect(remaining).toEqual(expect.arrayContaining([keyA, keyC]));
      expect(remaining).not.toContain(keyB);
    });
  });

  it("arming 'End session?' causes NO layout shift — the armed tab keeps its exact class list, siblings are untouched", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB, keyC] = await mintThreeSessions();

    const before = { a: tabContainer(keyA).className, b: tabContainer(keyB).className, c: tabContainer(keyC).className };

    armClose(keyB);
    expect(within(tabContainer(keyB)).getByText("End session?")).toBeInTheDocument();

    // The invariant: zero layout shift for EVERY tab, including the armed
    // one — jsdom can't measure pixels, so this asserts at the class list
    // itself, which is what used to carry the growth (`flex-1`,
    // `max-w-[300px]`) that reflowed the strip.
    expect(tabContainer(keyA).className).toBe(before.a);
    expect(tabContainer(keyB).className).toBe(before.b);
    expect(tabContainer(keyC).className).toBe(before.c);
    expect(tabContainer(keyB).className).not.toMatch(/flex-1|max-w-\[300px\]/);
  });

  it("opening the rename editor causes NO layout shift either — same invariant as arming close", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB, keyC] = await mintThreeSessions();

    // The pencil only renders on the ACTIVE tab (design §2) — whichever tab
    // that is here, rename it and check every tab's class list.
    const activeTab = screen.getByRole("tab", { selected: true });
    const activeKey = activeTab.id.replace("terminal-tab-", "");
    const before = { a: tabContainer(keyA).className, b: tabContainer(keyB).className, c: tabContainer(keyC).className };

    fireEvent.click(within(activeTab).getByRole("button", { name: /^Rename session/ }));
    expect(within(activeTab).getByLabelText("Session name")).toBeInTheDocument();

    expect(tabContainer(keyA).className).toBe(before.a);
    expect(tabContainer(keyB).className).toBe(before.b);
    expect(tabContainer(keyC).className).toBe(before.c);
    expect(tabContainer(activeKey).className).not.toMatch(/flex-1|max-w-\[300px\]/);
  });

  it("every tab reserves the rename pencil's slot, so switching the active tab never changes any tab's content width (card 824)", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const keys = await mintThreeSessions();

    // jsdom can't measure pixels, so assert the slot at the DOM level: each
    // tab has exactly one 18px flex-none slot between the name and the
    // close button — the real pencil on the active tab, an invisible
    // placeholder on the others.
    const slotsFor = (key: string) =>
      Array.from(tabContainer(key).querySelectorAll("button, [data-rename-slot]")).filter(
        (el) =>
          el.matches("[data-rename-slot]") || /^Rename session/.test(el.getAttribute("aria-label") ?? ""),
      );
    for (const key of keys) {
      const slots = slotsFor(key);
      expect(slots).toHaveLength(1);
      expect(slots[0].className).toMatch(/h-\[18px\]/);
      expect(slots[0].className).toMatch(/w-\[18px\]/);
      expect(slots[0].className).toMatch(/flex-none/);
    }
    // Inactive tabs get a non-interactive placeholder, not a second button.
    const inactive = keys.filter((k) => tabContainer(k).getAttribute("aria-selected") !== "true");
    expect(inactive.length).toBe(2);
    for (const key of inactive) {
      expect(within(tabContainer(key)).queryByRole("button", { name: /^Rename session/ })).toBeNull();
      expect(slotsFor(key)[0].getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("✕ cancels an armed confirm — the tab and its session both survive, untouched", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [, keyB] = await mintThreeSessions();
    const endB = registeredActionsByKey.get(keyB)!.end;

    armClose(keyB);
    cancelArmedClose(keyB);

    expect(endB).not.toHaveBeenCalled();
    expect(within(tabContainer(keyB)).queryByText("End session?")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("session-view")).toHaveLength(3);
  });

  it("Escape on an armed tab cancels the confirm without ending the session", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [, keyB] = await mintThreeSessions();
    const endB = registeredActionsByKey.get(keyB)!.end;

    armClose(keyB);
    fireEvent.keyDown(tabContainer(keyB), { key: "Escape", code: "Escape" });

    expect(endB).not.toHaveBeenCalled();
    expect(within(tabContainer(keyB)).queryByText("End session?")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("session-view")).toHaveLength(3);
  });

  it("activating a DIFFERENT tab disarms a stale confirm — the next click on the armed tab's × re-arms it, it does not end it", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintThreeSessions();
    const endB = registeredActionsByKey.get(keyB)!.end;

    armClose(keyB);
    expect(within(tabContainer(keyB)).getByText("End session?")).toBeInTheDocument();

    // Switching to a different tab — the exact secondary hazard the
    // investigation flagged: a forgotten arm sitting behind the ×, ready to
    // be mistaken for a fresh first click later.
    fireEvent.click(tabContainer(keyA));
    expect(within(tabContainer(keyB)).queryByText("End session?")).not.toBeInTheDocument();

    // The next click on B's × is a FIRST click again (re-arm), not the
    // confirming second click.
    armClose(keyB);
    expect(within(tabContainer(keyB)).getByText("End session?")).toBeInTheDocument();
    expect(endB).not.toHaveBeenCalled();
  });

  it("an armed confirm auto-expires after ~5s if left untouched, disarming without ending the session", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [, keyB] = await mintThreeSessions();
    const endB = registeredActionsByKey.get(keyB)!.end;

    // Fake timers scoped to just the arm+expire step (every mint above
    // already resolved its own real-timer waitFors) — this file has a
    // flaky-timeout history, so real async work and fake-timer advances are
    // kept apart rather than interleaved.
    vi.useFakeTimers();
    try {
      armClose(keyB);
      expect(within(tabContainer(keyB)).getByText("End session?")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(5000);
      });

      expect(within(tabContainer(keyB)).queryByText("End session?")).not.toBeInTheDocument();
      expect(endB).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not expire an armed confirm before ~5s has elapsed", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [, keyB] = await mintThreeSessions();

    vi.useFakeTimers();
    try {
      armClose(keyB);
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(within(tabContainer(keyB)).getByText("End session?")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

// Bug fix (last-tab-close auto-relaunch, Nick's field report): closing the
// dock's LAST remaining tab replaces `sessions` with a fresh pristine entry
// (B8, "back to the P1 idle state") reusing the exact same shape/launchSeq:0
// as a genuine page-load pristine entry — which normally auto-connects a
// paired browser the instant the dock is expanded. Since the user just
// explicitly ended their only session (the dock is still expanded — that's
// how they saw the × to click), that replacement entry must NOT also satisfy
// `autoConnectWhenExpanded`, or ending a session silently reconnects into a
// brand-new one within the same render pass.
describe("TerminalDock — ending the last tab does not auto-relaunch a fresh session", () => {
  function tabContainer(key: string): HTMLElement {
    const el = document.getElementById(`terminal-tab-${key}`);
    if (!el) throw new Error(`tab element not found for key ${key}`);
    return el;
  }

  it("closing the dock's only live tab returns to the idle pristine slot WITHOUT auto-connecting", async () => {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // The dock auto-seeds its usual page-load pristine tab (empty-launch
    // decision) — unchanged P1 behaviour: it DOES want auto-connect.
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const firstKey = screen.getByTestId("session-view").dataset.key as string;
    expect(screen.getByTestId("session-view").dataset.autoConnectWhenExpanded).toBe("true");

    // Bring it to a LIVE status so requestClose treats × as "end this
    // session" (armed confirm) rather than a bare, already-over close.
    fireEvent.click(screen.getByTestId(`report-connected-${firstKey}`));

    // Expand the dock (clicking the tab does this in the real component) —
    // the bug only manifests while the dock is visibly open.
    fireEvent.click(tabContainer(firstKey));

    // First × click arms the confirm; second confirms and actually ends it.
    fireEvent.click(
      within(tabContainer(firstKey)).getByRole("button", { name: /^(End session and close tab|Close tab):/ }),
    );
    fireEvent.click(within(tabContainer(firstKey)).getByRole("button", { name: /^Confirm end session:/ }));

    // Back to exactly one tab (the pristine slot reused, B8) — but this one
    // must report `autoConnectWhenExpanded: false`, unlike the very first
    // pristine entry above.
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    const secondEntry = screen.getByTestId("session-view");
    expect(secondEntry.dataset.key).not.toBe(firstKey); // a genuinely fresh entry, not the same tab
    expect(secondEntry.dataset.autoConnectWhenExpanded).toBe("false");

    // Field report (Nick, 2026-08-24): the dock stayed expanded after ending
    // the last tab, and — since resolveDockView's idle branch never checks
    // `paired` (it never had to before this fix; a paired browser used to
    // always auto-connect instantly out of idle) — rendered the first-time
    // "one-time setup" install wizard to an already-paired user. Ending the
    // last tab must collapse the dock, not leave it sitting on that view.
    expect(screen.getByRole("button", { name: /Expand terminal panel/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

// Field report (Nick, 2026-08-25): with two tabs open, closing the SECOND
// (non-last) one collapsed the whole panel — even though the first tab's
// session was still alive. Reopening the panel showed the first session
// intact, so nothing was actually torn down server-side; this is purely the
// dock's local `expanded` state being wrongly cleared on a close that isn't
// the last tab.
describe("TerminalDock — closing a non-last tab must not collapse the panel (field report 2026-08-25)", () => {
  async function mintTwoSessions(): Promise<[string, string]> {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();
    const firstKey = screen.getByTestId("session-view").dataset.key as string;

    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));

    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
    const secondKey = keys.find((k) => k !== firstKey) as string;
    return [firstKey, secondKey];
  }

  function tabContainer(key: string): HTMLElement {
    const el = document.getElementById(`terminal-tab-${key}`);
    if (!el) throw new Error(`tab element not found for key ${key}`);
    return el;
  }

  it("closing the newer of two tabs leaves the panel expanded on the remaining (original) tab", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [firstKey, secondKey] = await mintTwoSessions();

    expect(screen.getByRole("button", { name: /Collapse terminal panel/ })).toHaveAttribute("aria-expanded", "true");

    // Bring the second tab live so × arms the confirm, matching a real
    // connected session (mirrors the "ending the last tab" test above).
    fireEvent.click(screen.getByTestId(`report-connected-${secondKey}`));
    fireEvent.click(
      within(tabContainer(secondKey)).getByRole("button", { name: /^(End session and close tab|Close tab):/ }),
    );
    fireEvent.click(within(tabContainer(secondKey)).getByRole("button", { name: /^Confirm end session:/ }));

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    expect(screen.getByTestId("session-view").dataset.key).toBe(firstKey);

    expect(screen.getByRole("button", { name: /(Expand|Collapse) terminal panel/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("closing an already-ENDED second tab (single click, no confirm) leaves the panel expanded on the remaining tab", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [firstKey, secondKey] = await mintTwoSessions();

    fireEvent.click(screen.getByTestId(`report-ended-${secondKey}`));
    fireEvent.click(
      within(tabContainer(secondKey)).getByRole("button", { name: /^(End session and close tab|Close tab):/ }),
    );

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    expect(screen.getByTestId("session-view").dataset.key).toBe(firstKey);

    expect(screen.getByRole("button", { name: /(Expand|Collapse) terminal panel/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("real page-load order: auto-seeded first tab (connected) + a '+'-opened second tab — closing the second leaves the first's panel open", async () => {
    // Empty registry — the FIRST tab comes from the page-load auto-seed
    // (empty-launch), exactly like Nick's real session, not the chooser.
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const firstKey = screen.getByTestId("session-view").dataset.key as string;
    fireEvent.click(screen.getByTestId(`report-connected-${firstKey}`));
    fireEvent.click(tabContainer(firstKey)); // expand, as clicking the tab does for real

    fireEvent.click(screen.getByRole("button", { name: "New terminal session" }));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    const secondKey = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string).find((k) => k !== firstKey) as string;

    expect(screen.getByRole("button", { name: /Collapse terminal panel/ })).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(screen.getByTestId(`report-connected-${secondKey}`));
    fireEvent.click(
      within(tabContainer(secondKey)).getByRole("button", { name: /^(End session and close tab|Close tab):/ }),
    );
    fireEvent.click(within(tabContainer(secondKey)).getByRole("button", { name: /^Confirm end session:/ }));

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    expect(screen.getByTestId("session-view").dataset.key).toBe(firstKey);
    expect(screen.getByRole("button", { name: /(Expand|Collapse) terminal panel/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  // The actual root cause, found by reproducing in Nick's own browser: the
  // panel never collapsed — `expanded` stayed true — its BODY went blank.
  // Split view was on, the freshly opened 2nd tab held pane focus ("Typing
  // here"), and closing it left the split's `paneKeys` still naming the
  // closed key for one commit — long enough for the "keep activeKey on the
  // focused pane" effect to re-point `activeKey` at the dead session,
  // overriding `removeEntry`'s neighbor pick. With one tab left nothing in
  // the body matched `activeKey`, the remaining tab rendered
  // aria-selected="false", and the status chip fell back to idle
  // ("One-time setup"). Programmatic/keyboard closes never focused the pane,
  // which is why the three tests above passed all along.
  it("closing the FOCUSED pane of a 2-up split leaves the remaining tab selected — the body must not go blank (root cause of the 'panel collapsed' report)", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [firstKey, secondKey] = await mintTwoSessions();

    fireEvent.click(screen.getByRole("button", { name: "Split view: show two sessions side by side" }));
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${secondKey}`)).toBeInTheDocument());
    // Put keyboard focus in the SECOND pane — exactly where a real user is
    // after opening it (the new tab takes focus) and where a mouse click
    // on its × leaves it.
    fireEvent.focus(screen.getByTestId(`pane-input-${secondKey}`));
    await waitFor(() => expect(screen.getByTestId(`pane-indicator-${secondKey}`).textContent).toBe("Typing here"));

    fireEvent.click(screen.getByTestId(`report-connected-${secondKey}`));
    fireEvent.click(
      within(tabContainer(secondKey)).getByRole("button", { name: /^(End session and close tab|Close tab):/ }),
    );
    fireEvent.click(within(tabContainer(secondKey)).getByRole("button", { name: /^Confirm end session:/ }));

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    expect(screen.getByTestId("session-view").dataset.key).toBe(firstKey);
    // `aria-selected` is driven straight off `activeKey` — the exact value
    // that was left dangling on the closed session's key.
    await waitFor(() => expect(tabContainer(firstKey)).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByRole("button", { name: /Collapse terminal panel/ })).toHaveAttribute("aria-expanded", "true");
  });
});

// Sleep/resume routing fix (card dccd6c95): the dock never re-checked
// anything once a tab's session died behind a hidden tab or a slept Mac —
// `refreshRegistry` only ran once, on mount. This proves the wiring, not the
// pure derivation itself (that's wake-recheck.test.ts): a visibilitychange
// event re-fetches the registry, and once it reports this tab's own sid
// `ended`, the resume material reaches THAT tab's view via the `wakeResume`
// prop (surfaced here as `data-wake-resume-cwd` — see the mock above).
describe("TerminalDock — wake recheck on tab visibility regain (card dccd6c95)", () => {
  it("re-fetches the registry on visibilitychange and feeds an ended tab's own resume material to its view", async () => {
    let registryCallCount = 0;
    let endedSid = "";
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list") {
          registryCallCount += 1;
          // First call (mount): nothing live or recent — seeds a pristine
          // tab (F1's "empty-launch"). Every later call (the wake recheck)
          // reports that same tab's own sid as ended, with resume material.
          if (registryCallCount === 1 || !endedSid) {
            return Promise.resolve({ ok: true, json: async () => ({ sessions: [] }) });
          }
          return Promise.resolve({
            ok: true,
            json: async () => ({
              sessions: [
                {
                  sid: endedSid,
                  ideaId: "idea-1",
                  ideaTitle: "My Idea",
                  taskId: null,
                  taskTitle: null,
                  machineLabel: null,
                  cwd: "/Users/nick/projects/here",
                  claudeSessionId: "claude-conv-abc",
                  displayName: null,
                  createdAt: new Date().toISOString(),
                  status: "ended",
                  endedAt: new Date().toISOString(),
                },
              ],
            }),
          });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    // Empty registry on mount seeds one pristine tab directly (no chooser
    // click needed — see entryDecision's "empty-launch" branch).
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const key = screen.getByTestId("session-view").dataset.key!;
    endedSid = `sid-for-${key}`;

    // This tab learns its own sid (mirrors the real hook's `pair.sessionId`,
    // set once by connect()/attach and never cleared on error).
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));

    const callsBeforeWake = registryCallCount;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => expect(registryCallCount).toBeGreaterThan(callsBeforeWake));
    await waitFor(() =>
      expect(screen.getByTestId("session-view").dataset.wakeResumeCwd).toBe("/Users/nick/projects/here"),
    );
  });

  it("re-fetches on 'online' too, and never offers resume material for a tab whose sid is still active", async () => {
    let registryCallCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list") {
          registryCallCount += 1;
          return Promise.resolve({ ok: true, json: async () => ({ sessions: [] }) });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());

    const callsBeforeWake = registryCallCount;
    fireEvent(window, new Event("online"));

    await waitFor(() => expect(registryCallCount).toBeGreaterThan(callsBeforeWake));
    // The registry never reported anything ended — no material to offer.
    expect(screen.getByTestId("session-view").dataset.wakeResumeCwd).toBe("");
  });
});

// Multi-terminal reload restore (Nick's field report 2026-08-22): two dock
// tabs open → hard refresh → only one came back, and the orphaned live
// session was then mislabelled "open in another tab". The tab now remembers
// EVERY sid it holds (session-snapshot.ts's readTabSids) and instant-continue
// reattaches each one.
// Pop-out fix (2 Sep 2026, field report): with two live tabs, popping one out
// (1) left the popped tab active so the panel shrank to its content-sized
// placeholder ("the dock collapsed"), and (2) the hand-off payload carried no
// E2EE session key, so the popped window painted ciphertext and its first
// keystroke went out as plaintext — the bridge rejected it and shut claude
// down ("bring-back hangs").
describe("TerminalDock — pop-out with a second live tab (2 Sep 2026 fix)", () => {
  async function mintTwo(): Promise<[string, string]> {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();
    const firstKey = screen.getByTestId("session-view").dataset.key as string;
    act(() => {
      requestBrowserLaunch();
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    const keys = screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
    return [firstKey, keys.find((k) => k !== firstKey) as string];
  }

  function tabEl(key: string): HTMLElement {
    const el = document.getElementById(`terminal-tab-${key}`);
    if (!el) throw new Error(`no tab element for ${key}`);
    return el;
  }

  it("moves the active tab to the other live tab, and hands the popped window the session key", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    capturedPopout.getPayload = null;

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintTwo();
    // Make A the active tab, and both tabs minted-and-connected.
    fireEvent.click(tabEl(keyA));
    await waitFor(() => expect(tabEl(keyA)).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(screen.getByTestId(`report-connected-${keyA}`));
    fireEvent.click(screen.getByTestId(`report-connected-${keyB}`));

    fireEvent.click(screen.getByTestId(`pop-out-${keyA}`));

    // (1) focus leaves the popped tab for the tab that is still docked.
    await waitFor(() => expect(tabEl(keyB)).toHaveAttribute("aria-selected", "true"));
    expect(tabEl(keyA)).toHaveAttribute("aria-selected", "false");

    // (2) the payload the popped window is answered with carries the key.
    expect(capturedPopout.getPayload).not.toBeNull();
    const payload = capturedPopout.getPayload!() as { sid: string; browserToken: string; sessionKey?: string };
    expect(payload.sid).toBe(`sid-for-${keyA}`);
    expect(payload.browserToken).toBe(`token-for-${keyA}`);
    expect(payload.sessionKey).toBe(`key-for-${keyA}`);
  });

  it("the popped window's own Bring back button returns the session, opens the panel and selects its tab", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const [keyA, keyB] = await mintTwo();
    fireEvent.click(screen.getByTestId(`report-connected-${keyA}`));
    fireEvent.click(screen.getByTestId(`report-connected-${keyB}`));
    fireEvent.click(screen.getByTestId(`pop-out-${keyA}`));
    await waitFor(() => expect(tabEl(keyB)).toHaveAttribute("aria-selected", "true"));
    fireEvent.click(screen.getByRole("button", { name: "Collapse terminal panel" }));
    expect(screen.getByRole("button", { name: "Expand terminal panel" })).toBeInTheDocument();

    act(() => capturedPopout.onReturnToDock?.());

    await waitFor(() => expect(tabEl(keyA)).toHaveAttribute("aria-selected", "true"));
    expect(screen.queryByRole("button", { name: "Expand terminal panel" })).toBeNull();
    const view = screen.getAllByTestId("session-view").find((el) => el.dataset.key === keyA);
    expect(view?.dataset.poppedOut).toBe("false");
    expect(registeredActionsByKey.get(keyA)!.reconnectNow).toHaveBeenCalledTimes(1);
  });

  it("popping out the ONLY tab keeps it active (placeholder behaviour unchanged)", async () => {
    stubFetch(Promise.resolve([]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    const key = screen.getByTestId("session-view").dataset.key as string;
    fireEvent.click(screen.getByRole("button", { name: "Expand terminal panel" }));
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(screen.getByTestId(`pop-out-${key}`));
    expect(tabEl(key)).toHaveAttribute("aria-selected", "true");
  });
});

describe("TerminalDock — multi-terminal reload restore", () => {
  it("reattaches EVERY remembered live sid on load, with no 'other tabs' strip and no chooser", async () => {
    rememberTabSid("own-sid-1");
    rememberTabSid("own-sid-2");
    saveSessionSnapshot("own-sid-1", { data: "one\r\n", truncated: false });
    saveSessionSnapshot("own-sid-2", { data: "two\r\n", truncated: false });
    const reattached: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/terminal/session/list") {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              sessions: [
                { ...liveHereRow(), sid: "own-sid-1" },
                { ...liveHereRow(), sid: "own-sid-2" },
              ],
            }),
          });
        }
        if (url === "/api/terminal/session/reattach") {
          const sid = (JSON.parse(String(init?.body)) as { sid: string }).sid;
          reattached.push(sid);
          return Promise.resolve({
            ok: true,
            json: async () => ({ sessionId: sid, browserToken: `token-${sid}` }),
          });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    expect(reattached.sort()).toEqual(["own-sid-1", "own-sid-2"]);
    expect(screen.queryByText(/running here, not in this window/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
  });

  it("brings back a session that had been quiet for ten minutes beside a busy one", async () => {
    rememberTabSid("own-sid-1");
    rememberTabSid("own-sid-2");
    saveSessionSnapshot("own-sid-1", { data: "one\r\n", truncated: false });
    saveSessionSnapshot("own-sid-2", { data: "two\r\n", truncated: false }, Date.now() - 10 * 60_000);
    markTabSidHeld("own-sid-2");
    const reattached: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/terminal/session/list") {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              sessions: [
                { ...liveHereRow(), sid: "own-sid-1" },
                { ...liveHereRow(), sid: "own-sid-2" },
              ],
            }),
          });
        }
        if (url === "/api/terminal/session/reattach") {
          const sid = (JSON.parse(String(init?.body)) as { sid: string }).sid;
          reattached.push(sid);
          return Promise.resolve({
            ok: true,
            json: async () => ({ sessionId: sid, browserToken: `token-${sid}` }),
          });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    expect(reattached.sort()).toEqual(["own-sid-1", "own-sid-2"]);
    expect(screen.queryByText(/running here, not in this window/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
  });

  it("skips a remembered sid whose session has since ended, still restoring the rest", async () => {
    rememberTabSid("own-sid-1");
    rememberTabSid("own-sid-2");
    saveSessionSnapshot("own-sid-1", { data: "one\r\n", truncated: false });
    saveSessionSnapshot("own-sid-2", { data: "two\r\n", truncated: false });
    const reattached: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/terminal/session/list") {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              sessions: [
                { ...liveHereRow(), sid: "own-sid-1" },
                {
                  ...liveHereRow(),
                  sid: "own-sid-2",
                  status: "ended",
                  endedAt: new Date().toISOString(),
                },
              ],
            }),
          });
        }
        if (url === "/api/terminal/session/reattach") {
          const sid = (JSON.parse(String(init?.body)) as { sid: string }).sid;
          reattached.push(sid);
          return Promise.resolve({
            ok: true,
            json: async () => ({ sessionId: sid, browserToken: `token-${sid}` }),
          });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    expect(reattached).toEqual(["own-sid-1"]);
  });
});

// Bug a9c37241 (Nick's field report, 2 Sep 2026): with 3 terminals open in
// split view, popping one out leaves no way back in — the violet "⧉ 1" chip
// in the tab strip appeared to do nothing. Root cause: the chip's onClick
// only called `setExpanded(true)` + `setActiveKey(poppedOutEntries[0].key)`,
// but a popped-out session can never be a pane (`eligiblePaneKeys` in
// src/lib/terminal/split-view.ts excludes it), and while split is active
// `isEntryVisible = inPane` (terminal-dock.tsx) — so the popped session's
// `isActive` never goes true and its "Bring back to dock" placeholder (only
// rendered while `isActive`, terminal-session-view.tsx) was unreachable.
//
// Agreed fix (Nick's decision, option 1): the chip is now a popover listing
// every popped-out session, each with its own "Bring back to dock" button
// that calls the dock's existing `bringBackToDock`. It doesn't touch pane
// membership at all, so it works in both split and tabbed layouts.
describe("TerminalDock — popped-out chip popover (bug a9c37241)", () => {
  async function mintSessions(count: number): Promise<string[]> {
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();

    for (let i = 1; i < count; i++) {
      act(() => {
        requestBrowserLaunch();
      });
      await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("chooser-start-new"));
      await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(i + 1));
    }
    return screen.getAllByTestId("session-view").map((el) => el.dataset.key as string);
  }

  function enterSplitView() {
    fireEvent.click(screen.getByRole("button", { name: /^Split view/ }));
  }

  function popOut(key: string) {
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(screen.getByTestId(`pop-out-${key}`));
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("in split view, offers a bring-back row for the popped-out session and restores its pane", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const keys = await mintSessions(3);
    enterSplitView();
    await waitFor(() => expect(screen.getAllByTestId(/^pane-indicator-/)).toHaveLength(3));

    const [keyToPop] = keys;
    popOut(keyToPop);

    // Popping one out drops the pane count to 2 (it can no longer claim a
    // pane) and shows the violet chip.
    await waitFor(() => expect(screen.getAllByTestId(/^pane-indicator-/)).toHaveLength(2));
    const chip = screen.getByTitle(/^Popped out:/);

    fireEvent.click(chip);
    await waitFor(() => expect(screen.getByTestId("popped-out-menu")).toBeInTheDocument());
    expect(screen.getByTestId(`bring-back-${keyToPop}`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`bring-back-${keyToPop}`));

    // The popover closes, the session is no longer popped out, and split
    // view has a pane for it again (the dock's own `bringBackToDock` — no
    // reply arrives on the popout channel in this test, so it proceeds on
    // the hand-off timeout with the dock's own buffer, same as a real
    // window that never replies).
    await waitFor(() => expect(screen.queryByTestId("popped-out-menu")).not.toBeInTheDocument());
    await waitFor(() => {
      const view = screen.getAllByTestId("session-view").find((el) => el.dataset.key === keyToPop);
      expect(view?.dataset.poppedOut).toBe("false");
    });
    await waitFor(() => expect(screen.getAllByTestId(/^pane-indicator-/)).toHaveLength(3));
  }, 10000);

  it("lists one row per popped-out session, and each button brings back only its own session", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const keys = await mintSessions(3);
    enterSplitView();
    await waitFor(() => expect(screen.getAllByTestId(/^pane-indicator-/)).toHaveLength(3));

    const [keyA, keyB] = keys;
    popOut(keyA);
    await waitFor(() => expect(screen.getAllByTestId(/^pane-indicator-/)).toHaveLength(2));
    popOut(keyB);
    // Only one eligible (non-popped-out) session is left — split view can't
    // render 1 pane (`panesForDockCount` only ever yields 0/2/3), so it
    // falls back to tabbed mode on its own; that's the SAME shipped
    // behaviour this fix leaves untouched. What matters here is that both
    // popped-out sessions still get their own row in the popover.
    await waitFor(() => expect(screen.getByTitle(/^Popped out:/)).toBeInTheDocument());

    fireEvent.click(screen.getByTitle(/^Popped out:/));
    await waitFor(() => expect(screen.getByTestId("popped-out-menu")).toBeInTheDocument());
    expect(screen.getByTestId(`bring-back-${keyA}`)).toBeInTheDocument();
    expect(screen.getByTestId(`bring-back-${keyB}`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`bring-back-${keyA}`));

    await waitFor(() => {
      const view = screen.getAllByTestId("session-view").find((el) => el.dataset.key === keyA);
      expect(view?.dataset.poppedOut).toBe("false");
    });
    // keyB is still popped out — only keyA came back.
    const viewB = screen.getAllByTestId("session-view").find((el) => el.dataset.key === keyB);
    expect(viewB?.dataset.poppedOut).toBe("true");
  }, 10000);

  it("also offers the popover in tabbed mode (not just split view)", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);

    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    const keys = await mintSessions(2);
    const [keyToPop] = keys;
    popOut(keyToPop);

    const chip = await screen.findByTitle(/^Popped out:/);
    fireEvent.click(chip);
    await waitFor(() => expect(screen.getByTestId("popped-out-menu")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId(`bring-back-${keyToPop}`));

    await waitFor(() => expect(screen.queryByTestId("popped-out-menu")).not.toBeInTheDocument());
    await waitFor(() => {
      const view = screen.getAllByTestId("session-view").find((el) => el.dataset.key === keyToPop);
      expect(view?.dataset.poppedOut).toBe("false");
    });
  }, 10000);
});

// Card 6b2cb8ac (regression test 13, dock half): a Claude card launch whose
// payload carries no `agent` must record "claude" on the tab, so the tab's
// Setup / Timeout "Connect" can't fall back to the dock-wide remembered pick
// (here Codex) and quietly start the wrong agent.
describe("TerminalDock — a launched tab records its own agent (card 6b2cb8ac)", () => {
  it("a Claude card launch with a remembered Codex pick records agent claude on the tab", async () => {
    const { setViewerTerminalAgentCache } = await import("@/hooks/use-viewer-terminal-agent");
    setViewerTerminalAgentCache("codex");
    try {
      stubFetch(Promise.resolve([]));
      render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
      await waitForSeededTab();
      act(() => {
        requestBrowserLaunch({ taskId: "task-9", taskTitle: "Do the thing" });
      });
      await waitFor(() => expect(screen.getByTestId("session-view").dataset.taskId).toBe("task-9"));
      expect(screen.getByTestId("session-view").dataset.agentProp).toBe("codex");
      expect(screen.getByTestId("session-view").dataset.entryAgent).toBe("claude");
    } finally {
      setViewerTerminalAgentCache("claude");
    }
  });
});

// Card fb854f9e: "+" / "In the browser" decide chooser-vs-mint at CLICK time
// from the current list and open tabs, not the page-load decision. After a
// reload with a fresh saved screen the page-load decision is
// "instant-continue" and used to stay that way, so every "+" minted directly.
describe("TerminalDock — '+' after an instant-continue page load (card fb854f9e)", () => {
  function seedFreshSnapshot() {
    rememberTabSid("own-sid-1");
    saveSessionSnapshot("own-sid-1", { data: "one\r\n", truncated: false });
  }
  const ownRow = (): ChooserRegistryRow => ({ ...liveHereRow(), sid: "own-sid-1" });

  it("'+' shows the list (no new tab) when the list has other live and recent sessions", async () => {
    seedFreshSnapshot();
    stubFetch(Promise.resolve([ownRow(), liveElsewhereRow(), recentRowElsewhere()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "New terminal session" }));

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });

  it("the toolbar's 'In the browser' launch shows the list too", async () => {
    seedFreshSnapshot();
    stubFetch(Promise.resolve([ownRow(), liveElsewhereRow(), recentRowElsewhere()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));

    act(() => {
      requestBrowserLaunch();
    });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });

  it("a launch clicked while the list is still loading, which resolves to instant-continue, shows the list instead of minting", async () => {
    seedFreshSnapshot();
    const reg = deferredRegistryResponse();
    stubFetch(reg.promise);
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch();
    });
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();
    await act(async () => {
      reg.resolve([ownRow(), liveElsewhereRow(), recentRowElsewhere()]);
    });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    // Instant-continue still reattaches the remembered session; nothing new is minted.
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
  });

  it("control: '+' still mints directly when the only session in the list is the one already open here", async () => {
    seedFreshSnapshot();
    stubFetch(Promise.resolve([ownRow()]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));
    reportConnectedSidOverride.current = "own-sid-1";
    fireEvent.click(screen.getByTestId(/^report-connected-/));

    fireEvent.click(screen.getByRole("button", { name: "New terminal session" }));

    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("rework 1: a launch queued while loading mints directly when the only session in the list is the one being reattached", async () => {
    seedFreshSnapshot();
    const reg = deferredRegistryResponse();
    const reattached: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/terminal/session/list") {
          return reg.promise.then((sessions) => ({ ok: true, json: async () => ({ sessions }) }));
        }
        if (url === "/api/terminal/session/reattach") {
          const sid = (JSON.parse(String(init?.body)) as { sid: string }).sid;
          reattached.push(sid);
          return Promise.resolve({ ok: true, json: async () => ({ sessionId: sid, browserToken: `t-${sid}` }) });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);

    act(() => {
      requestBrowserLaunch();
    });
    await act(async () => {
      reg.resolve([ownRow()]);
    });

    // Nothing to choose: no dialog, a new session is started, and the
    // remembered one is still reattached.
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(reattached).toEqual(["own-sid-1"]);
  });

  it("rework 2: a launch during the reattach gap (list loaded, no tab yet) shows the list, which can be dismissed", async () => {
    seedFreshSnapshot();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list") {
          return Promise.resolve({
            ok: true,
            json: async () => ({ sessions: [ownRow(), liveElsewhereRow(), recentRowElsewhere()] }),
          });
        }
        // The reattach never answers, so no tab appears.
        if (url === "/api/terminal/session/reattach") return new Promise(() => {});
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    // Let the list land and the instant-continue reattach start.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/terminal/session/reattach", expect.anything()));
    expect(screen.queryByTestId("session-view")).not.toBeInTheDocument();

    act(() => {
      requestBrowserLaunch();
    });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a session minted in this pageview becomes known: after it reports its id the list is re-fetched, and '+' shows it", async () => {
    let rows: ChooserRegistryRow[] = [];
    let listCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/terminal/session/list") {
          listCalls += 1;
          return Promise.resolve({ ok: true, json: async () => ({ sessions: rows }) });
        }
        return Promise.resolve({ ok: false, json: async () => ({}) });
      }),
    );
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getAllByTestId("session-view")).toHaveLength(1));

    rows = [{ ...liveHereRow(), sid: "minted-sid" }, recentRowElsewhere()];
    reportConnectedSidOverride.current = "minted-sid";
    fireEvent.click(screen.getByTestId(/^report-connected-/));

    // The re-fetch lands, so there is now a recent session to choose between.
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));
    // Let the re-fetched rows land in state before clicking.
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "New terminal session" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.getAllByTestId("session-view")).toHaveLength(1);
  });
});

// Card 7c728159: the "next card" bar under a session's terminal.
describe("TerminalDock — next-card offer strip (card 7c728159)", () => {
  function offerFor(sid: string, over: Record<string, unknown> = {}) {
    return {
      sid,
      user_id: "u1",
      idea_id: "idea-1",
      finished_task_id: "t-done",
      finished_task_title: "Done card",
      next_task_id: "t-next",
      next_task_title: "Fix the footer",
      agent: "codex",
      still_working_on: 0,
      status: "offered",
      created_at: "",
      updated_at: "",
      ...over,
    };
  }

  async function connectedTab() {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    return screen.getByTestId("session-view").dataset.key as string;
  }

  it("shows no strip on a tab whose session has no offer", async () => {
    offersMock.current = new Map([["sid-for-other", offerFor("sid-for-other")]]);
    const key = await connectedTab();
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(screen.queryByTestId("offer-strip")).not.toBeInTheDocument();
  });

  it("shows the next card, and Not now marks the offer dismissed", async () => {
    const key = await connectedTab();
    offersMock.current = new Map([[`sid-for-${key}`, offerFor(`sid-for-${key}`)]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(await screen.findByTestId("offer-strip")).toHaveTextContent("Fix the footer");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(setOfferStatusMock).toHaveBeenCalledWith(`sid-for-${key}`, "dismissed");
  });

  it("Start in a new tab opens the offered card in a new tab and marks the offer started", async () => {
    const key = await connectedTab();
    offersMock.current = new Map([[`sid-for-${key}`, offerFor(`sid-for-${key}`)]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(await screen.findByRole("button", { name: /Start in a new tab/ }));
    await waitFor(() => expect(setOfferStatusMock).toHaveBeenCalledWith(`sid-for-${key}`, "started"));
    await waitFor(() =>
      expect(screen.getAllByTestId("session-view").some((v) => v.dataset.taskId === "t-next")).toBe(true),
    );
  });

  it("Close this session removes the tab in one click", async () => {
    const key = await connectedTab();
    offersMock.current = new Map([
      [`sid-for-${key}`, offerFor(`sid-for-${key}`, { next_task_id: null, next_task_title: null })],
    ]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(await screen.findByRole("button", { name: "Close this session" }));
    await waitFor(() => expect(screen.queryByTestId("offer-strip")).not.toBeInTheDocument());
  });

  it("on another board gives no start button", async () => {
    const key = await connectedTab();
    offersMock.current = new Map([[`sid-for-${key}`, offerFor(`sid-for-${key}`, { idea_id: "idea-OTHER" })]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    await screen.findByTestId("offer-strip");
    expect(screen.queryByRole("button", { name: /Start in a new tab/ })).not.toBeInTheDocument();
  });
});

// Card 31d1d32c: the in-panel "Bring back to dock" button is never disabled,
// so a double-click used to start two bring-back requests and reconnect twice.
describe("TerminalDock — double-clicking in-panel Bring back (card 31d1d32c)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reconnects the terminal once, not twice", async () => {
    stubFetch(Promise.resolve([liveElsewhereRow()]));
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("chooser")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chooser-start-new"));
    await waitForSeededTab();
    const key = screen.getAllByTestId("session-view")[0].dataset.key as string;

    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(screen.getByTestId(`pop-out-${key}`));
    await waitFor(() => expect(screen.getByTestId("session-view").dataset.poppedOut).toBe("true"));

    const actions = registeredActionsByKey.get(key)!;
    fireEvent.click(screen.getByTestId(`panel-bring-back-${key}`));
    fireEvent.click(screen.getByTestId(`panel-bring-back-${key}`));

    await waitFor(() => expect(screen.getByTestId("session-view").dataset.poppedOut).toBe("false"));
    // Let the first request's 500ms timer (and any second one) finish.
    await new Promise((r) => setTimeout(r, 800));
    expect(actions.reconnectNow).toHaveBeenCalledTimes(1);
  }, 10000);
});

// Card 688: the "waiting for your approval" bar, tab label and folded chip.
describe("TerminalDock - approval bar (card 688)", () => {
  function approvalFor(sid: string, over: Record<string, unknown> = {}) {
    return {
      step_id: "step-1",
      sid,
      user_id: "u1",
      idea_id: "idea-1",
      task_id: "t-688",
      task_number: 688,
      card_title: "Talk back",
      step_title: "Plan",
      status: "waiting",
      updated_at: "2026-12-05T08:00:00Z",
      ...over,
    };
  }

  async function connectedTab() {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    return screen.getByTestId("session-view").dataset.key as string;
  }

  it("shows the waiting bar and Open to review opens the step window on the card's board", async () => {
    const key = await connectedTab();
    approvalsMock.current = new Map([[`sid-for-${key}`, [approvalFor(`sid-for-${key}`)]]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(await screen.findByTestId("approval-strip")).toHaveTextContent("Waiting for your approval");
    fireEvent.click(screen.getByRole("button", { name: "Open to review" }));
    expect(mockRouterPush).toHaveBeenCalledWith(
      expect.stringMatching(/^\/ideas\/idea-1\/board\?taskId=t-688&stepId=step-1&open=\d+$/),
    );
  });

  it("Carry on types the fixed line into that tab and marks the notice done", async () => {
    const key = await connectedTab();
    approvalsMock.current = new Map([
      [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved" })]],
    ]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(await screen.findByRole("button", { name: "Carry on" }));
    expect(registeredActionsByKey.get(key)!.typeLine).toHaveBeenCalledWith(
      "I approved the waiting step on card #688 on the board. Carry on.",
    );
    await waitFor(() => expect(setApprovalStatusMock).toHaveBeenCalledWith("step-1", "done"));
  });

  it("a line that could not be typed keeps the bar and does not mark it done", async () => {
    const key = await connectedTab();
    registeredActionsByKey.get(key)!.typeLine.mockReturnValue(false);
    approvalsMock.current = new Map([
      [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "sent_back" })]],
    ]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    fireEvent.click(await screen.findByRole("button", { name: "Tell it to redo" }));
    expect(setApprovalStatusMock).not.toHaveBeenCalled();
  });

  it("shows no bar when the waiting step belongs to another session", async () => {
    approvalsMock.current = new Map([["sid-for-other", [approvalFor("sid-for-other")]]]);
    await connectedTab();
    expect(screen.queryByTestId("approval-strip")).not.toBeInTheDocument();
  });

  // Card 1145: approving carries the session on by itself.
  describe("carry on by itself (card 1145)", () => {
    const fresh = () => new Date().toISOString();
    const ready = { canCarryOn: true, carryOnStatus: {}, carryOnEpoch: 0 };

    it("sends one request for an approval the owner made and shows no bar until the Mac app reports held", async () => {
      const key = await connectedTab();
      carryOnSummary.current = ready;
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: true, updated_at: fresh() })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      await waitFor(() => expect(registeredActionsByKey.get(key)!.sendCarryOn).toHaveBeenCalledTimes(1));
      expect(registeredActionsByKey.get(key)!.sendCarryOn.mock.calls[0][0]).toMatchObject({
        kind: "carry-on",
        taskNumber: 688,
        mode: "auto",
      });
      expect(registeredActionsByKey.get(key)!.typeLine).not.toHaveBeenCalled();
      // No false "busy" bar and no Carry on button while the answer is on its way.
      expect(screen.queryByTestId("approval-strip")).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Carry on" })).toBeNull();
    });

    it("a held request shows why, and is not sent again", async () => {
      const key = await connectedTab();
      const updated_at = fresh();
      carryOnSummary.current = {
        ...ready,
        carryOnStatus: {
          [`step-1@${Math.floor(Date.parse(updated_at) / 1000)}`]: {
            stepId: "step-1",
            at: Math.floor(Date.parse(updated_at) / 1000),
            s: "held",
            why: "draft",
          },
        },
      };
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: true, updated_at })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      expect(await screen.findByTestId("approval-strip")).toHaveTextContent("You have unsent text");
      expect(registeredActionsByKey.get(key)!.sendCarryOn).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Carry on" })).toBeNull();
    });

    it("an old Mac app falls back to today's Carry on button and sends nothing", async () => {
      const key = await connectedTab();
      carryOnSummary.current = { canCarryOn: false };
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: true, updated_at: fresh() })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      expect(await screen.findByRole("button", { name: "Carry on" })).toBeInTheDocument();
      expect(registeredActionsByKey.get(key)!.sendCarryOn).not.toHaveBeenCalled();
    });

    it("an approval someone else made, or the last step, falls back and sends nothing", async () => {
      const key = await connectedTab();
      carryOnSummary.current = ready;
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: false, updated_at: fresh() })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      expect(await screen.findByRole("button", { name: "Carry on" })).toBeInTheDocument();
      expect(registeredActionsByKey.get(key)!.sendCarryOn).not.toHaveBeenCalled();
    });

    it("a last-step approval with the next-card bar showing still carries the session on first (card 1164)", async () => {
      const key = await connectedTab();
      carryOnSummary.current = ready;
      const sid = `sid-for-${key}`;
      approvalsMock.current = new Map([[sid, [approvalFor(sid, { status: "approved", auto_continue: true, updated_at: fresh() })]]]);
      offersMock.current = new Map([[sid, {
        sid, user_id: "u1", idea_id: "idea-1", finished_task_id: "t-688", finished_task_title: "Done card",
        next_task_id: "t-next", next_task_title: "Fix the footer", agent: "claude", still_working_on: 0,
        status: "offered", created_at: "", updated_at: "",
      }]]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      await waitFor(() => expect(registeredActionsByKey.get(key)!.sendCarryOn).toHaveBeenCalled());
    });

    it("an old approval (over 48 hours) is not carried on by itself", async () => {
      const key = await connectedTab();
      carryOnSummary.current = ready;
      const old = new Date(Date.now() - 49 * 3600 * 1000).toISOString();
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: true, updated_at: old })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      expect(await screen.findByRole("button", { name: "Carry on" })).toBeInTheDocument();
      expect(registeredActionsByKey.get(key)!.sendCarryOn).not.toHaveBeenCalled();
    });

    it("Cancel stops it, tells the Mac app, and brings back today's Carry on button", async () => {
      const key = await connectedTab();
      const updated_at = fresh();
      const at = Math.floor(Date.parse(updated_at) / 1000);
      carryOnSummary.current = {
        ...ready,
        carryOnStatus: { [`step-1@${at}`]: { stepId: "step-1", at, s: "held", why: "busy" } },
      };
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: true, updated_at })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      expect(registeredActionsByKey.get(key)!.sendCarryOn.mock.calls.some((c) => c[0].kind === "cancel")).toBe(true);
      expect(await screen.findByRole("button", { name: "Carry on" })).toBeInTheDocument();
    });

    it("a delivered carry-on removes the bar and marks the notice done", async () => {
      const key = await connectedTab();
      const updated_at = fresh();
      const at = Math.floor(Date.parse(updated_at) / 1000);
      carryOnSummary.current = {
        ...ready,
        carryOnStatus: { [`step-1@${at}`]: { stepId: "step-1", at, s: "delivered" } },
      };
      approvalsMock.current = new Map([
        [`sid-for-${key}`, [approvalFor(`sid-for-${key}`, { status: "approved", auto_continue: true, updated_at })]],
      ]);
      fireEvent.click(screen.getByTestId(`report-connected-${key}`));
      await waitFor(() => expect(setApprovalStatusMock).toHaveBeenCalledWith("step-1", "done"));
      expect(screen.queryByTestId("approval-strip")).toBeNull();
    });
  });

  it("the folded bar shows the amber waiting chip", async () => {
    const key = await connectedTab();
    approvalsMock.current = new Map([[`sid-for-${key}`, [approvalFor(`sid-for-${key}`)]]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(await screen.findByTestId("folded-approval-chip")).toHaveTextContent("1 tab waiting for approval");
  });
});

describe("TerminalDock - approval bar next to the next-card bar (card 688)", () => {
  const approved = (sid: string, task_id: string) => ({
    step_id: "step-1", sid, user_id: "u1", idea_id: "idea-1", task_id, task_number: 688,
    card_title: "Talk back", step_title: "Plan", status: "approved", updated_at: "2026-12-05T08:00:00Z",
  });
  const offer = (sid: string, finished_task_id: string) => ({
    sid, user_id: "u1", idea_id: "idea-1", finished_task_id, finished_task_title: "Done card",
    next_task_id: "t-next", next_task_title: "Fix the footer", agent: "claude", still_working_on: 0,
    status: "offered", created_at: "", updated_at: "",
  });
  async function tab() {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
    return screen.getByTestId("session-view").dataset.key as string;
  }

  it("the next-card bar for the SAME card does not hide Carry on (card 1164)", async () => {
    const key = await tab();
    const sid = `sid-for-${key}`;
    approvalsMock.current = new Map([[sid, [approved(sid, "t-688")]]]);
    offersMock.current = new Map([[sid, offer(sid, "t-688")]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(await screen.findByTestId("offer-strip")).toBeInTheDocument();
    expect(screen.getByTestId("approval-strip")).toBeInTheDocument();
  });

  it("a next-card bar left from an EARLIER card does not hide Carry on", async () => {
    const key = await tab();
    const sid = `sid-for-${key}`;
    approvalsMock.current = new Map([[sid, [approved(sid, "t-688")]]]);
    offersMock.current = new Map([[sid, offer(sid, "t-older")]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(await screen.findByTestId("approval-strip")).toBeInTheDocument();
    expect(screen.getByTestId("offer-strip")).toBeInTheDocument();
  });

  it("the waiting bar is there before the tab is connected", async () => {
    const key = await tab();
    approvalsMock.current = new Map([[`sid-for-${key}`, [{ ...approved(`sid-for-${key}`, "t-688"), status: "waiting" }]]]);
    fireEvent.click(screen.getByTestId(`report-connected-${key}`));
    expect(await screen.findByTestId("approval-strip")).toBeInTheDocument();
  });
});

// Card 1140: while the panel is open, its top bar's controls move into the
// tab row (one row fewer above the terminals); folded, the bar is unchanged.
describe("TerminalDock - top bar merged into the tab row when open (card 1140)", () => {
  async function openTab() {
    stubFetch(Promise.resolve([]));
    render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await waitFor(() => expect(screen.getByTestId("session-view")).toBeInTheDocument());
  }

  it("folded: shows the bar with Expand, and no panel title in a tab row", async () => {
    await openTab();
    expect(screen.getByRole("button", { name: "Expand terminal panel" })).toBeInTheDocument();
    expect(screen.queryByTestId("terminal-panel-title")).not.toBeInTheDocument();
  });

  it("open: the title and Collapse sit in the same row as the tabs, and the bar is gone", async () => {
    await openTab();
    fireEvent.click(screen.getByRole("button", { name: "Expand terminal panel" }));
    const tablist = screen.getByRole("tablist", { name: "Terminal sessions" });
    const row = tablist.parentElement as HTMLElement;
    expect(within(row).getByTestId("terminal-panel-title")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Collapse terminal panel" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Expand terminal panel" })).not.toBeInTheDocument();
  });

  it("keeps exactly one My sessions control whether open or folded", async () => {
    await openTab();
    expect(screen.getAllByRole("button", { name: /my (terminal )?sessions/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Expand terminal panel" }));
    expect(screen.getAllByRole("button", { name: /my (terminal )?sessions/i })).toHaveLength(1);
  });

  it("Collapse folds the panel and moves keyboard focus to Expand, and back again", async () => {
    await openTab();
    fireEvent.click(screen.getByRole("button", { name: "Expand terminal panel" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Collapse terminal panel" })).toHaveFocus(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Collapse terminal panel" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Expand terminal panel" })).toHaveFocus(),
    );
  });
});
