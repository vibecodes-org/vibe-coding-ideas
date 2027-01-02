"use client";

// In-app terminal — ONE TAB's session chrome (multi-session stage 2).
//
// Mounts exactly one `useTerminalSession` instance and renders the P1 session
// panel (status pill, identity line, read-only/End controls, terminal viewport,
// reconnect/peer-degraded banners, input row) UNCHANGED from the single-session
// dock — this file is that markup, relocated so `terminal-dock.tsx` can mount
// ONE of these PER TAB (`SessionEntry`, see terminal-tabs.ts) instead of one for
// the whole board.
//
// Mount/visibility strategy (B2/B4): the dock renders EVERY entry's
// `TerminalSessionView` on EVERY render, always — never conditionally, never
// keyed out — so every tab's socket, xterm buffer, heartbeat watchdog and
// grace-window reconnect loop keep running while it's in the background. Only
// the ACTIVE tab's panel is visually shown; a background tab's panel gets
// Tailwind's `hidden` (display:none) via the `isActive` prop — CSS, never an
// unmount. `useTerminalSession`'s own effects don't care whether their
// container is visible (the pre-existing "container may be 0-size while
// collapsed" degradation already covers this — see that hook's xterm-init
// effect) — becoming active again just re-triggers its resize-on-expand /
// focus-on-expand effects (see the `expanded` prop below), exactly like
// re-opening the P1 dock did.
//
// This view does NOT own the tab strip, the collapsed bar, or launch-bus
// routing — those are board-wide (one dock, many tabs) and live in
// terminal-dock.tsx. It reports enough about its own session upward
// (`onReportSummary`) for the dock to build the tab glyph, the collapsed-bar
// worst-first summary, and the B10 dedupe check without lifting this session's
// full state out of the component that actually owns it.

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleDot,
  Loader2,
  WifiOff,
  Square,
  CircleAlert,
  Power,
  Lock,
  LockOpen,
  Copy,
  Clock,
  Info,
  Laptop,
  Terminal as TerminalIcon,
  RotateCw,
  Download,
  ChevronRight,
  Circle,
  CircleDashed,
  ExternalLink,
  Undo2,
  RefreshCw,
  X,
  Shield,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isSameOwnerPreemptedClose } from "@/lib/terminal/connection";
import type { TerminalConnectionState, TerminalStatus } from "@/lib/terminal/connection";
import type { TerminalPlatform } from "@/lib/terminal/platform";
import type { CarryOnStatusMessage } from "@/lib/terminal/carry-on";
import { shouldShowHelperUpdateNudge } from "@/lib/terminal/helper-version";
import { homeShortPath } from "@/lib/terminal/home-short-path";
import { useHelperUpdateFlow } from "@/lib/terminal/use-helper-update-flow";
import { HelperUpdateButton, HelperUpdateFlowNotice } from "./terminal-helper-update-button";
import { useHeaderFit } from "./use-header-fit";
import type { BrowserLaunchPayload } from "@/lib/terminal/launch-mode";
import type { LaunchAgent } from "@/lib/terminal/agent-launch";
import { AGENT_LABEL, agentSessionTitle } from "@/lib/terminal/agent-copy";
import { TerminalAgentPicker } from "./terminal-agent-picker";
import { FIRST_RUN_COPY, firstRunCopyFor, type FirstRunCopy } from "@/lib/terminal/first-run-copy";
import { type DockView, type LaunchPhase, resolveDockView } from "@/lib/terminal/first-run-flow";
import {
  formatAttentionAnnouncement,
  shouldAnnounceAttention,
  resolveTabBoardIdentity,
  type SessionEntry,
} from "./terminal-tabs";
import {
  useTerminalSession,
  type PairInfo,
  type TerminalSessionActions,
  type TerminalSessionDescriptor,
} from "./use-terminal-session";
import { paneAccessibleName, paneFocusWord } from "@/lib/terminal/split-view";
import { capRefusalMessage, RATE_LIMIT_MESSAGE } from "@/lib/terminal/session-cap";
import { autoRetryLine } from "@/lib/terminal/rate-limit-wait";
import {
  CAP_ROOM_NOW_LINE,
  SESSION_TAKEOVER_LINE,
  capNotOpenHereLine,
  type HiddenSessionGroup,
} from "@/lib/terminal/hidden-sessions";
import { TerminalSessionGroups } from "./terminal-session-row";
import { E2EE_COPY, e2eeCopyFor, notEncryptedCopy } from "@/lib/terminal/e2ee-copy";
import { remoteControlEarlyExitHint } from "@/lib/terminal/remote-control-mode";
import { endedCopy, endedReasonAllowsResume, type EndedCopy } from "@/lib/terminal/ended-copy";
import { reconnectCopy } from "@/lib/terminal/reconnect-copy";
import { parseRepoFromGithubUrl, slugifyIdeaTitle } from "@/lib/launch-claude-code";
import { AGENT_INSTALL_GUIDE_URLS } from "@/lib/terminal/agent-install";
import { setupScreen, type SetupScreen } from "@/lib/terminal/agent-setup";
import { setupLiveStrip, type SetupButtonId } from "@/lib/terminal/setup-copy";
import { TerminalAgentSetupPanel } from "./terminal-agent-setup-panel";
import { recordSessionEvent } from "@/lib/terminal/session-events-client";

/**
 * Everything the dock needs about ONE tab's session without lifting the whole
 * hook result out of the component that owns it. `launchPhase` /
 * `platformSupported` / `paired` exist ONLY so the collapsed bar can rebuild
 * the exact single-session pill `resolveDockView` + `dockStatusMeta` produced
 * pre-multi-session (B5: "single session keeps P1's existing copy") — with 2+
 * tabs the dock uses `summarizeSessionStatuses` over `status` instead and never
 * touches these three.
 */
export interface SessionSummary {
  status: TerminalStatus;
  sessionId: string | null;
  errorKind: TerminalConnectionState["errorKind"];
  launchPhase: LaunchPhase;
  platformSupported: boolean;
  paired: boolean;
  /**
   * Multi-session stage 4 (D1): the browser-leg token, mirrored up so the
   * dock can build a pop-out hand-off payload WITHOUT threading a second
   * imperative accessor through the actions registry — it changes in
   * lock-step with `sessionId` (both are set together by connect()/
   * attachToExisting), so it's always current whenever sessionId is. `null`
   * before a session exists (nothing to pop out).
   */
  browserToken: string | null;
  /**
   * Pop-out fix (2 Sep 2026): the session's base64 E2EE key, mirrored the same
   * way as `browserToken` so the pop-out payload can hand it to the popped
   * window's own fresh attach. `null` before mint / when the session has none.
   */
  sessionKey: string | null;
  /** Mirrored so a pop-out payload can carry the CURRENT read-only toggle across into the popped window (D1). */
  readOnly: boolean;
  /** Card f4be2981: the Mac is away while our own link is up (collapsed bar shows "Reconnecting…"). */
  peerDegraded?: boolean;
  /**
   * Task d3de150c ("Terminal mode" auto-accept toggle) — mirrored the same
   * way `readOnly` is, so the dock's collapsed-bar indicator and a pop-out
   * payload can both read this session's launch-time fact without lifting
   * the whole hook result out of the component that owns it.
   */
  autoAccept: boolean;
  /** Card 8d85be83: messages from other sessions that have reached this session (a count only). */
  messagesReached?: number;
  /** Card 1145: the Mac app's last report per carry-on request, the connection count, and whether it can be asked. */
  carryOnStatus?: Record<string, CarryOnStatusMessage>;
  carryOnEpoch?: number;
  canCarryOn?: boolean;
}

interface TerminalSessionViewProps {
  entry: SessionEntry;
  descriptor: TerminalSessionDescriptor;
  /** This tab's label, for the a11y announcer ("Terminal "<label>": reconnecting"). */
  label: string;
  isActive: boolean;
  /** Is the dock panel open AND is this the active tab? See use-terminal-session's doc. */
  expanded: boolean;
  onRequestExpand: () => void;
  /**
   * Only the pristine (never-launched) entry auto-connects when a paired
   * browser opens the panel — every explicitly-launched tab delivers its own
   * launch below instead (see the module doc on `UseTerminalSessionOptions`
   * in use-terminal-session.ts for why both firing together would double-mint).
   */
  autoConnectWhenExpanded: boolean;
  onReportSummary: (key: string, summary: SessionSummary) => void;
  onRegisterActions: (key: string, actions: TerminalSessionActions | null) => void;
  onAnnounce: (text: string) => void;
  /** Opens the dock's "My sessions" panel on a cap refusal (E1, design §7b). */
  onCapExceeded?: () => void;
  /** The session has just named itself (card e90cd22f): the dock re-reads the names. */
  onSessionNamed?: () => void;
  /** Card 1142: the limit screen's list of running sessions (null/omitted → the plain pane with "View my sessions"). */
  capList?: CapListProps | null;
  /** Card 0301fe8e: reconnects to the live session already running a conversation this tab tried to Resume (the mint route's `conversation_live` refusal). */
  onConversationLive?: (liveSid: string, liveIdeaId: string) => void;
  /**
   * Multi-session stage 4 (D1-D7): true once the dock has popped this tab's
   * session out into its own window. Renders the "Popped out" placeholder
   * (design §10b) INSTEAD OF the normal header/body/input — the underlying
   * `useTerminalSession` instance keeps running unaffected (its socket gets
   * preempted by the relay moments after the popped window attaches, exactly
   * like any other 4001 close), it's purely this component's PRESENTATION
   * that changes. Omitted/false renders exactly as before (P1 unchanged).
   */
  poppedOut?: boolean;
  /** "Pop out" header control (D1/D2) — omitted hides the button entirely. */
  onPopOut?: () => void;
  /** "Bring back to dock" (D3) — only rendered while `poppedOut`. */
  onBringBack?: () => void;
  /**
   * Card cbe60db5 rework 6: this tab's leg was closed by a same-owner
   * takeover (`isSameOwnerPreemptedClose` — see the calm "Taken over" state
   * below) and the user clicked "Reconnect here". Reattaches THIS sid via
   * the SAME reattach-mint flow the session chooser's Reconnect uses (a
   * fresh browser token, no cap consumed — see terminal-dock.tsx's
   * `performReattach`); omitted hides the button (defensive — the state only
   * renders once a `pair` is known, so the sid is always available in
   * practice).
   */
  onReconnectTakenOver?: (sid: string) => void;
  /**
   * Reconnect-relaunch fix: Retry on the ~8s helper-open timeout panel (a
   * deep link fired but the helper never attached) AND on the stuck-pairing
   * watchdog's TimeoutPanel (`pairingTimedOut`) both used to call
   * `actions.connect({ autoLaunch: true })` — minting an entirely unrelated
   * NEW session instead of re-attempting the one the user is actually
   * looking at. Wired to THIS sid's reattach flow instead (the SAME
   * `performReattach` `onReconnectTakenOver` uses), so Retry fires a fresh
   * deep link for the ORIGINAL session. Falls back to a fresh
   * `connect({autoLaunch:true})` when omitted (defensive — mirrors the
   * pre-fix behaviour for any caller that doesn't wire this).
   */
  onRetryReconnect?: (sid: string) => void;
  /**
   * Card cbe60db5 rework 9 (Bug A — Nick's field test, 2026-08-14): the
   * session-ended overlay's "Resume this conversation" action for a
   * NON-user ending (idle / max-duration / a dropped-and-exhausted
   * reconnect) — the ended session's own `claudeSessionId`/`cwd` (this
   * hook's `session.claudeSessionId`/`session.cwd`, see use-terminal-
   * session.ts), carried into a FRESH mint via the SAME capped launch flow
   * the session chooser's own Resume uses (terminal-dock.tsx's
   * `handleChooserResume` → `mintAndDeliver`) — mirrors the
   * `onReconnectTakenOver` prop pattern above. Omitted hides the Resume
   * button entirely (defensive — the overlay itself already gates on
   * `session.cwd` being known before ever calling this).
   *
   * Cross-board resume fix (bug 62e57071): the payload now carries `ideaId:
   * entry.ideaId` (this tab's own recorded board — see SessionEntry.ideaId's
   * doc) and `sid` is passed alongside so the dock's handler
   * (`handleResumeEndedSession`) can apply the SAME board-correctness the
   * chooser's Resume does — a tab that was ever mis-filed onto the wrong
   * board must not re-mint under that same wrong board forever just because
   * the user clicked Resume from inside it.
   */
  onResumeEndedSession?: (payload: BrowserLaunchPayload, sid: string | null) => void;
  /**
   * Opens the dock's full session CHOOSER — live sessions AND the "Recent —
   * ended in the last 14 days" rows you can resume. Rendered as a small tertiary
   * link under the ended-panel's button row: a user staring at one ended
   * session had no way to see their other live/recent ones.
   *
   * Deliberately NOT `onCapExceeded`'s "My sessions" panel, which this link
   * originally shared (Nick's field report 2026-08-19): that panel filters to
   * `status === "active"` by construction, so from an ended session it could
   * never show the one thing the link's own wording promises — the ended
   * sessions you might want to resume. Cap-exceeded still uses it correctly,
   * because a cap is about what's *running*.
   *
   * Omitted hides the link entirely (defensive, the same
   * optional-callback-gated-UI pattern `onPopOut`/`onResumeEndedSession`
   * already use in this file).
   */
  onBrowseSessions?: () => void;
  /**
   * Card #1121: open Claude in a Terminal window instead (the backup). Passed by
   * the dock only; omitted in the pop-out and for a tab on another board.
   */
  onOpenInTerminal?: () => void;
  /**
   * Codex support (docs/codex-terminal-ux-design.html §1b, implementation
   * slice 2) — the picker's current value/handler for the "Ready when you
   * are" panel (a paired, idle Mac with nothing to reattach to). Omitted →
   * the picker doesn't render and `onConnect` fires exactly as before this
   * field existed. Every OTHER fresh-session surface (chooser, task dialog)
   * is owned by terminal-dock.tsx directly — this is the one launch surface
   * that lives inside this per-tab view instead.
   */
  agent?: LaunchAgent;
  onAgentChange?: (agent: LaunchAgent) => void;
  /**
   * Live sessions across the dock (any tab that's connected / connecting /
   * waiting / reconnecting) — drives the helper-update flow's confirm copy
   * ("Your N running sessions on this Mac will end first"). Falls back to this tab's
   * own liveness when a caller doesn't pass it.
   */
  liveSessionCount?: number;
  /**
   * Split view (task df7a0134, design §3/§9): set (to `true` or `false`)
   * exactly while this view is rendered as one of the split's two panes —
   * `undefined` (the default) means "tabbed mode", rendered exactly as
   * before. `true` = this is the pane that owns the keyboard: every
   * focus-clarity signal (border+glow, "⌨ Typing here", bright header,
   * solid cursor) renders. `false` = the other pane ("◇ Watching" — its
   * OUTPUT stays full-brightness; only chrome dims, via explicit colour
   * tokens, never opacity — Requirements §4 / Design Review §2).
   */
  paneFocused?: boolean;
  /**
   * Split view: clicking anywhere in this pane (header included; the three
   * control buttons opt out via their own `stopPropagation`) moves focus to
   * it. Omitted whenever `paneFocused` is undefined.
   */
  onFocusPane?: () => void;
  /**
   * Split view (design §9, "one keyboard owner, enforced not implied"):
   * forwarded straight to `useTerminalSession`'s same-named option — see
   * its doc there. Defaults to `true` (unchanged single-pane behaviour).
   */
  grabFocus?: boolean;
  /**
   * Split-view focus-sync defect fix (task df7a0134, QA rework): forwarded
   * straight to `useTerminalSession`'s `onKeyboardFocusChange` option — see
   * its doc there. Fires whenever xterm's real hidden input genuinely
   * gains/loses DOM focus, so the dock can keep `paneFocused` truthful no
   * matter how focus got there (not just `onFocusPane`'s click route).
   * Omitted whenever `paneFocused` is undefined, same as `onFocusPane`.
   */
  onPaneFocusChange?: (focused: boolean) => void;
  /**
   * Split view drag-to-dock (design §6.1, Design Review required change 2):
   * true for the whole lifetime of ANY tab being dragged toward a dock
   * zone — Escape must be consumed by the terminal (never sent to the PTY)
   * for every mounted session while a drag is live, since DOM focus could
   * still be sitting in whichever pane's xterm was focused before the drag
   * began. A ref, not a prop, so flipping it never forces a re-render or a
   * hook-effect re-subscription — see use-terminal-session.ts's doc.
   */
  dragActiveRef?: { current: boolean };
  /**
   * Launch-link size fix (board task d40ce211): forwarded straight to
   * `useTerminalSession`'s same-named option — see its doc there. Sourced
   * from the dock's own `helperStatus` poll (terminal-dock.tsx); omitted
   * (undefined) is always safe, it's exactly today's behaviour.
   */
  lastHelperStatus?: { connected: boolean; checkedAt: number } | null;
  /**
   * Card dccd6c95 (sleep/resume routing), Fix 2: the dock's wake-recheck
   * (`src/lib/terminal/wake-recheck.ts`) noticed — on tab visibility/online
   * regain — that THIS tab's sid is now `ended` server-side even though the
   * socket itself may still be sitting in "error" (a dead bridge behind a
   * hidden tab never fires a clean close). Carries the resume material the
   * registry has for that sid so the error panel's Resume affordance (Fix 1,
   * `canResumeFromError`) can light up even when this tab's OWN hook state
   * never learned a cwd (e.g. it was minted with none). Falls back to the
   * hook's own `cwd`/`claudeSessionId` when omitted or when this tab already
   * knows its own — never overrides a value the tab already has.
   */
  wakeResume?: { cwd: string; claudeSessionId: string | null } | null;
  /**
   * Card f4be2981 stage 2: whether the server still has THIS tab's session as
   * running. Normally left out: the tab asks the server itself when it lands
   * on an error panel or on its own "couldn't reconnect" ending. Tests pass it.
   */
  sessionStillLive?: boolean;
  /**
   * Split view (Nick's field report, 7 Sep 2026 — tab labels crossed after a
   * resume/reconnect): the body maps every session in `sessions` array order
   * to keep them all mounted, but the tab strip above lays its columns out in
   * `paneKeys` order — the canonical left→right order the rest of the dock
   * uses (keyboard nav, drag assignment, focus). When a resume/reconnect
   * reorders `paneKeys` away from the array order, the two disagreed and a
   * tab sat over the WRONG pane. This is that pane's index within `paneKeys`;
   * applied as CSS `order` so the visual left→right of the panes always
   * follows `paneKeys` too — a pure style change, so no live xterm DOM node
   * ever moves. Undefined in tabbed mode (only one pane is visible anyway).
   */
  paneOrder?: number;
  /** The "next card" bar (card 7c728159), drawn under the terminal while connected. Never shown in a pop-out. */
  offerStrip?: ReactNode;
  /**
   * The "waiting for your approval" bar (card 688). Unlike the next-card bar it
   * stays while the tab is reconnecting or has ended (its typing buttons are
   * greyed out then), so "Open to review" always works. Never in a pop-out.
   */
  approvalStrip?: ReactNode;
}

export function TerminalSessionView({
  entry,
  descriptor,
  label,
  isActive,
  expanded,
  onRequestExpand,
  autoConnectWhenExpanded,
  onReportSummary,
  onRegisterActions,
  onAnnounce,
  onCapExceeded,
  onSessionNamed,
  capList,
  onConversationLive,
  poppedOut = false,
  onPopOut,
  onBringBack,
  onReconnectTakenOver,
  onRetryReconnect,
  onResumeEndedSession,
  onBrowseSessions,
  onOpenInTerminal,
  agent,
  onAgentChange,
  liveSessionCount,
  paneFocused,
  onFocusPane,
  grabFocus = true,
  dragActiveRef,
  onPaneFocusChange,
  lastHelperStatus,
  wakeResume,
  sessionStillLive: sessionStillLiveProp,
  offerStrip,
  approvalStrip,
  paneOrder,
}: TerminalSessionViewProps) {
  const session = useTerminalSession(descriptor, {
    enabled: true,
    expanded,
    requestExpand: onRequestExpand,
    autoConnectWhenExpanded,
    taskId: entry.taskId,
    taskTitle: entry.taskTitle,
    displayName: entry.displayName,
    autoName: entry.autoName,
    onSessionNamed,
    onCapExceeded,
    onConversationLive,
    // Session entry chooser (card cbe60db5): a Reconnect/instant-continue
    // entry carries a ready-minted `attach` pair instead of a launch to
    // deliver — the hook's own attach-once-per-sid effect handles it below,
    // independent of `launchSeq`/`launchPayload` (see SessionEntry's doc).
    attachExisting: entry.attach ?? null,
    grabFocus,
    dragActiveRef,
    onKeyboardFocusChange: onPaneFocusChange,
    lastHelperStatus,
  });
  const {
    state,
    launchPhase,
    peerDegraded,
    longWait,
    helperVersion,
    leftOutNotices,
    setupAction,
    sessionAgent,
    notEncryptedYet,
    e2eeActive,
    pair,
    cwd: sessionCwd,
    messagesReached,
    carryOnStatus,
    carryOnEpoch,
    canCarryOn,
    claudeSessionId,
    readOnly,
    autoAccept,
    remoteControlEarlyExit,
    inputEnabled,
    platform,
    paired,
    containerRef,
    pairingTimedOut,
    actions,
  } = session;
  // Non-blocking "update your terminal helper" nudge (release-gate rework 2a).
  // Per-session dismissal only (component-local state, not persisted) — simplest
  // thing that satisfies "dismissible", and a fresh tab/reload re-evaluating the
  // gate is exactly the desired behaviour (still-stale helper, nudge again).
  const [dismissedHelperNudge, setDismissedHelperNudge] = useState(false);
  // Terminal P2 (E2EE) — Phase A "not encrypted yet" notice. Per-session
  // dismissal only, same posture as the helper-update nudge above: this is
  // NOT the persistent lock icon Nick explicitly rejected in design review
  // (binding decision 1) — it only shows during the fallback window and
  // disappears the moment `notEncryptedYet` goes false (bridge confirms, or
  // the session ends), never lingering as a permanent status chip.
  const [dismissedE2eeNotice, setDismissedE2eeNotice] = useState(false);
  // Card ea6519ad: the lines about what an older helper left out, each
  // dismissible on its own.
  const [dismissedLeftOut, setDismissedLeftOut] = useState<readonly string[]>([]);
  // Common foundations F2: a reconnect/instant-continue entry with no fresh
  // snapshot to restore — the dismissible "history isn't shown here" note.
  const [dismissedReconnectNote, setDismissedReconnectNote] = useState(false);

  // Deliver this entry's launch exactly once per `launchSeq` bump (B7/B10): a
  // real bus payload goes through `launchFromBus` (carries the resolved
  // task/board prompt); a payload-less launch (the "+" affordance, or the
  // pristine slot's very first bus delivery with nothing carried) runs the same
  // install-first gate the hook's own Connect button and paired auto-connect
  // use, via `beginBrowserLaunch`.
  const deliveredSeqRef = useRef(0);
  useEffect(() => {
    if (entry.launchSeq === 0) return;
    if (deliveredSeqRef.current === entry.launchSeq) return;
    deliveredSeqRef.current = entry.launchSeq;
    if (entry.launchPayload) actions.launchFromBus(entry.launchPayload);
    else actions.beginBrowserLaunch();
    // launchFromBus/beginBrowserLaunch are useCallback-stable across renders
    // (their own deps are just the descriptor + internal refs), so depending on
    // them directly — not on `actions` itself, which is a fresh object every
    // render — keeps this effect from re-running on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.launchSeq, entry.launchPayload, actions.launchFromBus, actions.beginBrowserLaunch]);

  // Report this tab's status/sessionId upward on every change (tab glyph,
  // collapsed-bar summary, B10 dedupe candidates) and — only for a BACKGROUND
  // tab entering a needs-attention state — fire the single shared aria-live
  // announcement (a11y, design §14).
  const prevStatusRef = useRef<TerminalStatus | undefined>(undefined);
  useEffect(() => {
    onReportSummary(entry.key, {
      status: state.status,
      sessionId: pair?.sessionId ?? null,
      errorKind: state.errorKind,
      launchPhase,
      platformSupported: platform.supported,
      paired,
      browserToken: pair?.browserToken ?? null,
      // Pop-out fix (2 Sep 2026): the popped window's own attach needs the
      // session's E2EE key — handed over via the dock's PopoutPayload.
      sessionKey: pair?.sessionKey ?? null,
      readOnly,
      peerDegraded,
      autoAccept,
      messagesReached: messagesReached ?? 0,
      carryOnStatus,
      carryOnEpoch,
      canCarryOn,
    });
    if (shouldAnnounceAttention(prevStatusRef.current, state.status, isActive)) {
      onAnnounce(formatAttentionAnnouncement(label, state.status));
    }
    prevStatusRef.current = state.status;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    entry.key,
    state.status,
    state.errorKind,
    pair?.sessionId,
    launchPhase,
    platform.supported,
    paired,
    isActive,
    label,
    readOnly,
    peerDegraded,
    autoAccept,
    messagesReached,
    carryOnStatus,
    carryOnEpoch,
    canCarryOn,
  ]);

  // Keep the dock's action registry current so a tab strip close (×) — which
  // lives in the PARENT, not here — can call this session's own `end()`
  // without lifting the whole hook result out of this component.
  useEffect(() => {
    onRegisterActions(entry.key, actions);
  });
  useEffect(() => () => onRegisterActions(entry.key, null), [entry.key, onRegisterActions]);

  // Bring-back reveal (fix/terminal-popout-host-mounted): the host div was
  // `display:none` (0-size) for the whole time it was popped out, so the
  // usual `expanded`-keyed resize/focus effects in the hook never re-fire on
  // bring-back — `expanded` itself doesn't change, only `poppedOut` does.
  // Force a refit + resize-frame send + focus on the true→false transition
  // so typing works immediately without an extra click or window resize.
  const prevPoppedOutRef = useRef(poppedOut);
  useEffect(() => {
    const wasPoppedOut = prevPoppedOutRef.current;
    prevPoppedOutRef.current = poppedOut;
    if (wasPoppedOut && !poppedOut) actions.refreshView();
    // actions.refreshView is useCallback-stable (see resolveLaunchPromptParts-
    // style deps in the hook); depending on the specific property rather than
    // `actions` itself keeps this from re-running on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poppedOut, actions.refreshView]);

  // Board-switch UX fix (task b70bcbeb): the pane header's identity line
  // shows this tab's OWN board — truthful, in plain text — never the
  // dock-wide `descriptor.ideaTitle`, which reflects whichever board is
  // CURRENTLY being viewed. Deliberately no badge here (design item 3): Nick
  // explicitly rejected a second amber marker in this header as redundant
  // with the tab strip's own — the tab strip is the ONE place that badge may
  // appear, this header just tells the truth in words.
  const boardIdentity = resolveTabBoardIdentity(entry, descriptor.ideaId, descriptor.ideaTitle);
  const ownBoardLabel = boardIdentity.ideaTitle ?? "Board not recorded";

  const view = resolveDockView(state.status, launchPhase, platform.supported, paired, state.errorKind);
  // Card cbe60db5 rework 6 (Nick's field-test item 4): the "error"/4001 state
  // legitimately stays the underlying mechanism (unchanged, same as the
  // popped-out window's isPreemptedClose) — this only swaps the PRESENTATION
  // for the one cause that's actually a deliberate, successful hand-off
  // rather than a failed attach. See connection.ts's isSameOwnerPreemptedClose
  // doc for why the close REASON (not just the 4001 code) is required to
  // tell the two apart.
  const takenOver = view === "error" && isSameOwnerPreemptedClose(state.closeCode, state.closeReason);
  const meta = takenOver ? TAKEN_OVER_META : dockStatusMeta(view, state.errorKind, peerDegraded);
  const showStream = state.status === "connected" || state.status === "disconnected";
  // Only worth showing once there's an actual (live or reconnecting) bridge to
  // update — a setup/coming-soon/idle panel has nothing to nudge about yet.
  // Nick, 2026-08-25: every download affordance in this view goes through
  // the SAME stand-down-first flow as "Update now" (end sessions → quiesce
  // the helper → then download) — a bare download while the helper is still
  // running can never be installed.
  const thisTabLive =
    state.status === "connected" ||
    state.status === "connecting" ||
    state.status === "waiting-to-pair" ||
    state.status === "disconnected";
  const helperUpdate = useHelperUpdateFlow({ sessionCount: liveSessionCount ?? (thisTabLive ? 1 : 0) });
  const shownLeftOut =
    showStream && helperUpdate.phase === "idle"
      ? (leftOutNotices ?? []).filter((text) => !dismissedLeftOut.includes(text))
      : [];
  // The general nudge would only repeat what these lines already say.
  const showHelperNudge =
    showStream &&
    !dismissedHelperNudge &&
    shownLeftOut.length === 0 &&
    helperUpdate.phase === "idle" &&
    shouldShowHelperUpdateNudge(helperVersion);
  // Card f0a13bde follow-up: only blame the helper when it really is old.
  const notEncrypted = notEncryptedCopy(helperVersion, platform.os);
  const e2eeCopy = e2eeCopyFor(platform.os);
  const canLaunch =
    state.status === "idle" ||
    state.status === "error" ||
    state.status === "session-ended" ||
    state.status === "disconnected";
  const showEnd =
    view === "connected" ||
    view === "disconnected" ||
    view === "connecting" ||
    view === "connecting-returning" ||
    view === "legacy-waiting";
  // Card cbe60db5 rework 9 (Bug A): a NON-user ending (idle / max-duration /
  // an exhausted reconnect) is the whole point of this fix — the user didn't
  // choose to stop, so a "Resume this conversation" primary action beats a
  // blind fresh mint. A deliberate `endedReason === "user"` end keeps the
  // single "Start again" action (renamed from "Launch again", card 6b2cb8ac) (excluded per the QA
  // root-cause: only the involuntary endings need the resume path). `cwd` is
  // REQUIRED to resume anything (legacy `--continue` still needs a folder);
  // `claudeSessionId` is optional — its absence just falls back to
  // `--continue` (same graceful degrade the chooser's own Resume already
  // does for a pre-rework-5 row, or a session whose bridge never announced
  // one, e.g. pre-0.3.3).
  // Card 6b2cb8ac: never for a session that never started (the agent wasn't
  // installed, the folder wasn't there, the download failed, it stopped
  // straight away) — there is no conversation to reopen, and today's Resume
  // there just died again.
  // Card f4be2981 stage 2: a session the server still has as running is never
  // offered Resume (always refused: the conversation is already live); the
  // right action is to get back into it. Only for endings the BROWSER decided
  // (an error, or its own "couldn't reconnect" give-up). An end the Mac or the
  // relay reported is real, and keeps Resume.
  const ownSid = pair?.sessionId ?? null;
  const browserDecidedEnding =
    !!ownSid &&
    !takenOver &&
    state.errorKind !== "owner-mismatch" &&
    (view === "error" || (view === "session-ended" && state.endedReason === "reconnect-failed"));
  const [serverLive, setServerLive] = useState<{ sid: string; live: boolean } | null>(null);
  const [liveCheckTick, setLiveCheckTick] = useState(0);
  useEffect(() => {
    if (!browserDecidedEnding || !ownSid || sessionStillLiveProp !== undefined) return;
    let cancelled = false;
    fetch("/api/terminal/session/list")
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { sessions?: Array<{ sid: string; status: string }> } | null) => {
        if (cancelled || !body) return;
        const row = body.sessions?.find((r) => r.sid === ownSid);
        const live = row?.status === "active";
        setServerLive({ sid: ownSid, live });
        recordSessionEvent(ownSid, "live-check", { live, found: !!row, view });
      })
      .catch(() => {
        /* offline: asked again when the network is back */
      });
    const onOnline = () => setLiveCheckTick((n) => n + 1);
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
    };
  }, [browserDecidedEnding, ownSid, sessionStillLiveProp, view, liveCheckTick]);
  const sessionStillLive =
    sessionStillLiveProp ?? (!!serverLive && serverLive.sid === ownSid && serverLive.live);
  const offerReconnectLive = browserDecidedEnding && sessionStillLive;
  const canResume =
    !offerReconnectLive &&
    view === "session-ended" &&
    endedReasonAllowsResume(state.endedReason) &&
    !!sessionCwd &&
    !!onResumeEndedSession;
  // Card 6b2cb8ac: the agent THIS tab launches. Recorded on the tab when it
  // was created from a launch (terminal-dock.tsx), else what its session ran;
  // `agent` (the dock-wide remembered pick) is only a fallback for a tab that
  // has run nothing yet.
  // The Setup / Timeout panels' Connect use this; only the Ready panel, which
  // shows the picker, uses the picker's `agent`.
  const tabAgent: LaunchAgent | undefined = entry.agent ?? sessionAgent ?? undefined;
  const launchAgent: LaunchAgent = tabAgent ?? agent ?? "claude";
  // Card 6b2cb8ac: what the ended panel says (approved mock, sections 2-4b).
  // The board's repo and new-folder name only when this tab belongs to the
  // board currently open (a cross-board tab's descriptor is another board's).
  const sameBoard = !entry.ideaId || entry.ideaId === descriptor.ideaId;
  const repoSlug = sameBoard ? parseRepoFromGithubUrl(descriptor.ideaGithubUrl) : null;
  const repo = repoSlug ? { owner: repoSlug.split("/")[0], name: repoSlug.split("/")[1] } : null;
  const ended: EndedCopy = endedCopy({
    reason: state.endedReason,
    detail: state.endedDetail,
    agent: launchAgent,
    folder: sessionCwd ? homeShortPath(sessionCwd) : null,
    repo,
    newFolder: !sameBoard
      ? null
      : repo
        ? `~/projects/${repo.name}`
        : boardIdentity.ideaTitle
          ? `~/projects/${slugifyIdeaTitle(boardIdentity.ideaTitle)}`
          : null,
    os: platform.os,
  });
  // "Show what happened" (mock 3e): hide the message for THIS ended session
  // so the terminal lines underneath can be read; a one-line bar keeps
  // Start again one click away.
  const [endedDetailsShownFor, setEndedDetailsShownFor] = useState<string | null>(null);
  const endedSid = pair?.sessionId ?? "";
  const endedDetailsShown = view === "session-ended" && endedDetailsShownFor === endedSid;
  // Card 63a60792 (in-app setup): the setup screen for this ending, if any.
  // "Rather do it yourself?" is remembered per session so a new session starts
  // on the main setup screen again.
  const [diyOpenFor, setDiyOpenFor] = useState<string | null>(null);
  const setupScr: SetupScreen | null =
    view === "session-ended"
      ? setupScreen({ reason: state.endedReason, helperVersion, diyOpen: diyOpenFor === endedSid })
      : null;
  const handleSetupAction = (id: Exclude<SetupButtonId, "copy-command" | "guide">) => {
    switch (id) {
      case "install":
        actions.beginSetup("install", launchAgent);
        break;
      case "signin":
        actions.beginSetup("signin", launchAgent);
        break;
      case "signin-code":
        actions.beginSetup("signin-code", launchAgent);
        break;
      case "start":
      case "start-again":
        actions.beginBrowserLaunch();
        break;
      case "update":
        helperUpdate.start();
        break;
      case "diy":
        setDiyOpenFor(endedSid);
        break;
      case "back":
        setDiyOpenFor(null);
        break;
      case "show":
        setEndedDetailsShownFor(endedSid);
        break;
      case "sessions":
        onBrowseSessions?.();
        break;
    }
  };
  // Sleep/resume routing fix (card dccd6c95): the generic error panel (view
  // === "error", not the same-owner "Taken over" branch) used to be a dead
  // end whose only action started an unrelated session. If
  // this tab still knows its own cwd (set once by connect()/attach and never
  // cleared on error — see use-terminal-session.ts's `setSessionCwd` call
  // sites), the exact same Resume machinery the session-ended panel already
  // uses (`onResumeEndedSession`/`handleResume` below) applies here too.
  // Never offered for `owner-mismatch` — resuming there would just repeat
  // the mismatch, and the copy already tells the user to switch accounts.
  // Fix 2's wake-recheck material only fills in what this tab's own hook
  // state doesn't already have — a tab that knows its own cwd never defers
  // to the registry's (possibly stale-by-comparison) view of it.
  const resumeCwd = sessionCwd ?? wakeResume?.cwd ?? null;
  const resumeClaudeSessionId = sessionCwd ? claudeSessionId : wakeResume?.claudeSessionId ?? null;
  const resumeMakesSense =
    !offerReconnectLive &&
    view === "error" &&
    !takenOver &&
    state.errorKind !== "owner-mismatch" &&
    // A capped mint can't be resumed into — nothing new ever connected, so
    // "Resume" would just re-fire the identical refused mint. The cap
    // pane's own "View my sessions" button (below) is the correct action.
    state.errorKind !== "cap-reached" &&
    // Same here, and "Try again" already asks for the same conversation.
    state.errorKind !== "rate-limited" &&
    !!resumeCwd &&
    !!onResumeEndedSession;
  // Card 00a803b6: when Try again would reopen that same conversation, one
  // button is enough. Both stay where they'd do different things: a start
  // carrying a task, "Start fresh" that was refused, a session that never named
  // its conversation, or another board's tab (only Resume goes back to it).
  const tryAgainTarget = resumeMakesSense && sameBoard ? actions.tryAgainReopens() : null;
  const tryAgainResumes =
    !!tryAgainTarget &&
    tryAgainTarget.resumeId === resumeClaudeSessionId &&
    tryAgainTarget.cwd === resumeCwd;
  const canResumeFromError = resumeMakesSense && !tryAgainResumes;
  // Card f4be2981 stage 2: which panel this tab showed, and which buttons it
  // offered, every time that changes. This is what was missing on 12 Nov.
  const panelSid = pair?.sessionId ?? null;
  useEffect(() => {
    if (view !== "error" && view !== "session-ended" && view !== "disconnected") return;
    recordSessionEvent(panelSid, "panel.shown", {
      view,
      errorKind: state.errorKind ?? null,
      endedReason: state.endedReason ?? null,
      closeCode: state.closeCode ?? null,
      closeReason: state.closeReason ?? null,
      takenOver,
      canResume,
      canResumeFromError,
      tryAgainResumes,
      offerReconnectLive,
      sessionStillLive,
    });
  }, [view, panelSid, state.errorKind, state.endedReason, state.closeCode, state.closeReason, takenOver, canResume, canResumeFromError, tryAgainResumes, offerReconnectLive, sessionStillLive]);

  const handleResume = () => {
    recordSessionEvent(pair?.sessionId, "resume.pressed", { view, hasCwd: !!resumeCwd, sessionStillLive });
    if (!resumeCwd) return;
    onResumeEndedSession?.(
      {
        resume: resumeClaudeSessionId ? undefined : true,
        resumeId: resumeClaudeSessionId ?? undefined,
        cwd: resumeCwd,
        taskId: entry.taskId,
        taskTitle: entry.taskTitle,
        // Terminal sessions need names that stick (card 3bf262ac): carry a
        // renamed session's name into the fresh mint this resume produces,
        // the same way taskId/taskTitle already ride it.
        displayName: entry.displayName,
        autoName: entry.autoName,
        // Cross-board resume fix: this tab's own recorded board, not
        // necessarily the board currently open (see SessionEntry.ideaId).
        ideaId: entry.ideaId,
        // A conversation only exists in the program that made it, and a payload
        // with no agent means Claude: always name this tab's own.
        agent: launchAgent,
      },
      pair?.sessionId ?? null,
    );
  };

  // Split view (task df7a0134): `paneFocused` is only ever set (true OR
  // false) while this view is one of the split's two panes — `undefined`
  // means tabbed mode, unchanged from before this feature. `inPane` gates
  // every bit of pane-only chrome below (border/glow wrapper, the header's
  // extra focus chip, the click-to-focus handler, tabpanel labelling).
  const inPane = paneFocused !== undefined;
  // Card 1140 (approved Decision 2): the strip stays on one line, shrinking
  // in a fixed order measured against its OWN width (a pane's), never the
  // window's. See use-header-fit.ts and the `.vc-term-hdr` rules in globals.css.
  const headerRef = useRef<HTMLDivElement | null>(null);
  useHeaderFit(headerRef, { inPane });
  const handlePaneClick = () => {
    if (inPane && !paneFocused) onFocusPane?.();
  };

  return (
    <div
      className={cn(
        !isActive && "hidden",
        // Design §2 tokens: flex-1 so two panes share the dock body 50/50 in
        // the parent's flex row (terminal-dock.tsx); the focused pane gets a
        // sky perimeter border + soft glow, the unfocused a plain zinc one —
        // PRESENCE of the glow is the indicator, never a hue-vs-hue contrast
        // (design §3's contrast table treats it that way deliberately).
        inPane && "m-[3px] flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border",
        inPane && paneFocused && "border-sky-400 shadow-[0_0_0_1px_rgba(56,189,248,0.35),0_0_14px_rgba(56,189,248,0.12)]",
        inPane && !paneFocused && "border-zinc-800",
      )}
      // Pane visual order follows `paneKeys` (see `paneOrder` prop doc) so the
      // tab strip and the pane body can never cross. Style-only: the DOM order
      // (and so the live xterm node) never moves.
      style={inPane && typeof paneOrder === "number" ? { order: paneOrder } : undefined}
      aria-hidden={!isActive}
      role={inPane ? "tabpanel" : undefined}
      aria-label={inPane ? paneAccessibleName(label, !!paneFocused) : undefined}
      onClick={inPane ? handlePaneClick : undefined}
    >
      {/* Multi-session stage 4 (D2/D3, design §10b): once this tab has been
          popped out, show the placeholder INSTEAD OF the normal
          header/body/input. Both faces stay mounted here — only CSS `hidden`
          toggles which one is visible — because the terminal host div below
          must NEVER unmount: a `poppedOut` early-return used to tear down
          this whole subtree (including the host), orphaning the xterm
          instance the hook keeps alive underneath (buffer intact, socket
          writing invisibly, keyboard handler unreachable) — bring-back had
          nothing to re-attach to (fix/terminal-popout-host-mounted). The
          underlying `useTerminalSession` instance keeps running unaffected
          either way (its socket gets preempted by the relay moments after
          the popped window attaches, exactly like any other 4001 close) —
          this is purely this component's PRESENTATION. The tab strip above
          this component is unaffected (owned by terminal-dock.tsx). */}
      <div className={cn(!poppedOut && "hidden")} aria-hidden={!poppedOut}>
        {/* Sized to its own content, not `--vc-term-dock-h` (card 534d2049
            AC3: "popping it out ... gives the board its full height back").
            The dock ROOT's height is now MEASURED (terminal-dock-inset.ts's
            ResizeObserver), not asserted, so shrinking this placeholder is
            the entire fix — the dock (and the board padding reserved for it)
            shrinks with it, with no further wiring. */}
        <div data-testid="popped-out-placeholder" className="flex items-center gap-3 bg-[#0c0c0e] px-4 py-3">
          <span className="text-lg text-violet-400" aria-hidden="true">
            ⧉
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-violet-400">Popped out</div>
            <p className="truncate text-[11.5px] text-zinc-400">
              Running in another window — close it to bring this back.
            </p>
          </div>
          <Button
            size="xs"
            className="flex-none bg-sky-500 text-sky-950 hover:bg-sky-400"
            onClick={onBringBack}
            aria-label={`Bring back to dock: ${label}`}
          >
            <Undo2 className="h-3.5 w-3.5" /> Bring back to dock
          </Button>
        </div>
      </div>

      <div
        className={cn(poppedOut && "hidden", inPane && "flex min-h-0 flex-1 flex-col")}
        aria-hidden={poppedOut}
      >
        {/* Header: state · identity · controls (safest → most destructive).
            Split view (design §4 "pane header anatomy"): the focus-state chip
            renders FIRST — it's the answer to "where will my keys go?", so it
            sits where scanning starts — followed by the session's own name
            (the SAME string `deriveTabLabel` gave the tab, via this view's
            existing `label` prop; never re-derived, per the design's binding
            note). Header background steps one shade darker on the unfocused
            pane via an explicit token swap (never opacity — Requirements §4).
            Card 1140 (docs/design-terminal-compact-header.html): ONE line at
            every width — no wrapping. Chips left, buttons right; when it runs
            out of room `useHeaderFit` applies the approved shrink steps one at
            a time (grey line → "Not encrypted" icon → button icons → name left
            out in panes → status icon → Read-only icon). The focus chip and
            the agent name never shrink. */}
        <div
          ref={headerRef}
          data-testid="terminal-session-header"
          className={cn(
            "vc-term-hdr flex flex-nowrap items-center gap-1.5 overflow-hidden border-b border-zinc-800 py-2",
            inPane ? "px-2.5" : "px-3",
            inPane && !paneFocused ? "bg-[#101012]" : "bg-[#141417]",
          )}
        >
          {inPane && (
            <>
              <span
                className={cn(
                  "inline-flex flex-none items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-bold leading-[14px] whitespace-nowrap",
                  paneFocused
                    ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
                    : "border-zinc-700 bg-transparent font-semibold text-zinc-400",
                )}
              >
                <span aria-hidden="true">{paneFocused ? "⌨" : "◇"}</span>
                {paneFocusWord(!!paneFocused)}
              </span>
              <span
                data-hdr="name"
                className={cn(
                  "min-w-[72px] max-w-[180px] flex-[0_1_auto] truncate text-[12px]",
                  paneFocused ? "font-semibold text-zinc-100" : "font-normal text-zinc-400",
                )}
                title={label}
              >
                {label}
              </span>
            </>
          )}
          {/* Terminal P2 (E2EE) design §2 — the quiet Phase A chip. Persists
              for as long as THIS session stays unencrypted (mirrors
              `notEncryptedYet`'s own "connected, has a key, bridge hasn't
              confirmed e2ee" definition) — it's gone the moment the bridge
              announces capability, and never reappears once it has (design
              §5's binding call: no permanent lock icon either way). Icon-only
              collapse at narrow widths keeps the status pill from ever being
              pushed out; `title` doubles as the focusable-chip tooltip
              (design §2 behaviour detail — hover/focus, chip is a real
              focusable element via tabIndex). */}
          {notEncryptedYet && (
            <span
              data-hdr="enc"
              className="inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-800/60 px-2 py-1 text-[11px] leading-[14px] font-semibold text-zinc-300 max-sm:px-1.5"
              title={notEncrypted.chipTooltip}
              tabIndex={0}
            >
              <LockOpen className="h-3 w-3" aria-hidden="true" />
              {/* Phones keep today's icon-only chip; the words stay for screen readers. */}
              <span data-hdr-lbl="" className="max-sm:sr-only">
                {e2eeCopy.chip.notE2ee}
              </span>
            </span>
          )}
          <span
            data-hdr="status"
            className={cn(
              "inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold leading-[14px]",
              meta.className,
            )}
            // Terminal P2 (E2EE) design §5 — the positive indicator lives
            // ONLY here, one hover/focus away, never as a permanent chip.
            // Card 1140: otherwise its own words, so the icon-only form (shrink
            // step "status-icon") still says what it means on hover.
            title={view === "connected" && e2eeActive ? e2eeCopy.connected.tooltip : meta.label}
            tabIndex={view === "connected" && e2eeActive ? 0 : undefined}
          >
            <meta.Icon className={cn("h-3 w-3", meta.spin && "animate-spin")} aria-hidden="true" />
            <span data-hdr-lbl="">{meta.label}</span>
          </span>
          {/* Agent chip (Nick, 7 Sep 2026) — every in-browser session names
              its agent here, Claude Code as well as Codex. Consolidated: the
              tab strip's own agent badge was removed (redundant with this
              panel), so this is now the single place the agent is shown. A
              launch-time fact, so it persists through disconnects/reconnects.
              Focusable with a tooltip like the E2EE chip above; text never
              collapses to an icon (no glyph reads "Claude Code"/"Codex" to a
              non-coder). */}
          <span
            className="inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-800/60 px-2 py-1 text-[11px] leading-[14px] font-semibold text-zinc-300"
            title={agentSessionTitle(tabAgent ?? "claude")}
            tabIndex={0}
          >
            {AGENT_LABEL[tabAgent ?? "claude"]}
          </span>
          {/* Auto-accept / "auto mode" is deliberately NOT shown as a header
              chip for in-browser terminals (Nick, 7 Sep 2026): the terminal
              body itself already prints "auto mode on", so a second indicator
              here is redundant. */}
          {readOnly && state.status === "connected" && (
            <span
              data-hdr="ro"
              className="inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-violet-500/55 bg-violet-500/10 px-2 py-1 text-[11px] leading-[14px] font-bold text-violet-300"
              title="Read-only is on: your typing isn't sent"
            >
              <Lock className="h-3 w-3" aria-hidden="true" /> <span data-hdr-lbl="">Read-only</span>
            </span>
          )}
          {/* Card 1140 (Decision 1): cut short with "…" instead of wrapping;
              the full text is its hover text, and it takes keyboard focus so
              that text is reachable without a mouse. First thing to go when
              the strip runs short (under 80px it's hidden). Still hidden on
              phones, as before (hover text doesn't work on a touchscreen). */}
          <span
            data-hdr="grey"
            className="hidden min-w-0 flex-[1_1_0%] truncate rounded-[3px] font-mono text-xs text-zinc-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-400 sm:block"
            title={[ownBoardLabel, sessionCwd, pair ? `session ${pair.sessionId.slice(0, 8)}` : null]
              .filter(Boolean)
              .join(" · ")}
            tabIndex={0}
          >
            {ownBoardLabel}
            {/* Legacy fallback (design item 5): a session with no recorded
                board shows its folder alongside "Board not recorded" so
                there's still SOME way to place it — sessionCwd (the hook's
                own tracked working folder) is the best source of truth for
                that, better than a stale launch payload. */}
            {sessionCwd && <span className="text-zinc-600"> · {sessionCwd}</span>}
            {pair && <span className="text-zinc-600"> · session {pair.sessionId.slice(0, 8)}</span>}
          </span>
          <span className="ml-auto inline-flex flex-none items-center gap-1.5">
            {/* Pop out (D1/D2, design §4 "one new header control, in the old
                header") — left of Read-only/End, per the design's control
                cluster ordering (safest → most destructive). Gated on
                `showStream` like Read-only: popping out only makes sense once
                there's a live/reconnecting stream to move into another window;
                `onPopOut` itself is dock-only (the popped window's own view
                never renders this component with a handler wired). */}
            {/* Split view (design §4): these three controls act WITHOUT
                first moving pane focus — ending or popping out the WATCHING
                pane must not steal the keyboard from the pane the user is
                actually typing in. `stopPropagation` is a no-op outside a
                pane (no `onClick` on the wrapper to reach). */}
            {showStream && onPopOut && (
              <Button
                variant="outline"
                size="xs"
                className="border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
                data-hdr="btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onPopOut();
                }}
                aria-label="Pop this session out into its own window"
                title="Pop out into its own window"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" /> <span data-hdr-lbl="">Pop out</span>
              </Button>
            )}
            {showStream && (
              <Button
                variant="outline"
                size="xs"
                className="border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.setReadOnly((r) => !r);
                }}
                data-hdr="btn"
                aria-pressed={readOnly}
                aria-label={readOnly ? "Read-only is on — click to allow input" : "Switch to read-only"}
                title={readOnly ? "Read-only is on: click to allow typing" : "Read-only: stop your typing reaching the session"}
              >
                {readOnly ? <Lock className="h-3 w-3" aria-hidden="true" /> : <LockOpen className="h-3 w-3" aria-hidden="true" />}
                <span data-hdr-lbl="">{readOnly ? "Read-only · on" : "Read-only"}</span>
              </Button>
            )}
            {showEnd && (
              <Button
                variant="outline"
                size="xs"
                className="border-rose-500/45 bg-transparent text-rose-400 hover:bg-rose-500/10"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.end();
                }}
                data-hdr="btn"
                aria-label="End session"
                title="End session"
              >
                <Power className="h-3 w-3" aria-hidden="true" /> <span data-hdr-lbl="">End</span>
              </Button>
            )}
          </span>
        </div>

        {/* Helper-update nudge (release-gate rework 2a) — non-blocking, dismissible.
            Missing version (every pre-2a helper) OR older than
            MINIMUM_RECOMMENDED_HELPER_VERSION shows this; the session itself is
            never gated on it. */}
        {showHelperNudge && (
          <div className="flex items-center gap-2 border-b border-sky-500/30 bg-sky-500/5 px-3 py-1.5 text-[11px] text-sky-300">
            <Info className="h-3 w-3 shrink-0" />
            <span className="flex-1">
              Update your terminal helper — faster and lighter on the relay.
            </span>
            <HelperUpdateButton onClick={helperUpdate.start} />
            <button
              type="button"
              className="shrink-0 text-sky-400 hover:text-sky-200"
              onClick={() => setDismissedHelperNudge(true)}
              aria-label="Dismiss helper update notice"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {shownLeftOut.map((text) => (
          <div
            key={text}
            role="status"
            className="flex flex-wrap items-center gap-2 border-b border-sky-500/30 bg-sky-500/5 px-3 py-1.5 text-[11px] text-sky-300"
          >
            <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 basis-60">{text}</span>
            <HelperUpdateButton onClick={helperUpdate.start} />
            <button
              type="button"
              className="shrink-0 text-sky-400 hover:text-sky-200"
              onClick={() => setDismissedLeftOut((prev) => [...prev, text])}
              aria-label="Dismiss update notice"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        <HelperUpdateFlowNotice
          phase={helperUpdate.phase}
          confirmSessionCount={helperUpdate.confirmSessionCount}
          onConfirm={helperUpdate.confirm}
          onCancel={helperUpdate.cancel}
        />

        {/* Terminal P2 (E2EE) design §2 — the dismissable sky nudge bar, the
            actionable layer above the persistent header chip. Shown while
            `notEncryptedYet` is true (this session has a key but the bridge
            hasn't confirmed it can encrypt yet — an old helper, or
            negotiation still in flight); dismissing it never removes the
            chip above — the caveat stays visible, the nagging stops (design
            §2's explicit "dismissal scope" behaviour, per-session state like
            `dismissedHelperNudge`). Reuses the EXACT shared "Update now"
            affordance (`HelperUpdateButton` → the confirm/quiesce/download
            flow already wired up for `helperUpdate` below) — the hard rule
            is every update affordance is the same component, never a second
            one invented for this feature. `role="status"` (polite): must
            never steal focus from the terminal mid-keystroke. */}
        {notEncryptedYet && !dismissedE2eeNotice && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 border-b border-l-2 border-sky-500/30 border-l-sky-500 bg-sky-500/5 px-3.5 py-2 text-[11px] text-sky-300"
          >
            <LockOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              {notEncrypted.body}
              <span className="block text-[11px] font-normal text-zinc-500">{notEncrypted.sub}</span>
            </span>
            {notEncrypted.offerUpdate && <HelperUpdateButton onClick={helperUpdate.start} />}
            <button
              type="button"
              className="shrink-0 text-sky-400 hover:text-sky-200"
              onClick={() => setDismissedE2eeNotice(true)}
              aria-label="Dismiss not-encrypted notice"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Session entry chooser — reconnect with no snapshot to restore
            (common foundations F2): never a silently blank screen. Shown
            once there's a stream to sit above; dismissible, per-session. */}
        {showStream && entry.showReconnectedNoHistoryNote && !dismissedReconnectNote && (
          <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-[11px] text-amber-300">
            <Info className="h-3 w-3 shrink-0" />
            <span className="flex-1">
              History from before you reconnected isn&apos;t shown here — it&apos;s still in {AGENT_LABEL[tabAgent ?? "claude"]}&apos;s context.
            </span>
            <button
              type="button"
              className="shrink-0 text-amber-400 hover:text-amber-200"
              onClick={() => setDismissedReconnectNote(true)}
              aria-label="Dismiss reconnect notice"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Terminal body — the xterm host plus a state overlay. The host stays
            mounted under every state so scrollback is frozen + readable on end.
            HEIGHT (card b885ebfd): read from the `--vc-term-dock-h` CSS
            variable the dock sets on its root (user-resizable via the drag
            handle — terminal-dock-resize.tsx); `38vh` is the SSR/first-paint
            fallback. The popped-out placeholder above no longer matches this
            height — it sizes to its own (much shorter) content instead, so
            popping out hands the board back its full height (card 534d2049). */}
        {/* The "next card" bar lives INSIDE this fixed-height box and the
            terminal shrinks to make room for it (Nick, 27 Nov 2026). It used
            to sit below the box, so its pane grew taller than the other split
            pane, which stretched to match and showed a black gap under its
            own input line. xterm refits through its ResizeObserver. */}
        <div className="flex h-[var(--vc-term-dock-h,38vh)] min-h-[160px] flex-col">
        <div className="relative min-h-0 flex-1">
          <div
            ref={containerRef}
            className={cn("h-full w-full px-3 py-2", state.status === "disconnected" && "opacity-45")}
          />
          {!showStream && !endedDetailsShown && (
            <StateOverlay
              view={view}
              state={state}
              pair={pair}
              platform={platform}
              canLaunch={canLaunch}
              takenOver={takenOver}
              canResume={canResume}
              canResumeFromError={canResumeFromError}
              tryAgainResumes={tryAgainResumes}
              offerReconnectLive={offerReconnectLive}
              onReconnectLive={actions.reattachLiveSession}
              pairingTimedOut={pairingTimedOut}
              onConnect={() => void actions.connect({ autoLaunch: true, agent })}
              onConnectSetup={() => void actions.connect({ autoLaunch: true, agent: launchAgent })}
              ended={ended}
              setupScreen={setupScr}
              setupAgent={launchAgent}
              onSetupAction={handleSetupAction}
              onShowEndedDetails={() => setEndedDetailsShownFor(endedSid)}
              onDownloadHelper={helperUpdate.start}
              agent={agent}
              onAgentChange={onAgentChange}
              remoteControlEarlyExit={remoteControlEarlyExit && !poppedOut}
              onRetry={() => {
                // Reconnect-relaunch fix: re-attempt THIS session (a fresh
                // reattach → fresh deep link) instead of minting an unrelated
                // new one — see onRetryReconnect's doc. `pair` is always known
                // by the time a Retry button can render (every view that
                // shows one — timeout-new/returning, or the watchdog's
                // pairingTimedOut — only reaches that state via a status the
                // reducer sets alongside session-created).
                const sid = pair?.sessionId;
                if (sid && onRetryReconnect) onRetryReconnect(sid);
                else void actions.connect({ autoLaunch: true, agent: launchAgent });
              }}
              onLaunchAgain={actions.beginBrowserLaunch}
              onTryAgain={actions.retryLaunch}
              onStopWaiting={actions.stopWaiting}
              onResume={handleResume}
              onCopyBridge={actions.copyBridgeCommand}
              onReconnectTakenOver={() => {
                if (pair) onReconnectTakenOver?.(pair.sessionId);
              }}
              onBrowseSessions={onBrowseSessions}
              onOpenInTerminal={onOpenInTerminal}
              onCapExceeded={onCapExceeded}
              capList={capList}
            />
          )}
          {endedDetailsShown && (
            // Mock 3e: the message shrunk to a one-line grey bar in the
            // reconnecting bar's place, so the terminal lines above it can be
            // read and Start again is still one click away.
            <div
              className="absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-zinc-700 bg-zinc-800/60 px-3 py-2 text-[11px] text-zinc-300"
              data-testid="ended-details-bar"
            >
              <b>{ended.barText}</b>
              <Button
                size="xs"
                className="bg-emerald-500 font-semibold text-emerald-950 hover:bg-emerald-400"
                onClick={actions.beginBrowserLaunch}
              >
                <TerminalIcon className="h-3 w-3" /> Start again
              </Button>
              <button
                type="button"
                className="text-[11px] text-zinc-400 underline hover:text-zinc-200"
                onClick={() => setEndedDetailsShownFor(null)}
              >
                Show the message
              </button>
            </div>
          )}
          {state.status === "connected" && setupAction && (
            <div
              className="absolute inset-x-0 bottom-0 border-t border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-300"
              data-testid="agent-setup-strip"
              role="status"
            >
              <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
              <b>{setupLiveStrip(launchAgent, setupAction, platform.os)}</b>
            </div>
          )}
          {state.status === "disconnected" && (
            <div className="absolute inset-x-0 bottom-0 border-t border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-300">
              <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
              <b>{reconnectCopy(false, platform.os).title}</b> {reconnectCopy(false, platform.os).text}
              <button className="ml-2 underline hover:text-amber-200" onClick={actions.reconnectNow}>
                Reconnect now
              </button>
            </div>
          )}
          {state.status === "connected" && peerDegraded && (
            <div className="absolute inset-x-0 bottom-0 border-t border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-300" role="status">
              <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
              <b>{reconnectCopy(!!longWait, platform.os).title}</b> {reconnectCopy(!!longWait, platform.os).text}
              <button className="ml-2 underline hover:text-amber-200" onClick={actions.reconnectNow}>
                Reconnect now
              </button>
              {reconnectCopy(!!longWait, platform.os).showEndSession && (
                <button className="ml-2 underline hover:text-amber-200" onClick={actions.end}>
                  End session
                </button>
              )}
            </div>
          )}
        </div>

        {/* "Next card" bar (card 7c728159): under the terminal, inside its box, connected tabs only, never in a pop-out. */}
        {!poppedOut && approvalStrip && <div className="flex-none">{approvalStrip}</div>}
        {state.status === "connected" && !poppedOut && offerStrip && <div className="flex-none">{offerStrip}</div>}
        </div>

        {/* Input affordance — read-write bar, or the read-only explanatory note. */}
        {state.status === "connected" && (
          inputEnabled ? (
            <div className="flex items-center gap-2 border-t border-zinc-800 bg-[#141417] px-3 py-2 text-xs text-zinc-500">
              <span className="font-mono text-emerald-400">›</span>
              <span>Click the terminal and type to steer the agent. Enter sends.</span>
            </div>
          ) : (
            <div className="border-t border-zinc-800 bg-violet-500/5 px-3 py-2 text-[11px] text-zinc-400">
              <Lock className="mr-1 inline h-3 w-3 text-violet-300" />
              <b className="text-violet-300">Read-only is on.</b> You&apos;re watching live; keystrokes are frozen.
              <button className="ml-2 underline hover:text-zinc-200" onClick={() => actions.setReadOnly(false)}>
                Allow input
              </button>
            </div>
          )
        )}
      </div>
    </div>
  );
}

export interface StatusMeta {
  label: string;
  Icon: typeof Circle;
  spin?: boolean;
  className: string;
}

// Header pill — icon + text + colour (never colour alone), one per view. Exported
// so the dock can rebuild the IDENTICAL single-session collapsed-bar pill (B5:
// "single session keeps P1's existing copy") from a reported SessionSummary
// without duplicating this table.
export function dockStatusMeta(
  view: DockView,
  errorKind: TerminalConnectionState["errorKind"],
  // Card f4be2981: our own link can be up while the Mac is away. That is NOT
  // "Connected" - show the same "Reconnecting…" label as a dropped link.
  peerDegraded = false,
): StatusMeta {
  if (view === "connected" && peerDegraded) view = "disconnected";
  switch (view) {
    case "connected":
      return { label: "Connected", Icon: CircleDot, className: "border-emerald-500/50 bg-emerald-500/10 text-emerald-400" };
    case "connecting":
    case "connecting-returning":
      return { label: "Connecting…", Icon: Loader2, spin: true, className: "border-amber-500/50 bg-amber-500/10 text-amber-400" };
    case "legacy-waiting":
      return { label: "Waiting to pair", Icon: Loader2, spin: true, className: "border-sky-500/50 bg-sky-500/10 text-sky-400" };
    case "timeout-new":
    case "timeout-returning":
      return { label: FIRST_RUN_COPY.pill.notConnected, Icon: CircleDashed, className: "border-zinc-600 bg-zinc-800/60 text-zinc-300" };
    case "setup":
      return { label: FIRST_RUN_COPY.pill.setup, Icon: Circle, className: "border-zinc-700 bg-zinc-800/60 text-zinc-400" };
    case "ready":
      return { label: FIRST_RUN_COPY.pill.ready, Icon: Circle, className: "border-zinc-700 bg-zinc-800/60 text-zinc-400" };
    case "coming-soon":
      return { label: FIRST_RUN_COPY.pill.comingSoon, Icon: Clock, className: "border-zinc-700 bg-zinc-800/60 text-zinc-400" };
    case "disconnected":
      return { label: "Reconnecting…", Icon: WifiOff, className: "border-zinc-600 bg-zinc-800/60 text-zinc-300" };
    case "session-ended":
      return { label: "Session ended", Icon: Square, className: "border-zinc-600 bg-zinc-800/60 text-zinc-300" };
    // Terminal P2 (E2EE) design §3/§4 — amber family for both, per the
    // decision table: "amber = something needs attention", distinct from the
    // rose "Error" pill used for every other error kind below.
    case "e2ee-required":
      return { label: E2EE_COPY.required.pill, Icon: Shield, className: "border-amber-500/50 bg-amber-500/10 text-amber-400" };
    case "integrity-failed":
      return { label: E2EE_COPY.integrity.pill, Icon: ShieldAlert, className: "border-amber-500/50 bg-amber-500/10 text-amber-400" };
    case "error":
      // Card f33a3621: nothing is broken, the tab is only waiting its turn.
      if (errorKind === "rate-limited") {
        return { label: "Not started", Icon: Clock, className: "border-amber-500/50 bg-amber-500/10 text-amber-400" };
      }
      return { label: errorKind === "owner-mismatch" ? "Owner mismatch" : "Error", Icon: CircleAlert, className: "border-rose-500/55 bg-rose-500/10 text-rose-400" };
    default:
      return { label: "Terminal · off", Icon: Circle, className: "border-zinc-700 bg-zinc-800/60 text-zinc-400" };
  }
}

// Same-owner takeover pill (card cbe60db5, rework 6): the underlying view
// legitimately stays "error"/4001 (that's the mechanism — see
// isSameOwnerPreemptedClose's doc) but a deliberate, successful hand-off to
// another tab is not an error — the rose "Error" pill dockStatusMeta would
// otherwise render for this state contradicts the calm overlay below it.
// Sky/informational, same family + wording as the popped-out window's own
// "Moved to dock" pill (terminal-popout-view.tsx's MOVED_TO_DOCK_META) for
// the analogous same-owner-preemption case.
const TAKEN_OVER_META: StatusMeta = {
  label: "Taken over",
  Icon: Undo2,
  className: "border-sky-500/50 bg-sky-500/10 text-sky-400",
};

// ── per-view centred overlays (icon + text + next step) ───────────────────────
function StateOverlay({
  view,
  state,
  pair,
  platform,
  canLaunch,
  takenOver,
  canResume,
  canResumeFromError,
  tryAgainResumes,
  offerReconnectLive = false,
  onReconnectLive,
  pairingTimedOut,
  onConnect,
  onConnectSetup,
  ended,
  setupScreen: setupScr,
  setupAgent,
  onSetupAction,
  onShowEndedDetails,
  onRetry,
  onLaunchAgain,
  onTryAgain,
  onStopWaiting,
  onResume,
  onCopyBridge,
  onReconnectTakenOver,
  onBrowseSessions,
  onOpenInTerminal,
  onCapExceeded,
  capList,
  onDownloadHelper,
  agent,
  onAgentChange,
  remoteControlEarlyExit = false,
}: {
  view: DockView;
  state: TerminalConnectionState;
  pair: PairInfo | null;
  platform: TerminalPlatform;
  canLaunch: boolean;
  /** Card cbe60db5 rework 6 — see the same-named const in TerminalSessionView. */
  takenOver: boolean;
  /** Card cbe60db5 rework 9 (Bug A) — see the same-named const in TerminalSessionView. */
  canResume: boolean;
  /** Card dccd6c95 (sleep/resume routing) — see the same-named const in TerminalSessionView. */
  canResumeFromError: boolean;
  /** Card 00a803b6: Try again reopens this tab's conversation, so it is the one, main button. */
  tryAgainResumes: boolean;
  /** Card f4be2981 stage 2 — see the same-named const in TerminalSessionView. */
  offerReconnectLive?: boolean;
  onReconnectLive?: () => void;
  /**
   * Card cbe60db5 rework 10 (stuck-pairing watchdog): the hook's
   * legacy-waiting session has sat unpaired for a full RECONNECT_GRACE_MS
   * with no bridge ever attaching. Overrides the open-ended "legacy-waiting"
   * body (NOT the header pill) with the existing TimeoutPanel's "returning"
   * copy — reused as-is rather than resolveDockView's own paired-based
   * new/returning split, since a stuck-pairing recovery is always the
   * "we've seen this Mac before" framing regardless of the `paired` flag's
   * current value.
   */
  pairingTimedOut: boolean;
  /** The Ready panel's Connect (launches the picker's agent). */
  onConnect: () => void;
  /** Card 6b2cb8ac: the Setup panel's Connect (launches the tab's own agent). */
  onConnectSetup: () => void;
  /** Card 6b2cb8ac: what the ended panel says (src/lib/terminal/ended-copy.ts). */
  ended: EndedCopy;
  /** Card 63a60792: the setup screen for this ending (null → the ordinary ended content). */
  setupScreen: SetupScreen | null;
  /** The agent this tab launches (the setup screens name it). */
  setupAgent: LaunchAgent;
  onSetupAction: (id: Exclude<SetupButtonId, "copy-command" | "guide">) => void;
  /** Card 6b2cb8ac: "Show what happened" — swap the message for the one-line bar. */
  onShowEndedDetails: () => void;
  onRetry: () => void;
  onLaunchAgain: () => void;
  /** Card f33a3621: the error panel's Try again. Does the same thing again, unlike `onLaunchAgain`, which is a fresh session. */
  onTryAgain: () => void;
  /** Card f33a3621: stop a rate-limited tab from trying again by itself. */
  onStopWaiting: () => void;
  onResume: () => void;
  onCopyBridge: () => void;
  onReconnectTakenOver: () => void;
  /** See TerminalSessionViewProps' same-named prop. */
  onBrowseSessions?: () => void;
  /** Card #1121: opens Claude in a Terminal window. Shown on screens where the browser session can't start. */
  onOpenInTerminal?: () => void;
  /**
   * Card 695c2c54: opens the dock's "My sessions" panel — the same handler
   * the cap-refusal toast fires. Rendered as a button on the cap-reached
   * pane so the fix is one click away even after the toast has gone.
   */
  onCapExceeded?: () => void;
  /** Card 1142: see TerminalSessionViewProps' same-named prop. */
  capList?: CapListProps | null;
  /** Every download affordance runs the shared stand-down-first flow. */
  onDownloadHelper: () => void;
  /** Codex support (docs/codex-terminal-ux-design.html §1b, implementation slice 2) — see TerminalSessionViewProps' same-named prop. */
  agent?: LaunchAgent;
  onAgentChange?: (agent: LaunchAgent) => void;
  /** Task 5c8969cc (Nick, 10 Oct 2026): show remoteControlEarlyExitHint on
   *  the session-ended panel — a Remote Control launch stopped straight away.
   *  The caller passes false while popped out. */
  remoteControlEarlyExit?: boolean;
}) {
  // Card 51d424f7: "PC" wording on Windows, the Mac's own words everywhere else.
  const copy = firstRunCopyFor(platform.os);
  const e2ee = e2eeCopyFor(platform.os);
  const tryAgainIsMain =
    tryAgainResumes || (state.errorKind === "cap-reached" && !!capList?.roomAvailable && capList.groups.length > 0);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center-safe gap-3 overflow-y-auto bg-[#0c0c0e]/95 px-6 py-6 text-center">
      {view === "coming-soon" && <ComingSoonPanel />}

      {view === "setup" && (
        <SetupPanel
          platform={platform}
          onConnect={onConnectSetup}
          onDownload={onDownloadHelper}
          onOpenInTerminal={onOpenInTerminal}
        />
      )}

      {view === "ready" && (
        <ReadyPanel
          copy={copy}
          onConnect={onConnect}
          onBrowseSessions={onBrowseSessions}
          agent={agent}
          onAgentChange={onAgentChange}
        />
      )}

      {(view === "connecting" || view === "connecting-returning") && (
        <ConnectingPanel copy={copy} returning={view === "connecting-returning"} />
      )}

      {view === "timeout-new" && (
        <TimeoutPanel copy={copy} variant="new" onRetry={onRetry} onDownload={onDownloadHelper} onOpenInTerminal={onOpenInTerminal} />
      )}
      {view === "timeout-returning" && (
        <TimeoutPanel copy={copy} variant="returning" onRetry={onRetry} onDownload={onDownloadHelper} onOpenInTerminal={onOpenInTerminal} />
      )}

      {view === "legacy-waiting" && pairingTimedOut && (
        <TimeoutPanel copy={copy} variant="returning" onRetry={onRetry} onDownload={onDownloadHelper} onOpenInTerminal={onOpenInTerminal} />
      )}

      {view === "legacy-waiting" && !pairingTimedOut && (
        <>
          <Loader2 className="h-7 w-7 animate-spin text-sky-400" />
          <div className="text-base font-semibold text-sky-400">Waiting for your machine to attach</div>
          <p className="max-w-md text-[13px] text-zinc-400">
            The link is up. Start a bridge on your computer for this session to go live.
          </p>
          {pair && (
            <details className="mt-1 w-full max-w-md text-left">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[12px] text-zinc-500 hover:text-zinc-300 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-3 w-3" /> Advanced — pair a remote machine by hand
              </summary>
              <div className="mt-2 flex flex-col items-start gap-1.5 rounded-md border border-zinc-800 bg-[#0a0a0b] px-3 py-2.5">
                <code className="font-mono text-xs tracking-wide text-sky-300">
                  session {pair.sessionId.slice(0, 8)}
                </code>
                <Button
                  variant="outline"
                  size="xs"
                  className="border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
                  onClick={onCopyBridge}
                >
                  <Copy className="h-3 w-3" /> Copy bridge command
                </Button>
                <span className="text-[11px] text-zinc-600">Single-use · expires ~5 min · bound to your account</span>
              </div>
            </details>
          )}
        </>
      )}

      {view === "session-ended" && setupScr && (
        <TerminalAgentSetupPanel
          screen={setupScr}
          agent={setupAgent}
          onAction={onSetupAction}
          canBrowseSessions={!!onBrowseSessions}
        />
      )}

      {view === "session-ended" && !setupScr && (
        <>
          <Square className="h-7 w-7 text-zinc-400" />
          {/* Card 6b2cb8ac: title + message per ending, from the approved
              mock (src/lib/terminal/ended-copy.ts). */}
          <div className="text-base font-semibold text-zinc-300">{ended.title}</div>
          <p className="max-w-md text-[13px] text-zinc-400">
            {ended.body.map((part, i) =>
              part.code !== undefined ? (
                <code
                  key={i}
                  className="break-all rounded border border-zinc-700 bg-zinc-800/80 px-1 font-mono text-[12px] text-zinc-200"
                >
                  {part.code}
                </code>
              ) : (
                <Fragment key={i}>{part.text}</Fragment>
              ),
            )}
          </p>
          {/* Task 5c8969cc (Nick, 10 Oct 2026): a Remote Control launch that
              stopped straight away — likely an old Claude Code whose own
              "unknown option" error is hidden under this panel (live check V3). */}
          {remoteControlEarlyExit && (
            <p className="max-w-md text-[13px] text-zinc-400" data-testid="remote-control-early-exit">
              {remoteControlEarlyExitHint(setupAgent)}
            </p>
          )}
          {/* Card 6b2cb8ac (mock 2b/2c): the agent isn't installed on this Mac. */}
          {ended.installLink && (
            <a
              href={AGENT_INSTALL_GUIDE_URLS[ended.installLink.agent]}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[12px] font-medium text-zinc-300 underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100"
            >
              {ended.installLink.label}
            </a>
          )}
          {/* Card cbe60db5 rework 9 (Bug A): when we know where to resume a
              session that really ran (`canResume`), Resume is the primary
              action and a fresh session the clearly-labelled fallback.
              Card 6b2cb8ac: the old-helper screen (mock 2e) puts the shared
              "Update now" first, because updating is the fix there; every
              other ending gets one "Start again" (renamed from "Launch
              again", decision 7). */}
          {offerReconnectLive && onReconnectLive ? (
            <ReconnectLiveAction onReconnect={onReconnectLive} />
          ) : ended.showUpdate ? (
            <div className="flex flex-wrap justify-center gap-2.5">
              <HelperUpdateButton onClick={onDownloadHelper} className="h-9 px-4 text-sm font-semibold" />
              <Button
                variant="outline"
                className="border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
                onClick={onLaunchAgain}
              >
                <TerminalIcon className="h-4 w-4" /> Start again
              </Button>
              <TerminalBackupBlock copy={copy.backup} onOpen={onOpenInTerminal} />
            </div>
          ) : ended.primary === "resume" && canResume ? (
            <div className="flex flex-wrap justify-center gap-2.5">
              <Button className="bg-emerald-500 text-emerald-950 hover:bg-emerald-400" onClick={onResume}>
                <RefreshCw className="h-4 w-4" /> Resume this conversation
              </Button>
              <Button
                variant="outline"
                className="border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
                onClick={onLaunchAgain}
              >
                <TerminalIcon className="h-4 w-4" /> Start fresh
              </Button>
            </div>
          ) : (
            <Button className="bg-emerald-500 text-emerald-950 hover:bg-emerald-400" onClick={onLaunchAgain}>
              <TerminalIcon className="h-4 w-4" /> Start again
            </Button>
          )}
          {/* Bug cbe60db5-followup-2: tertiary links, never competing with the
              primary action above. "View my other sessions" opens the CHOOSER
              (live + resumable recent). Card 6b2cb8ac: "Show what happened"
              (mock 2d/3) hides this message so the terminal lines under it can
              be read. */}
          {(ended.showDetails || onBrowseSessions) && (
            <div className="flex flex-wrap justify-center gap-x-3.5 gap-y-1">
              {ended.showDetails && (
                <button
                  type="button"
                  className="text-[11px] text-zinc-500 underline hover:text-zinc-300"
                  onClick={onShowEndedDetails}
                >
                  Show what happened
                </button>
              )}
              {onBrowseSessions && (
                <button
                  type="button"
                  className="text-[11px] text-zinc-500 underline hover:text-zinc-300"
                  onClick={onBrowseSessions}
                >
                  View my other sessions
                </button>
              )}
            </div>
          )}
        </>
      )}

      {/* Card cbe60db5 rework 6: a same-owner takeover is a deliberate,
          successful hand-off — not a failed attach — so it gets its own
          calm branch instead of falling into the generic error copy below
          (Nick's field-test item 4: "that's backwards"). */}
      {view === "error" && takenOver && (
        <>
          <Undo2 className="h-7 w-7 text-sky-400" />
          <div className="text-base font-semibold text-sky-400">Taken over</div>
          <p className="max-w-md text-[13px] text-zinc-400">
            This session was taken over in another tab.
          </p>
          <Button className="bg-sky-500 text-sky-950 hover:bg-sky-400" onClick={onReconnectTakenOver}>
            <RefreshCw className="h-3.5 w-3.5" /> Reconnect here
          </Button>
        </>
      )}

      {/* Terminal P2 (E2EE) design §3 — Phase B fail-closed connect state.
          Deliberately the SAME centred in-panel surface as every other
          connect-time state above (never a modal — "a connect failure has no
          live tab to protect"), with the "Update now" action reusing the
          exact shared HelperUpdateButton flow (`onDownloadHelper` is wired to
          the same `helperUpdate.start` every other update affordance in this
          view uses). "Not now" is a pure acknowledgement: nothing was
          minted, nothing to undo — the surrounding dock chrome (collapse,
          tab close, Escape) already gives every real way to leave, per the
          hard-learned "never trap the user" rule this design explicitly
          cites. */}
      {view === "e2ee-required" && (
        <>
          <Shield className="h-7 w-7 text-sky-400" aria-hidden="true" />
          <div className="text-base font-semibold text-zinc-100">{e2ee.required.title}</div>
          <p className="max-w-md text-[13px] text-zinc-400">{e2ee.required.body}</p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <HelperUpdateButton onClick={onDownloadHelper} className="px-4 py-2 text-sm" />
            <Button
              variant="ghost"
              className="text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
              onClick={() => {
                /* Pure acknowledgement — see the comment above this branch. */
              }}
            >
              Not now
            </Button>
          </div>
          <p className="max-w-md text-[11px] text-zinc-500">{e2ee.required.fine}</p>
          <TerminalBackupBlock copy={copy.backup} onOpen={onOpenInTerminal} />
        </>
      )}

      {/* Terminal P2 (E2EE) design §4 — mid-session AEAD verification
          failure. Amber, never rose "Error": the honest first hypothesis is
          a network glitch, not an attack (FR-5's "distinct from ordinary
          errors" expressed as calm, not alarming, copy) — Nick's binding
          decision: this exact wording is used EVERY time, including a
          second consecutive failure; there is no escalated variant.
          "Reconnect" reuses the ordinary reattach path (`onRetry`, same as
          every other reconnect action in this overlay); "Browse sessions"
          is the existing escape hatch. Never auto-reconnects — unlike the
          Wi-Fi-drop banner, this is the one state where the user must
          consciously resume (design §4's explicit "must never do" list). */}
      {view === "integrity-failed" && (
        <>
          <ShieldAlert className="h-7 w-7 text-amber-400" aria-hidden="true" />
          <div className="text-base font-semibold text-amber-400">{e2ee.integrity.title}</div>
          <p className="max-w-md text-[13px] text-zinc-400">{e2ee.integrity.body}</p>
          <div className="flex flex-wrap justify-center gap-2.5">
            <Button className="bg-sky-500 text-sky-950 hover:bg-sky-400" onClick={onRetry}>
              <RefreshCw className="h-3.5 w-3.5" /> Reconnect
            </Button>
            {onBrowseSessions && (
              <Button
                variant="ghost"
                className="text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                onClick={onBrowseSessions}
              >
                Browse sessions
              </Button>
            )}
          </div>
        </>
      )}

      {view === "error" && !takenOver && (
        <>
          {state.errorKind === "rate-limited" ? (
            <Clock className="h-7 w-7 text-amber-400" />
          ) : (
            <CircleAlert className="h-7 w-7 text-rose-400" />
          )}
          <div
            className={cn(
              "text-base font-semibold",
              state.errorKind === "rate-limited" ? "text-amber-400" : "text-rose-400",
            )}
          >
            {errorTitle(state)}
          </div>
          {(() => {
            const showCapList = state.errorKind === "cap-reached" && !!capList && capList.groups.length > 0;
            const message = errorMessage(state);
            return (
              <>
                <p className="max-w-md text-[13px] text-zinc-400">
                  {showCapList ? message.replace(" End one from My sessions.", "") : message}
                </p>
                {state.errorKind === "rate-limited" && <AutoRetryLine retryAt={state.retryAt ?? null} />}
                {showCapList && capList && <CapSessionList capList={capList} />}
                {state.errorKind === "cap-reached" && onCapExceeded && !showCapList && (
                  // Card 695c2c54: the pane's copy names the fix (end a session in
                  // My sessions) — this button IS that fix, same handler as the
                  // cap-refusal toast's action, still here after the toast is gone.
                  <Button
                    size="sm"
                    className="bg-emerald-500 text-sm font-semibold text-emerald-950 hover:bg-emerald-400"
                    onClick={onCapExceeded}
                  >
                    View my sessions
                  </Button>
                )}
              </>
            );
          })()}
          {/* Card dccd6c95 (sleep/resume routing): a generic error ("This
              session is already open elsewhere", a relay hiccup, etc.) used
              to be a dead end. When we still know this tab's own conversation
              and "Try again" would NOT reopen it (`canResumeFromError`), offer
              the SAME Resume machinery and EXACT copy the session-ended panel
              already uses, as the primary action above "Try again". When Try
              again reopens it itself (`tryAgainResumes`), it is the one
              button, in the primary look (card 00a803b6). */}
          {offerReconnectLive && onReconnectLive && <ReconnectLiveAction onReconnect={onReconnectLive} />}
          {canResumeFromError && (
            <Button className="bg-emerald-500 text-sm font-semibold text-emerald-950 hover:bg-emerald-400" onClick={onResume}>
              <RefreshCw className="h-4 w-4" /> Resume this conversation
            </Button>
          )}
          {canLaunch && state.errorKind !== "owner-mismatch" && (
            // Never green on the outline look: its dark-mode background wins, and the dark text can't be read.
            <Button
              variant={tryAgainIsMain ? "default" : "outline"}
              size={tryAgainResumes ? "default" : "sm"}
              className={
                tryAgainIsMain
                  ? "bg-emerald-500 text-sm font-semibold text-emerald-950 hover:bg-emerald-400"
                  : "border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
              }
              onClick={onTryAgain}
            >
              <RotateCw className="h-3.5 w-3.5" /> Try again
            </Button>
          )}
          {state.errorKind === "rate-limited" && state.retryAt != null && (
            <button
              type="button"
              className="text-[11px] text-zinc-500 underline hover:text-zinc-300"
              onClick={onStopWaiting}
            >
              Stop waiting
            </button>
          )}
          {/* Card dccd6c95: the same tertiary escape hatch the ended/
              integrity-failed panels already have — see onBrowseSessions'
              doc on TerminalSessionViewProps. Never shown for the
              "Taken over" branch above (that has its own calm copy) or when
              the caller omits the callback (the pop-out window). Also
              skipped on cap-reached when the dedicated "View my sessions"
              button above is rendering — that button already covers what
              this link promises here, and showing both is redundant. */}
          {state.errorKind === "cap-reached" && onCapExceeded && capList && capList.groups.length > 0 ? (
            <button
              type="button"
              className="text-[11px] text-zinc-500 underline hover:text-zinc-300"
              onClick={onCapExceeded}
            >
              View my sessions
            </button>
          ) : (
            onBrowseSessions &&
            !(state.errorKind === "cap-reached" && onCapExceeded) && (
              <button
                type="button"
                className="text-[11px] text-zinc-500 underline hover:text-zinc-300"
                onClick={onBrowseSessions}
              >
                View my other sessions
              </button>
            )
          )}
          {errorOffersTerminalBackup(state.errorKind) && (
            <TerminalBackupBlock copy={copy.backup} onOpen={onOpenInTerminal} />
          )}
        </>
      )}
    </div>
  );
}

/**
 * Card #1121: which error screens offer "Open Claude Code in a terminal
 * instead". An allow-list: only the failures a Terminal window gets around (the
 * helper or the secure link not coming up). A session limit, another account's
 * session or an already-open session are not fixed by it.
 */
export function errorOffersTerminalBackup(kind: TerminalConnectionState["errorKind"]): boolean {
  return (
    kind === "connect-timeout" ||
    kind === "relay-unreachable" ||
    kind === "session-mint-failed" ||
    kind === "unknown" ||
    kind === null ||
    kind === undefined
  );
}

/** The backup under a screen where the browser session can't start. Renders nothing without a handler. */
function TerminalBackupBlock({
  copy,
  onOpen,
  setup = false,
}: {
  copy: FirstRunCopy["backup"];
  onOpen?: () => void;
  setup?: boolean;
}) {
  if (!onOpen) return null;
  return (
    <div
      className="mt-1 flex w-full max-w-md flex-col items-center gap-1.5 border-t border-zinc-800 pt-3"
      data-testid="terminal-backup"
    >
      <p className="text-[12px] text-zinc-400">{setup ? copy.setupQuestion : copy.question}</p>
      <Button
        variant="outline"
        size="sm"
        className="border-zinc-700 bg-zinc-800/60 text-zinc-200 hover:bg-zinc-700"
        onClick={onOpen}
      >
        <TerminalIcon className="h-3.5 w-3.5" /> {copy.button}
      </Button>
      <p className="text-[11px] text-zinc-500">{copy.fine}</p>
    </div>
  );
}

// ── install-first panels ──────────────────────────────────────────────────────

// Resting screen for a PAIRED Mac sitting idle — reached only after the user
// ended their last session (the dock suppresses the paired auto-connect so an
// explicit End never relaunches a session). Before this existed the idle
// branch fell through to the install wizard below, telling an already-set-up
// Mac to download the helper (Nick, 2026-08-25).
function ReadyPanel({
  copy,
  onConnect,
  onBrowseSessions,
  agent,
  onAgentChange,
}: {
  copy: FirstRunCopy;
  onConnect: () => void;
  onBrowseSessions?: () => void;
  /** Codex support (design §1b) — omitted → the picker doesn't render, byte-identical to before this field existed. */
  agent?: LaunchAgent;
  onAgentChange?: (agent: LaunchAgent) => void;
}) {
  return (
    <div className="flex max-w-md flex-col items-center gap-3" data-testid="ready-panel">
      <p className="text-sm font-semibold text-zinc-100">{copy.ready.title}</p>
      <p className="text-xs text-zinc-400">{copy.ready.body}</p>
      {agent && onAgentChange && (
        <TerminalAgentPicker value={agent} onChange={onAgentChange} label="Run it with" className="w-full" />
      )}
      <button
        type="button"
        onClick={onConnect}
        className="mt-1 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
      >
        {copy.ready.cta}
      </button>
      {onBrowseSessions && (
        <button type="button" onClick={onBrowseSessions} className="text-xs text-zinc-400 underline hover:text-zinc-200">
          {copy.ready.browse}
        </button>
      )}
    </div>
  );
}

// Screen ① — the numbered one-time setup (unpaired). No deep link has fired here.
function SetupPanel({
  platform,
  onConnect,
  onDownload,
  onOpenInTerminal,
}: {
  platform: TerminalPlatform;
  onConnect: () => void;
  onDownload: () => void;
  onOpenInTerminal?: () => void;
}) {
  const copy = firstRunCopyFor(platform.os).setup;
  const alt = platform.altDownload;
  return (
    <div className="flex w-full max-w-lg flex-col text-left">
      <div className="mb-3 text-center">
        <TerminalIcon className="mx-auto h-6 w-6 text-emerald-400" />
        <h4 className="mt-2 text-[17px] font-bold text-zinc-100">{copy.heading}</h4>
        <p className="mt-1 text-[13px] text-zinc-400">{copy.subheading}</p>
        {/* Windows release 1b: some features arrive in 1c (approved plan). */}
        {copy.previewNote && <p className="mt-1 text-[12px] text-zinc-500">{copy.previewNote}</p>}
      </div>

      <SetupStep n={1} title={copy.step1Title}>
        <p className="mb-2.5 text-[12.5px] text-zinc-400">{copy.step1Desc}</p>
        <button
          type="button"
          onClick={onDownload}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-emerald-500 px-4 text-sm font-semibold text-emerald-950 hover:bg-emerald-400"
        >
          <Download className="h-4 w-4" /> {platform.downloadLabel}
        </button>
        {/* We can't reliably tell the chip client-side (see platform.ts), so
            the primary button targets the common one (Apple Silicon on a Mac,
            x64 on Windows) and the rest self-identify via this opt-in link
            rather than being silently auto-detected onto the wrong download. */}
        {alt && (
          <p className="mt-2 text-[12px] text-zinc-500">
            {alt.prompt}{" "}
            <a
              href={alt.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-zinc-300 underline decoration-zinc-600 underline-offset-2 hover:text-zinc-100"
            >
              {alt.label}
            </a>
          </p>
        )}
      </SetupStep>

      <SetupStep n={2} title={copy.step2Title}>
        <p className="text-[12.5px] text-zinc-400">{copy.step2Desc}</p>
        {copy.step2Note && (
          <div
            className="mt-2.5 flex items-start gap-2 rounded-md border border-amber-500/35 bg-amber-500/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200/90"
            data-testid="setup-step2-note"
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              {copy.step2Note.map((run, i) =>
                run.bold ? <b key={i} className="font-semibold text-amber-100">{run.text}</b> : <Fragment key={i}>{run.text}</Fragment>,
              )}
            </span>
          </div>
        )}
      </SetupStep>

      <SetupStep n={3} title={copy.step3Title}>
        <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-500/35 bg-amber-500/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200/90">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <span>{copy.openPrompt}</span>
        </div>
        <Button
          className="min-h-[44px] w-full bg-emerald-500 text-sm font-semibold text-emerald-950 hover:bg-emerald-400"
          onClick={onConnect}
        >
          {copy.connect}
        </Button>
        <p className="mt-2 text-center text-[11.5px] text-zinc-500">{copy.alreadyInstalled}</p>
      </SetupStep>
      <TerminalBackupBlock copy={firstRunCopyFor(platform.os).backup} onOpen={onOpenInTerminal} setup />
    </div>
  );
}

function SetupStep({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3.5 border-t border-zinc-800 py-3.5 first-of-type:border-t-0">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/[0.12] text-[13px] font-bold text-emerald-400">
        {n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 text-sm font-semibold text-zinc-200">{title}</div>
        {children}
      </div>
    </div>
  );
}

// Screen ② — connecting (after Connect, or auto-connect for a returning user).
function ConnectingPanel({ copy: all, returning }: { copy: FirstRunCopy; returning: boolean }) {
  const copy = all.connecting;
  return (
    <>
      <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
      <div className="text-base font-semibold text-amber-400">{copy.heading}</div>
      <p className="max-w-md text-[13px] text-zinc-400">{returning ? copy.returningBody : copy.body}</p>
      <p className="max-w-md text-[12.5px] text-zinc-500">{copy.openNudge}</p>
    </>
  );
}

// Screen ④ — the calm ~8s fallback. `variant` picks the first-timer vs returning copy.
function TimeoutPanel({
  copy: all,
  variant,
  onRetry,
  onDownload,
  onOpenInTerminal,
}: {
  copy: FirstRunCopy;
  variant: "new" | "returning";
  onRetry: () => void;
  onDownload: () => void;
  onOpenInTerminal?: () => void;
}) {
  const copy = variant === "new" ? all.timeoutNew : all.timeoutReturning;
  const secondaryLabel = variant === "new" ? all.timeoutNew.download : all.timeoutReturning.reinstall;
  const footer = variant === "new" ? all.timeoutNew.hint : all.timeoutReturning.reassure;
  return (
    <>
      <CircleDashed className="h-7 w-7 text-sky-400" />
      <div className="text-base font-semibold text-zinc-200">{copy.heading}</div>
      <p className="max-w-md text-[13px] text-zinc-400">{copy.body}</p>
      <div className="flex w-full flex-wrap justify-center gap-2.5">
        <Button
          className="min-h-[44px] bg-sky-500 px-4 text-sm font-semibold text-sky-950 hover:bg-sky-400"
          onClick={onRetry}
        >
          <RotateCw className="h-4 w-4" /> {copy.retry}
        </Button>
        <button type="button" onClick={onDownload} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-zinc-700 bg-zinc-800/60 px-4 text-sm font-semibold text-zinc-200 hover:bg-zinc-700">
          <Download className="h-4 w-4" /> {secondaryLabel}
        </button>
      </div>
      <p className="text-[11.5px] text-zinc-500">{footer}</p>
      <TerminalBackupBlock copy={all.backup} onOpen={onOpenInTerminal} />
    </>
  );
}

// Screen ⑥ — not a Mac or Windows PC (Linux, phones, tablets). No deep link,
// no download (Nick, 24 Nov 2026: the greyed Windows button went in 1b).
function ComingSoonPanel() {
  const copy = FIRST_RUN_COPY.comingSoon;
  return (
    <>
      <Laptop className="h-7 w-7 text-zinc-300" />
      <div className="text-base font-semibold text-zinc-100">{copy.heading}</div>
      <p className="max-w-md text-[13px] text-zinc-400">{copy.body}</p>
    </>
  );
}

/** `/Users/<you>/x` → `~/x` for display (the mock's folder wording). */
function errorTitle(state: TerminalConnectionState): string {
  switch (state.errorKind) {
    case "owner-mismatch":
      return "This bridge belongs to another account";
    case "bad-token":
      return "Couldn't verify this session";
    case "duplicate":
      return "This session is already open elsewhere";
    case "connect-timeout":
    case "relay-unreachable":
      return "Couldn't reach your machine";
    case "session-mint-failed":
      return "Couldn't start a session";
    case "rate-limited":
      return "This session hasn't started yet";
    case "cap-reached":
      // Ghost-sessions fix C: previously a cap refusal (409 cap_exceeded)
      // dispatched the same generic "session-mint-failed" as a network/relay
      // failure, so this pane always said "check your connection" — flatly
      // wrong when the real reason was "you're already running the max".
      return "You're at your session limit";
    default:
      return "Something went wrong";
  }
}

/** Card f33a3621: counts down to a rate-limited tab's next try, or says it has stopped. */
function AutoRetryLine({ retryAt }: { retryAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (retryAt === null) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [retryAt]);
  return <p className="max-w-md text-[13px] text-zinc-400">{autoRetryLine(retryAt, now)}</p>;
}

/** Card 1142: what the limit screen needs to list the running sessions. */
export interface CapListProps {
  groups: HiddenSessionGroup[];
  notOpenHereCount: number;
  /** The active count is now below the limit — Try again becomes the primary button. */
  roomAvailable: boolean;
  onReconnect: (sid: string, ideaId: string) => void;
  /** Ends the session, then refreshes the list. */
  onEnd: (sid: string) => Promise<void>;
}

function CapSessionList({ capList }: { capList: CapListProps }) {
  return (
    <div className="flex w-full max-w-xl flex-col gap-2 text-left">
      {capList.notOpenHereCount > 0 && (
        <p className="text-center text-[12px] font-semibold text-amber-300">
          {capNotOpenHereLine(capList.notOpenHereCount)}
        </p>
      )}
      <div className="max-h-[min(300px,45vh)] overflow-y-auto rounded-md border border-zinc-800 bg-zinc-900/60">
        <TerminalSessionGroups groups={capList.groups} onReconnect={capList.onReconnect} onEnd={capList.onEnd} />
      </div>
      <p className="text-center text-[11px] text-zinc-500">{SESSION_TAKEOVER_LINE}</p>
      {capList.roomAvailable && (
        <p role="status" className="text-center text-[12px] font-semibold text-emerald-400">
          {CAP_ROOM_NOW_LINE}
        </p>
      )}
    </div>
  );
}

function errorMessage(state: TerminalConnectionState): string {
  switch (state.errorKind) {
    case "owner-mismatch":
      return "For safety, a bridge only attaches to the person who launched it. Start your own bridge, or sign in as the owning account.";
    case "bad-token":
      return "The session couldn't be verified. Try again.";
    case "duplicate":
      return "Another browser tab is already attached to this session. Close it, then launch again.";
    case "connect-timeout":
      return "We waited a while but nothing connected. Is the helper running and allowed to open?";
    case "relay-unreachable":
      return "We couldn't set up the secure link. Check your connection, then try again.";
    case "session-mint-failed":
      // Card f33a3621: the connection is only to blame when nothing answered.
      return state.refusalMessage || "The session request didn't go through. Check your connection and try again.";
    case "rate-limited":
      return state.refusalMessage || RATE_LIMIT_MESSAGE;
    case "cap-reached":
      // Reuses the mint route's own copy (session-cap.ts → capRefusalMessage)
      // so the cap number is single-sourced with the server-side enforcement
      // and the toast this same refusal already fires. Card 695c2c54: prefer
      // the cap the refusing route itself reported (state.refusalCap) so the
      // number can never lag a changed TERMINAL_SESSION_CAP.
      // Wording chosen by Nick, 1 Sep 2026 (card 695c2c54 item 3).
      return `${capRefusalMessage(state.refusalCap ?? undefined)} End one from My sessions.`;
    default:
      return "The terminal session didn't start. Try launching again.";
  }
}

/**
 * Card f4be2981 stage 2: the session is still running on the Mac (the
 * server says so), so the one useful action is to get back into it. Same
 * look as the overlay's other Reconnect button.
 */
function ReconnectLiveAction({ onReconnect }: { onReconnect: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2" data-testid="reconnect-live">
      <p className="max-w-md text-[13px] text-zinc-400">This session is still running on your Mac.</p>
      <Button className="bg-sky-500 text-sky-950 hover:bg-sky-400" onClick={onReconnect}>
        <RefreshCw className="h-3.5 w-3.5" /> Reconnect
      </Button>
    </div>
  );
}
