"use client";

// In-app local Claude Code terminal — the PER-SESSION hook (SLICE: multi-session
// stage 1, pure refactor).
//
// Extracted from terminal-dock.tsx (P1, single-session) with NO behaviour change:
// every timer, ref and effect here is the same one that lived in the component,
// just relocated behind a hook boundary so a future multi-session dock (stage 2+)
// can mount one instance of this hook PER TAB. See
// docs/design-terminal-multi-session-popout.html §4: "Each tab owns an independent
// instance of P1's terminalReducer, buffer, heartbeat watchdog and grace-window
// loop."
//
// Owns EVERYTHING one session needs:
//   - the connection state machine (terminalReducer) + install-first gate inputs
//     (platform / paired) + same-machine launch phase
//   - the WebSocket browser leg (mint → open → heartbeat/watchdog → grace-window
//     reattach → teardown)
//   - the xterm.js Terminal instance + fit addon, attached to `containerRef`
//   - resize handling (ResizeObserver + on-expand + on-connected retries)
//   - focus management (first-connect + on-expand)
//   - read-only gating (isInputEnabled)
//   - the vibecodes:// deep-link fire (same-machine auto-launch) + its ~8s timeout
//
// What it deliberately does NOT own (stays with the caller/consumer):
//   - `expanded` (is the dock panel open) — that's dock CHROME, shared by every
//     tab in stage 2, not a per-session concern. Passed in as an option; the hook
//     calls `requestExpand()` at the same points the old component called
//     `setExpanded(true)`.
//   - the launch-bus subscription (`subscribeBrowserLaunch`) — board-level wiring
//     that decides WHICH session a bus event targets. The caller forwards a
//     payload via `actions.launchFromBus`.
//   - all rendering (pills, panels, buttons) — presentational, driven by this
//     hook's return value.
//
// The connection STATE MACHINE + close-code mapping + framing are pure and live in
// src/lib/terminal/connection.ts — UNCHANGED, not touched by this refactor.

import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { usePostHog } from "posthog-js/react";
import { logger } from "@/lib/logger";
import {
  capReachedToastCopy,
  getTerminalSessionCap,
  RATE_LIMIT_MESSAGE,
  DAILY_RELAY_BUDGET_MESSAGE,
  CONVERSATION_LIVE_CODE,
  CONVERSATION_LIVE_MESSAGE,
  CAP_REFUSAL_CODE,
  RATE_LIMIT_CODE,
} from "@/lib/terminal/session-cap";
import { autoRetryDelayMs } from "@/lib/terminal/rate-limit-wait";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon as XFitAddon } from "@xterm/addon-fit";
import {
  CONNECT_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  LINK_SILENT_CHECK_MS,
  LINK_SILENT_PROBE_MS,
  RECONNECT_GRACE_MS,
  supportsLongHold,
  reconnectBackoffMs,
  shouldShowLongWait,
  CLOCK_JUMP_MS,
  RELAUNCH_IF_BRIDGE_SILENT_MS,
  E2EE_CLOSE,
  buildRelayUrl,
  claimConnectGeneration,
  decideReconnectNow,
  decideResize,
  isConnectSuperseded,
  isValidDim,
  planRedrawNudge,
  REDRAW_NUDGE_GAP_MS,
  encodeHeartbeatFrame,
  encodeResizeMessage,
  initialConnectionState,
  isBridgeVersionFrame,
  isBridgeCwdFrame,
  parseBridgeCwdFrame,
  isMsgCountFrame,
  isSessionNamedFrame,
  parseMsgCountFrame,
  isHeartbeatAckFrame,
  isInputEnabled,
  isPeerDegradedFrame,
  isPeerReattachedFrame,
  mapCloseCode,
  parseBridgeVersionFrame,
  parseBridgeVersionHost,
  parseBridgeVersionConv,
  parseBridgeVersionE2ee,
  parseBridgeVersionDropped,
  relayBaseUrl,
  shouldDeclareAfterProbe,
  shouldDeclareLinkSilent,
  terminalReducer,
  type TerminalConnectionState,
  type TerminalStatus,
} from "@/lib/terminal/connection";
import {
  FrameEncryptor,
  FrameDecryptor,
  PtyCryptoError,
  DIRECTION_BRIDGE_TO_BROWSER,
  DIRECTION_BROWSER_TO_BRIDGE,
} from "@/lib/terminal/pty-crypto";
import { decideE2eePolicy, E2EE_NEGOTIATION_GRACE_MS } from "@/lib/terminal/e2ee-policy";
import {
  MAX_LAUNCH_URL_LENGTH,
  buildLaunchDeepLink,
  type SetupAction,
  redactDeepLinkToken,
} from "@/lib/terminal/deep-link";
import { shouldSkipHelperToken } from "@/lib/terminal/helper-row";
import { listRecordedProjectPaths } from "@/actions/launch-path";
import { type BrowserLaunchPayload } from "@/lib/terminal/launch-mode";
import {
  buildBoundedDeepLink,
  buildCompactPromptEssentials,
  formEncodedLength,
  GUIDE_LAUNCH_REFUSAL_MESSAGE,
  resolveAppUrl,
  resolveDefaultLaunchState,
  resolveEffectiveLaunchTarget,
  resolveLaunchCwd,
  type RecordedProjectPath,
} from "@/lib/launch-claude-code";
import {
  type TerminalPlatform,
  readPlatformSignals,
  resolveTerminalPlatform,
} from "@/lib/terminal/platform";
import { isBrowserPaired, markBrowserPaired, resolveFirstRunEntry } from "@/lib/terminal/paired-flag";
import { addMachineIdentity, getMachineIdentities } from "@/lib/terminal/machine-identity";
import {
  copyIsElsewhere,
  helperIsTooOldForAgentExtras,
  olderHelperNotices,
  type LaunchAsks,
} from "@/lib/terminal/helper-extras-notice";
import { type LaunchPhase, nextLaunchPhaseOnTimeout } from "@/lib/terminal/first-run-flow";
import { consumeRecentHelperIdleQuit } from "@/lib/terminal/helper-relaunch-signal";
import {
  restoreScrollback,
  serializeScrollback,
  SCROLLBACK_TRANSFER_CAP_BYTES,
  type TransferredBuffer,
} from "@/lib/terminal/scrollback-transfer";
import {
  saveSessionSnapshot,
  clearSessionSnapshot,
  rememberTabSid,
  markTabSidHeld,
  forgetTabSid,
  SNAPSHOT_SAVE_INTERVAL_MS,
} from "@/lib/terminal/session-snapshot";
import { isTerminalSearchShortcut } from "@/lib/terminal/search-shortcut";
import { matchFocusMoveChord } from "@/lib/terminal/split-view";
import { claudeEffortForLaunch } from "@/lib/terminal/claude-effort";
import { remoteControlForLaunch, shouldShowRemoteControlEarlyExitHint } from "@/lib/terminal/remote-control-mode";
import { recordSessionEvent } from "@/lib/terminal/session-events-client";
import {
  encodeCarryOnRequest,
  isCarryOnStatusFrame,
  parseCarryOnStatusFrame,
  type CarryOnRequest,
  type CarryOnStatusMessage,
} from "@/lib/terminal/carry-on";
import { helperCanCarryOn } from "@/lib/terminal/helper-version";

// How long we wait for the helper to attach after firing the deep link before
// dropping to the calm fallback (~8s, per the approved UX). This is the safety net
// for criterion #8: a custom-scheme link with no handler can't be reliably detected,
// so we always fall through here rather than spin forever.
const HELPER_OPEN_TIMEOUT_MS = 8000;

/** The mint route's 409/429 refusal body shape (stage 3 — see route.ts). */
interface MintErrorBody {
  error?: string;
  code?: string;
  cap?: number;
  /** Card 0301fe8e — set on a `conversation_live` refusal: the live session already running the conversation, and its board. */
  liveSid?: string;
  liveIdeaId?: string;
  /** Card f33a3621: set on a `rate_limited` refusal, how long until the same request would be allowed. */
  retryAfterSeconds?: number;
}

/**
 * Terminal P2 (E2EE): decode the mint response's base64 session key into raw
 * bytes, or null for anything absent/malformed/wrong-length — never throw
 * (an old app response, a network hiccup mangling JSON, or the feature being
 * off server-side are all just "no key", the same graceful Phase A fallback
 * an old bridge that never announces `e2ee` already gets).
 */
function decodeBase64SessionKey(raw: string | undefined): Uint8Array | null {
  if (!raw) return null;
  try {
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Module-scope (not a useCallback) — takes everything it needs as arguments so
 * it never has to be a dependency of `connect`. Shows the SERVER's error copy
 * either way (E1/E2's whole point is that copy lives in one place — session-cap.ts
 * — not duplicated client-side); the only client-side branching is which toast
 * shape and whether a "View my sessions" action + a `terminal_cap_hit` PostHog
 * event go with it.
 */
function reportMintFailure(
  status: number,
  body: MintErrorBody | null,
  posthog: { capture: (event: string, props?: Record<string, unknown>) => void } | undefined,
  onCapExceeded: (() => void) | undefined,
  onConversationLive: ((liveSid: string, liveIdeaId: string) => void) | undefined,
) {
  logger.error("Terminal session mint refused (client)", {
    status,
    code: body?.code,
    error: body?.error,
  });
  if (body?.code === CONVERSATION_LIVE_CODE) {
    // Card 0301fe8e — the server's duplicate-conversation backstop: the
    // conversation this Resume targeted is ALREADY running in one of the
    // user's live sessions. Offer the one action that's actually right —
    // reconnecting to that session — instead of leaving them to hunt for it.
    const { liveSid, liveIdeaId } = body;
    toast.error(body.error || CONVERSATION_LIVE_MESSAGE, {
      action:
        onConversationLive && liveSid && liveIdeaId
          ? { label: "Reconnect", onClick: () => onConversationLive(liveSid, liveIdeaId) }
          : undefined,
    });
    return;
  }
  if (body?.code === CAP_REFUSAL_CODE) {
    const cap = typeof body.cap === "number" ? body.cap : getTerminalSessionCap();
    posthog?.capture("terminal_cap_hit", { cap });
    const copy = capReachedToastCopy(cap);
    toast.error(body.error || copy.title, {
      description: copy.description,
      action: onCapExceeded ? { label: "View my sessions", onClick: () => onCapExceeded() } : undefined,
    });
    return;
  }
  if (body?.code === RATE_LIMIT_CODE) {
    toast.error(body.error || RATE_LIMIT_MESSAGE);
    return;
  }
  if (body?.code === "daily_relay_budget") {
    // MITIGATION 3 — account-wide breaker (relay-budget.ts). Deliberately no
    // "View my sessions" action: unlike the per-user cap, ending a session of
    // your own does nothing to free up account-wide headroom.
    toast.error(body.error || DAILY_RELAY_BUDGET_MESSAGE);
    return;
  }
  toast.error("Couldn't start a terminal session", {
    description: body?.error || `Session request failed (${status})`,
  });
}

/** What identifies the idea/board a session's launches are bootstrapped for. */
export interface TerminalSessionDescriptor {
  ideaId: string;
  ideaTitle: string;
  /**
   * The idea's GitHub URL (or null). Needed so hook-initiated launches — paired
   * auto-connect and Retry, which never pass through the launch button — can
   * build the SAME board-level compact bootstrap prompt the button would
   * (shared resolveDefaultLaunchState + buildCompactPromptEssentials).
   */
  ideaGithubUrl: string | null;
  /**
   * Bug cbe60db5-followup-2 (fallback connect() never resolves a recorded
   * folder): absolute paths the agent recorded for this user + idea, one per
   * machine (idea_project_paths, RLS-scoped to the human) — the SAME data the
   * launch button already threads through resolveEffectiveLaunchTarget
   * (launch-claude-code-button.tsx). Hook-initiated launches (paired
   * auto-connect on open, Retry) never go through the button, so without
   * this `resolveLaunchPromptParts` always passed `undefined` for the
   * recorded-path slot — a session started this way recorded `cwd=null` even
   * when a real folder was on file, so the ended-session overlay's Resume
   * button (which requires a known `cwd` — see terminal-session-view.tsx's
   * `canResume`) never showed. Optional; undefined/empty behaves exactly like
   * before (falls through to "new project" — see resolveDefaultLaunchState).
   */
  recordedProjectPaths?: RecordedProjectPath[];
}

export interface UseTerminalSessionOptions {
  /** Hook-level on/off; callers pass true. Effects no-op when false. */
  enabled: boolean;
  /**
   * Is THIS instance's terminal currently visible? P1 (one hook): the dock
   * panel's own open/closed state. Multi-session stage 2 (one hook per tab): the
   * dock panel open AND this tab the active one — a background tab must never
   * resize/refit or steal focus just because the dock is open on a DIFFERENT
   * tab. Passing `dockExpanded && isActiveTab` here is what scopes those
   * dock-wide P1 effects (resize-on-expand, focus-on-connect-or-expand, and —
   * see `autoConnectWhenExpanded` below — the paired auto-connect gate) to the
   * one tab actually on screen; switching tabs re-fires them for the newly
   * active one exactly like re-expanding the P1 dock did.
   */
  expanded: boolean;
  /**
   * Called at the same points the old component called `setExpanded(true)` —
   * opening/reopening a session should bring the (shared) dock panel into view.
   * `expanded` itself stays owned by the caller (dock chrome, not per-session).
   */
  requestExpand: () => void;
  /**
   * Gates the "paired browser auto-connects when the panel opens while idle"
   * effect (install-first criterion #6). Default true — unchanged P1 behaviour
   * for a lone/pristine instance. Multi-session stage 2 sets this to `false` for
   * every tab it creates via an EXPLICIT launch (task menu, toolbar, "+"): those
   * tabs mount with `expanded` already true (the dock is already open) and
   * deliver their own launch via `actions.launchFromBus` / `beginBrowserLaunch`
   * in the same tick — without this flag, THIS effect would independently see
   * "expanded, idle, paired" on that same mount and fire a SECOND, redundant
   * `connect()`, minting and immediately orphaning an extra relay session. Only
   * the board's one always-mounted pristine slot (never yet launched) needs this
   * ambient auto-connect, so the dock only ever passes `false` for tabs it mints
   * explicitly.
   */
  autoConnectWhenExpanded?: boolean;
  /**
   * Multi-session stage 3 (C1/C4): this tab's task identity, when the launch
   * was task-scoped — forwarded on mint so the `terminal_sessions` registry
   * row (and, from it, "My sessions") can show a task label instead of just
   * the idea. Undefined for a board-level launch.
   */
  taskId?: string;
  taskTitle?: string;
  /**
   * Terminal sessions need names that stick (card 3bf262ac): this tab's own
   * user-set name, if it has one — forwarded on mint the same way
   * `taskId`/`taskTitle` are, so a renamed row's name rides a fresh mint
   * (resume) instead of being lost. Undefined for every launch that isn't
   * reviving a renamed row.
   */
  displayName?: string;
  /** The name the session gave itself (card e90cd22f), carried by a resume the same way. */
  autoName?: string;
  /** The Mac app says this session has just named itself: time to re-read the names. */
  onSessionNamed?: () => void;
  /**
   * Called when a mint is refused for having hit the cap (E1) — the caller
   * (the dock) opens/points at the "My sessions" panel, the ONE place a
   * blocked user can see and end what's counting against them (design §7b).
   * Optional: a hook instance the dock doesn't wire this for just shows the
   * toast with no action button.
   */
  onCapExceeded?: () => void;
  /**
   * Card 0301fe8e: called when a mint is refused because the conversation a
   * Resume targeted is already running in one of this user's live sessions
   * (`conversation_live`). The dock reconnects to that session — in place on
   * this board, or via `?reconnect=<sid>` on its own. Optional, like
   * `onCapExceeded`: unwired, the toast simply has no Reconnect action.
   */
  onConversationLive?: (liveSid: string, liveIdeaId: string) => void;
  /**
   * Multi-session stage 4 (D1/D2): attach directly to an ALREADY-MINTED
   * session's browser leg — no mint, no first-run/launch flow. Set by the
   * popped-out window (terminal-popout-view.tsx) once its hand-off payload
   * arrives over the same-origin BroadcastChannel (see
   * src/lib/terminal/popout-channel.ts) — this is exactly what a fresh
   * `/terminal/popout` document needs, since it never launched anything
   * itself and has no prior `pair`. Attaching with the SAME OWNER is what
   * PREEMPTS whichever OTHER browser leg is currently attached at the relay
   * — the existing 4001 "preempted" close (D1/F2); an expired token is fine,
   * the relay waives expiry for a same-owner reattach to a live session
   * (mirrors the grace-window reconnect's own waiver, fix/terminal-expired-reattach).
   *
   * Identity is keyed on `sessionId`: changing it (a NEW transferred pair)
   * re-attaches; the SAME object/value on a later render is a no-op (callers
   * don't need to memoize beyond keeping the sessionId stable).
   */
  attachExisting?: AttachExistingPair | null;
  /**
   * Split view (task df7a0134, design §9 "one keyboard owner, enforced not
   * implied"): with two panes visible at once, `expanded` alone can no
   * longer mean "this is the one instance that should grab the keyboard" —
   * BOTH panes are visible (and so both need the resize/refit effects below,
   * which stay keyed on `expanded`), but only ONE may steal focus. Defaults
   * to `true` — every existing single-pane caller (tabbed mode, the
   * pop-out window) is unaffected, since there `expanded` already implied
   * "the one visible instance". The dock passes `false` for the pane that
   * ISN'T the split's `focusedPaneKey`; that pane still refits on every
   * geometry change, it just never calls `termRef.current?.focus()`.
   */
  grabFocus?: boolean;
  /**
   * Split view drag-to-dock (design §6.1, Design Review required change 2):
   * while `.current` is true, Escape is swallowed from reaching the PTY —
   * see `dragActiveRef`'s doc on TerminalSessionViewProps for why this is a
   * ref (read fresh inside the xterm custom-key handler below) rather than a
   * prop this hook would need to re-subscribe effects on.
   */
  dragActiveRef?: { current: boolean };
  /**
   * Split-view focus-sync defect fix (task df7a0134, QA rework): fires
   * `true`/`false` whenever xterm's own hidden input textarea — the actual
   * keystroke target — genuinely gains or loses DOM focus, via a native
   * focus/blur listener attached directly to it (see the xterm-init effect
   * below). `grabFocus` above only covers focus THIS hook explicitly grabs
   * (a click, the chord, a forced toggle/dock); it says nothing about focus
   * arriving some OTHER way — native Tab order in particular, since xterm
   * unconditionally sets `textarea.tabIndex = 0`. The caller (terminal-dock.tsx,
   * via TerminalSessionView) routes this through the SAME movePaneFocus path
   * a click already uses, so the split "Typing here"/"Watching" indicator can
   * never diverge from where the keyboard actually is, no matter how focus
   * got there. Omitted outside split view (paneFocused undefined) — no-op.
   */
  onKeyboardFocusChange?: (focused: boolean) => void;
  /**
   * Launch-link size fix (board task d40ce211): the caller's last-known
   * helper-status check (`/api/terminal/helper/status` — see
   * terminal-dock.tsx's `helperStatus` state), paired with when it was
   * fetched. Fed straight to `shouldSkipHelperToken`
   * (src/lib/terminal/helper-row.ts) at fire time to decide whether THIS
   * launch can omit the `helperToken` param — recently-confirmed-connected
   * only; `null`/stale/disconnected always sends it, unchanged from before
   * this option existed. Read fresh via a ref inside `fireLaunchDeepLink` (a
   * stable callback), same idiom as `onKeyboardFocusChange` above. Omitted
   * (undefined/null) is always safe — it's exactly today's behaviour.
   */
  lastHelperStatus?: { connected: boolean; checkedAt: number } | null;
}

/** The minimum a popped-out window needs to attach to an existing session — see `attachExisting` above. */
export interface AttachExistingPair {
  sessionId: string;
  browserToken: string;
  /**
   * Scrollback transfer (card 35cffc10, Flow A): the dock's serialized
   * buffer at the moment of pop-out, restored into this window's terminal
   * AFTER it opens but BEFORE the socket attaches — so handed-over history
   * sits above the live stream with nothing interleaved. `null`/absent
   * covers deploy skew (an old dock never sent one) and the case where the
   * dock had nothing to serialize yet — the terminal just starts empty,
   * today's pre-this-card behaviour.
   */
  initialBuffer?: TransferredBuffer | null;
  /**
   * Bug cbe60db5-followup: the registry's own record of the folder/
   * conversation this session was running, forwarded by the reattach route
   * (`/api/terminal/session/reattach`) for reload-reattach / instant-
   * continue / chooser-Reconnect. `attachToExisting` seeds `sessionCwd`/
   * `claudeSessionId` from these — mirroring exactly what `connect()` seeds
   * from `resolveLaunchPromptParts()` — so a session that later ends for a
   * non-user reason can still offer "Resume this conversation" (`canResume`
   * in terminal-session-view.tsx requires `sessionCwd`). Undefined/null for
   * a popped-out window's hand-off (terminal-popout-view.tsx never carries
   * these — the pop-out channel doesn't transfer them) or a pre-this-fix
   * reattach response — falls back to the pre-existing null/no-resume
   * behaviour, same as any other missing optional field here.
   */
  cwd?: string | null;
  claudeSessionId?: string | null;
  /**
   * The program this session runs. A relaunch, and a later "Start again" on the
   * same tab, must open this one and never fall back to Claude.
   */
  agent?: "claude" | "codex" | "antigravity";
  /**
   * Reconnect-relaunch fix: the reattach route (`/api/terminal/session/
   * reattach`) now mints a fresh BRIDGE token alongside the browser token it
   * always minted — the credential `fireLaunchDeepLink` needs to relaunch the
   * local helper. Without this, Reconnect opened a browser leg and then
   * waited passively forever: the local helper auto-quits when idle, and
   * nothing ever told it to come back. `attachToExisting` fires the deep
   * link when this is present, exactly like `connect({autoLaunch:true})`
   * does for a fresh mint. Absent for a popped-out window's hand-off
   * (terminal-popout-view.tsx never carries it — the bridge is already
   * attached elsewhere, nothing to relaunch) or a pre-this-fix reattach
   * response — attachToExisting simply doesn't fire a deep link then, same
   * as today's behaviour.
   */
  bridgeToken?: string;
  /**
   * The matching HELPER-role token (card cc74a067) — rides the SAME deep
   * link as `bridgeToken` so the same click also (re)establishes the
   * helper's standing control connection. See `bridgeToken`'s doc; optional
   * for the same reasons.
   */
  helperToken?: string;
  /**
   * Terminal P2 (E2EE): the reattach route now returns the session's key too
   * (any of the owner's authenticated tabs/devices can decrypt a live
   * session, not just the one that minted it) — base64 256-bit, browser-side
   * only, same shape as the mint response's `sessionKey`. Absent for a
   * popped-out window's hand-off (that channel doesn't transfer key
   * material — the pop-out inherits an already-attached socket, not a fresh
   * reattach) or a session that predates this feature / has already ended.
   */
  sessionKey?: string;
  /**
   * Task 5c8969cc: from the reattach route — the user's current Remote
   * Control preference, carried into the resume-shaped relaunch. Absent for a
   * popped-out window's hand-off (nothing to relaunch) and when off.
   */
  remoteControl?: boolean;
  /**
   * Task 18a37612: from the reattach route — the resolved Claude starting
   * effort (user's level, else the site default), carried into the
   * resume-shaped relaunch. Absent when none resolves, for Codex, and for a
   * popped-out window's hand-off.
   */
  effort?: string;
}

export interface PairInfo {
  sessionId: string;
  /**
   * Pop-out fix (2 Sep 2026): the session's base64 E2EE key, retained
   * alongside the browser token so the dock can hand it to a popped-out
   * window (whose attach is a FRESH socket and needs the key just like a
   * reattach). Undefined when the session has none.
   */
  sessionKey?: string;
  /**
   * Undefined for a session this window ATTACHED to (attachExisting) rather
   * than minted — a popped-out window never received the bridge token (it
   * isn't part of the pop-out payload; only the browser leg's credentials
   * cross the hand-off channel), so it can't offer "copy bridge command"
   * (that advanced panel only ever renders for the legacy-waiting view, which
   * an attached window has no path into a launch that would need it).
   */
  bridgeToken?: string;
  // Retained so a TRANSIENT drop can REATTACH to the SAME sid with no re-mint
  // (grace-window reconnect). `browserToken` re-opens the browser leg. Reattach is
  // bounded purely by RECONNECT_GRACE_MS — the relay waives token expiry for a
  // same-owner reattach to a live session (fix/terminal-expired-reattach), so no
  // client-side expiry gate exists here.
  browserToken: string;
}

/** Pause between a typed line and its Enter (matches the bridge's paste settle time). */
const TYPE_LINE_ENTER_DELAY_MS = 150;

interface ConnectOptions {
  autoLaunch?: boolean;
  agent?: "claude" | "codex" | "antigravity";
  setup?: SetupAction;
}

/** The server answered but gave no reason (a gateway error page, say). */
const SESSION_REFUSED_MESSAGE = "VibeCodes couldn't start the session just now. Try again in a moment.";

/** A conversation to reopen. No `resumeId` means the last one in `cwd`. */
export interface ReopenTarget {
  resumeId: string | null;
  cwd: string | null;
}

export interface TerminalSessionActions {
  /** Mint a session and open the browser leg; autoLaunch fires the vibecodes:// deep link. */
  connect: (options?: ConnectOptions) => Promise<void>;
  /**
   * Card 63a60792 (in-app setup): start a short setup session in this tab (the
   * helper runs only the agent's own installer or sign-in), reusing the tab the
   * way "Start again" does. Always fires the launch link: the user already has a
   * paired helper, or setup would not have been offered.
   */
  beginSetup: (action: SetupAction, agent: "claude" | "codex" | "antigravity") => void;
  /**
   * Install-first entry gate. This is the ONE place a browser "open" is turned into
   * either a setup panel, a coming-soon panel, or an auto-connect — the deep link is
   * never fired for an unpaired browser here (criterion #2).
   */
  beginBrowserLaunch: () => void;
  /**
   * Record the launch-bus payload (the launch button's resolved compact prompt) for
   * THIS session, then run the install-first gate. Keeping the mint in ONE place
   * means the session — and its bridge token — is never created twice.
   */
  launchFromBus: (payload: BrowserLaunchPayload | null) => void;
  /**
   * Card f33a3621: the error panel's "Try again". A tab that has a conversation,
   * whether it was bringing one back or its own session got going, asks for the
   * latest one with the program it ran. A start that never got going is sent
   * again as it was, task included.
   */
  retryLaunch: () => void;
  /**
   * Card 00a803b6: what "Try again" would reopen right now, or null when it
   * would start something new. The error panel drops "Resume this conversation"
   * when both would open the same one.
   */
  tryAgainReopens: () => ReopenTarget | null;
  /** Card f33a3621: stop a rate-limited tab from trying again by itself. */
  stopWaiting: () => void;
  /** Force an immediate reattach attempt (skip the backoff wait), or a fresh launch if the grace window is spent. */
  reconnectNow: () => void;
  /**
   * Card f4be2981 stage 2: the server says this tab's session is still
   * running, so get back into it in THIS tab (fresh passes from the server,
   * a new Mac connection only if the old one stays silent). Never mints.
   */
  reattachLiveSession: () => void;
  /** User-initiated end. */
  end: () => void;
  setReadOnly: (value: boolean | ((prev: boolean) => boolean)) => void;
  /**
   * Task d3de150c — exposed ONLY so the popped-out window can seed its own
   * `useTerminalSession` instance's `autoAccept` from the pop-out payload on
   * mount (mirrors `setReadOnly`'s use in terminal-popout-view.tsx exactly).
   * Not wired to any button — there is no live toggle for this value.
   */
  setAutoAccept: (value: boolean) => void;
  copyBridgeCommand: () => void;
  /**
   * Force a refit + resize-frame send + focus, for a reveal that un-hides
   * the host WITHOUT `expanded` itself changing — e.g. the caller's own
   * `poppedOut` prop flipping false on bring-back (fix/terminal-popout-host-
   * mounted). The container was `display:none` (0-size) the whole time it
   * was hidden that way, so the `expanded`-keyed resize/focus effects above
   * never re-fire for it; this is the same recovery those effects already do
   * on a dock re-expand, just triggered on demand instead of by `expanded`.
   * Split view: pass `{ focus: false }` for a pane the caller does NOT want
   * to steal the keyboard for (the unfocused pane in a 2-up layout) — the
   * refit still happens either way. Omitted/`{}` keeps the original
   * always-focus behaviour every pre-existing caller relies on.
   */
  refreshView: (opts?: { focus?: boolean }) => void;
  /**
   * Card 688: type one line into this session and press Enter, exactly as if
   * the user had typed it (same gate and same encrypted path as the keys the
   * user types). Returns false, and sends nothing, when the tab is not
   * connected or is read-only. Callers pass ONLY fixed sentences (see
   * approval-copy.ts): never text taken from a card or any board field.
   */
  typeLine: (text: string) => boolean;
  /**
   * Card 1145: ask the Mac app to carry the session on (or redo, or cancel a
   * held request) by itself. ONE whole binary frame in a private envelope; the
   * Mac app builds the sentence from the card number, so the page can never send
   * text. Returns false, sending nothing, when the tab is not connected, is
   * read-only, or the Mac app is older than `CARRY_ON_MIN_HELPER_VERSION`.
   */
  sendCarryOn: (req: CarryOnRequest) => boolean;
  /**
   * Scrollback transfer (card 35cffc10, design §7): serialize THIS
   * session's live terminal right now, capped at 1 MiB — the dock calls this
   * fresh inside its pop-out payload builder on every send (including
   * retries), and the popped window calls it to answer `bring-back-request`
   * / its own `pagehide`. `null` before the xterm instance has mounted
   * (nothing to serialize yet) — never throws otherwise
   * (serializeScrollback's own contract).
   */
  serializeNow: () => TransferredBuffer | null;
  /**
   * Restore a previously-serialized buffer into THIS session's live
   * terminal (full reset first — see restoreScrollback's doc). Used by the
   * dock on both bring-back paths (Flow B's reply, Flow C's stash) to
   * replace its hidden terminal's history with the popped window's more
   * complete copy (D1). A no-op if the xterm instance hasn't mounted yet.
   */
  restoreBuffer: (buffer: TransferredBuffer) => void;
}

export interface UseTerminalSessionResult {
  /** The program this tab last ran; null until it has run one. */
  sessionAgent?: "claude" | "codex" | "antigravity" | null;
  /** Full connection state machine snapshot (status, sessionId, errorKind, endedReason, closeCode). */
  state: TerminalConnectionState;
  /** Same-machine auto-launch phase: "idle" | "opening" | "helper-timeout". */
  launchPhase: LaunchPhase;
  /** Grace-window "peer dropped, we're holding" hint. */
  peerDegraded: boolean;
  /** Card f4be2981: the Mac has been missing more than 3 minutes while our own link is up. */
  longWait?: boolean;
  /**
   * The bridge's announced helper version (release-gate rework 2a), or null
   * before one arrives — includes every pre-2a helper, which never announces
   * one at all. Feed this to `shouldShowHelperUpdateNudge` (src/lib/terminal/
   * helper-version.ts) to decide whether to show the update notice.
   */
  helperVersion: string | null;
  /** Card ea6519ad: what an older helper app left out of this launch, one line each. */
  leftOutNotices?: string[];
  /**
   * Terminal P2 (E2EE) — Phase A "not encrypted yet" signal (design doc,
   * Nick's binding decision 1: no persistent lock icon — this is the ONLY
   * E2EE indicator, and it's non-blocking). True only while connected, this
   * session has a key, and the bridge hasn't (yet, or ever — an old helper)
   * confirmed it can encrypt.
   */
  notEncryptedYet: boolean;
  /**
   * Terminal P2 (E2EE) design §5 — the positive counterpart to
   * `notEncryptedYet`, for the Connected pill's tooltip only (never a header
   * badge — see that field's own doc for the binding "no persistent chip"
   * decision).
   */
  e2eeActive: boolean;
  /** The minted session's ids/tokens (null before mint / after end). */
  pair: PairInfo | null;
  /**
   * Card cbe60db5 rework 9 (Bug A): the folder this tab's current/just-ended
   * session launched into. See the `sessionCwd` state doc above for the full
   * lifecycle — unlike `pair`, this is never cleared on session-ended, so the
   * session-ended overlay's "Resume this conversation" action can read it.
   */
  cwd: string | null;
  /** Card 8d85be83: messages from other sessions that have reached this session (a count only; 0 before any). */
  messagesReached?: number;
  /** Card 1145: the Mac app's last report per carry-on request ("<step>@<round>"), cleared on each socket open. */
  carryOnStatus?: Record<string, CarryOnStatusMessage>;
  /** Card 1145: bumps on every socket open (a request sent on an older connection must be sent again). */
  carryOnEpoch?: number;
  /** Card 1145: the Mac app can be asked to carry on by itself (new enough, tab not read-only). */
  canCarryOn?: boolean;
  /**
   * Card cbe60db5 rework 9 (Bug A): the id of the claude conversation this
   * tab's current/just-ended session is running, once known. See the
   * `claudeSessionId` state doc above. Null → the session-ended overlay's
   * Resume falls back to the legacy `--continue` resume (or hides Resume
   * entirely if `cwd` is also unknown), exactly like the chooser's Resume.
   */
  claudeSessionId: string | null;
  readOnly: boolean;
  /**
   * Task d3de150c ("Terminal mode" auto-accept toggle) — true for the
   * session's WHOLE life once a fresh launch carried
   * `permissionMode: "auto"`. See the `autoAccept` state's own doc
   * comment above for the fresh-launch-only / reset-per-attempt contract.
   */
  autoAccept: boolean;
  /**
   * Task 5c8969cc (Nick, 10 Oct 2026): the session ended by itself
   * ("remote") within REMOTE_CONTROL_EARLY_EXIT_MS of its first output, and
   * its launch asked for Remote Control — the ended panel shows one line
   * suggesting `claude update` or turning the setting off.
   */
  remoteControlEarlyExit: boolean;
  /** Card 63a60792: the setup action this tab's current session runs, or null for an ordinary launch. */
  setupAction?: SetupAction | null;
  /** isInputEnabled(state, readOnly) — convenience, the same predicate xterm's onData gates on. */
  inputEnabled: boolean;
  /** Install-first gate inputs, corrected client-side on mount (SSR default: unsupported/unpaired). */
  platform: TerminalPlatform;
  paired: boolean;
  /** True once the xterm instance is mounted into containerRef and ready to attach. */
  xtermReady: boolean;
  /** Attach this to the DOM node that should host the xterm viewport. */
  containerRef: RefObject<HTMLDivElement | null>;
  /**
   * Card cbe60db5 (2026-08-14 incident): true once the stuck-pairing
   * watchdog has fired — the session sat on "waiting-to-pair" with an
   * idle launchPhase (the "legacy-waiting" view) for a full
   * RECONNECT_GRACE_MS with no bridge ever attaching, and this wasn't the
   * one legitimate indefinite-wait case (a manual `connect({autoLaunch:
   * false})`). The consumer should surface the existing TimeoutPanel's
   * "returning" variant instead of the open-ended legacy-waiting panel,
   * with Retry wired to `actions.connect({ autoLaunch: true })`. Resets to
   * false the instant the stuck condition clears (fresh connect/attach,
   * data arrives, an error/end supersedes it, …).
   */
  pairingTimedOut: boolean;
  actions: TerminalSessionActions;
}

/**
 * Whether the fired link's `prompt=` param still carries the FULL work step
 * (`essentials.work`) — decoded exactly as the helper/bridge decode it
 * (URLSearchParams: `+` → space). Used by fireLaunchDeepLink to decide whether
 * dropping the optional helperToken would rescue the work step (Nick, 3 Sep
 * 2026). A caller with no `work` breakdown can't be checked → true.
 */
function promptCarriesWorkStep(url: string, work: string | undefined): boolean {
  if (work === undefined) return true;
  try {
    const prompt = new URL(url).searchParams.get("prompt") ?? "";
    return prompt.includes(work);
  } catch {
    return false;
  }
}

/**
 * On a phone (under 768px) the open team chat covers the terminal, so the terminal must not
 * grab the keyboard from the chat's message box. Read fresh at the moment of the grab so
 * nothing re-renders.
 */
export function teamChatCoversTerminal(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.innerWidth < 768 &&
    document.documentElement.style.getPropertyValue("--vc-chat-inset") !== ""
  );
}

export function useTerminalSession(
  descriptor: TerminalSessionDescriptor,
  options: UseTerminalSessionOptions,
): UseTerminalSessionResult {
  const { ideaId, ideaTitle, ideaGithubUrl, recordedProjectPaths } = descriptor;
  const {
    enabled,
    expanded,
    requestExpand,
    autoConnectWhenExpanded = true,
    taskId,
    taskTitle,
    displayName,
    autoName,
    onSessionNamed,
    onCapExceeded,
    onConversationLive,
    attachExisting = null,
    grabFocus = true,
    dragActiveRef,
    onKeyboardFocusChange,
    lastHelperStatus = null,
  } = options;
  const posthog = usePostHog();
  const posthogRef = useRef(posthog);
  const onCapExceededRef = useRef(onCapExceeded);
  // Refs, so a new name never changes the identity of the launch callbacks.
  const autoNameRef = useRef(autoName);
  const onSessionNamedRef = useRef(onSessionNamed);
  const onConversationLiveRef = useRef(onConversationLive);
  posthogRef.current = posthog;
  onCapExceededRef.current = onCapExceeded;
  autoNameRef.current = autoName;
  onSessionNamedRef.current = onSessionNamed;
  onConversationLiveRef.current = onConversationLive;
  // Split-view focus-sync defect fix: read fresh inside the stable
  // focus/blur listeners the xterm-init effect attaches below, so a new
  // `onKeyboardFocusChange` identity every render never forces that
  // mount-once effect to re-run (same idiom as `posthogRef` above).
  const onKeyboardFocusChangeRef = useRef(onKeyboardFocusChange);
  onKeyboardFocusChangeRef.current = onKeyboardFocusChange;
  // Launch-link size fix (board task d40ce211): read fresh inside the stable
  // `fireLaunchDeepLink` callback below, same idiom as the ref above.
  const lastHelperStatusRef = useRef(lastHelperStatus);
  lastHelperStatusRef.current = lastHelperStatus;

  const [state, dispatch] = useReducer(terminalReducer, initialConnectionState);
  const [readOnly, setReadOnly] = useState(false);
  /**
   * Task d3de150c ("Terminal mode" auto-accept toggle) — true for the whole
   * life of THIS tab's session once a fresh mint's response carried
   * `permissionMode: "auto"` (set in connect() below). Unlike
   * `readOnly`, there is no user-facing toggle for this — it is a launch-
   * time FACT, not a live control (Shift+Tab inside the terminal is the
   * live control, and the app has no way to observe that — see the design
   * doc's "honesty limits" section). Reset to false at the top of every
   * connect() attempt so a later fresh launch on the SAME tab that didn't
   * carry the flag doesn't keep showing a stale badge; a reattach
   * (attachExisting) never touches this — see that branch's own doc.
   */
  const [autoAccept, setAutoAccept] = useState(false);
  /**
   * Task 5c8969cc (Nick, 10 Oct 2026): the launch this tab last fired asked
   * for Remote Control — set when its link actually opens, with the time of
   * the agent's first PTY output. Feeds `remoteControlEarlyExit`, the one-line
   * hint on the "Session ended" panel when such a launch stops straight away
   * (live check V3: an old agent's "unknown option" error is hidden
   * under the ended overlay). Reset by connect() and attachToExisting.
   */
  const rcLaunchRef = useRef<{ sessionId: string; firstOutputAt: number | null } | null>(null);
  // Card 63a60792 (in-app setup): the setup action of the session being started
  // or running in this tab. Read by connect() (the mint) and fireLaunchDeepLink
  // (the link); reset on every connect(), so only beginSetup() ever sets it.
  const setupActionRef = useRef<{ action: SetupAction; agent: "claude" | "codex" | "antigravity" } | null>(null);
  const [setupAction, setSetupAction] = useState<SetupAction | null>(null);
  const [remoteControlEarlyExit, setRemoteControlEarlyExit] = useState(false);
  const [pair, setPair] = useState<PairInfo | null>(null);
  const [xtermReady, setXtermReady] = useState(false);
  // Card cbe60db5 rework 9 (Bug A — timeout resume): the folder + claude
  // conversation id THIS tab's current/just-ended session launched with,
  // captured at connect()-time and (unlike `promptPartsRef`, which clears on
  // session-ended — see that effect below) kept around so the session-ended
  // overlay's "Resume this conversation" action has something to carry into
  // a fresh mint. `sessionCwd` is set from the same resolveLaunchPromptParts()
  // the deep link itself used; `claudeSessionId` is seeded from this launch's
  // own carried `resumeId` (if it WAS a resume) and overwritten the moment
  // the bridge announces its actual `conv` (rework 5's exact-conversation
  // Resume, see the bridge-version-frame handler below). Both null before any
  // connect() on this tab, or forever for a plain launch whose bridge is too
  // old to ever announce a conversation id.
  const [sessionCwd, setSessionCwd] = useState<string | null>(null);
  // Card 8d85be83: the bridge's running count of messages from other sessions
  // that reached this session (a count only). Kept with the session id it
  // belongs to, so a new session on the same tab starts again from 0.
  const [reachedCount, setReachedCount] = useState<{ sid: string; n: number } | null>(null);
  // Card 1145: what the Mac app last said about each carry-on request this
  // connection, keyed "<step>@<round>". Cleared on every socket open: the Mac
  // app re-announces anything it is still holding right after it re-attaches.
  const [carryOnStatus, setCarryOnStatus] = useState<Record<string, CarryOnStatusMessage>>({});
  // Counts socket opens, so the dock can tell a request sent on an old
  // connection from one sent on this connection.
  const [carryOnEpoch, setCarryOnEpoch] = useState(0);
  const [claudeSessionId, setClaudeSessionId] = useState<string | null>(null);
  // Same-machine auto-launch UI (the vibecodes:// deep-link path). "idle" = the
  // manual cross-machine flow (copy a command); "opening" = we fired a deep link and
  // are waiting on the local helper; "helper-timeout" = the calm ~8s fallback.
  const [launchPhase, setLaunchPhase] = useState<LaunchPhase>("idle");
  // Install-first gate inputs. Initialised SSR-safe (server → unsupported/unpaired)
  // then corrected on mount; the dock body is only visible after an explicit open,
  // which always re-reads these first.
  const [platform, setPlatform] = useState<TerminalPlatform>(() =>
    resolveTerminalPlatform(readPlatformSignals()),
  );
  const [paired, setPaired] = useState<boolean>(() => isBrowserPaired());
  // Grace-window degrade hint: the relay told us our peer (the bridge) dropped and
  // it's HOLDING the session. The terminal stays visible; we show a subtle
  // "reconnecting" hint until peer-reattached (or the window expires).
  const [peerDegraded, setPeerDegraded] = useState(false);
  const [longWait, setLongWait] = useState(false);
  // Release-gate rework 2a: the bridge's own announced version, forwarded by the
  // relay as a `bridge-version` control frame (attach-ordering independent — see
  // connection.ts's doc comment). null until one arrives — includes every
  // pre-2a helper, which never sends one at all; the dock treats that identically
  // to "known stale" (src/lib/terminal/helper-version.ts).
  const [helperVersion, setHelperVersion] = useState<string | null>(null);
  // Card ea6519ad: what the last launch link asked this Mac's helper to do, so
  // an older helper's silent gaps can be said out loud.
  const [launchAsks, setLaunchAsks] = useState<LaunchAsks | null>(null);
  const [copyElsewhere, setCopyElsewhere] = useState<{ sid: string; value: boolean } | null>(null);
  // Terminal P2 (E2EE): true once the CURRENT attach's bridge has announced
  // `e2ee:true` on its bridge-version frame. Reset to false at the start of
  // every openBrowserLeg() attach (see that function).
  const [bridgeE2ee, setBridgeE2ee] = useState(false);
  const e2eeActivatedSidRef = useRef<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  // Terminal P2 (E2EE). The session key from the mint response, decoded once
  // and kept ONLY in this in-memory ref — never localStorage/sessionStorage
  // (FR-6). Survives every openBrowserLeg() call for this tab (reconnect,
  // pop-out reattach) — a fresh browser tab/page refresh has no way to
  // recover it today (this pass's known E2EE gap; see the task's final
  // report). `e2eeEncRef`/`e2eeDecRef` are rebuilt fresh on EVERY
  // openBrowserLeg() attach (FR-4 — a fresh HKDF subkey per attach), and are
  // `null` whenever this session has no key or the bridge hasn't announced
  // E2EE capability yet (Phase A plaintext fallback, FR-5).
  const sessionKeyBytesRef = useRef<Uint8Array | null>(null);
  const e2eeEncRef = useRef<FrameEncryptor | null>(null);
  const e2eeDecRef = useRef<FrameDecryptor | null>(null);
  // Terminal P2 (E2EE, FR-5) — Phase B enforcement flag from the mint
  // response (see e2ee-policy.ts's isE2eeRequired doc). Always false today.
  const e2eeRequiredRef = useRef(false);
  const e2eeGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<XFitAddon | null>(null);
  // Scrollback transfer (card 35cffc10): `attachToExisting` can run BEFORE
  // the async xterm-init effect below has finished mounting the terminal
  // (attach isn't gated on xtermReady — see attachToExisting's own doc) —
  // when that happens the buffer it was handed has nowhere to land yet, so
  // it's stashed here and applied the moment the xterm-init effect sets
  // `termRef.current`, instead of being silently dropped.
  const pendingInitialBufferRef = useRef<TransferredBuffer | null>(null);
  // Squashed-reattach fix (task 6ac2cd44, 2026-08-17 follow-up to 27d19c68):
  // mirrors `pendingInitialBufferRef` immediately above — `attachToExisting`
  // can ALSO run before xterm has mounted (it fires synchronously, no await,
  // in the same effect-flush pass as the dispatches that trigger this tab's
  // fresh mount), and firing the reattach relaunch deep link then means
  // `currentLaunchDims()` (which reads `termRef`/`fitRef` — see its own doc
  // comment) is GUARANTEED to return null on a fresh mount, not just
  // "unlikely to". The bridge then spawns the remote PTY at its hardcoded
  // 80x24 fallback inside a much wider panel — the "squashed" symptom — and
  // the later resize correction (the connected-transition effect around
  // `sendResize`) can't retroactively re-wrap text already printed at the
  // narrow width. Stashed here instead of fired with null dims, and flushed
  // from the SAME xterm-init effect below that already flushes
  // `pendingInitialBufferRef`, right after `termRef`/`fitRef` are populated —
  // so `currentLaunchDims()` reads real values by the time it actually
  // fires. `gen` is the `connectGenRef` snapshot at queue time, so a newer
  // `connect()`/`attachToExisting` superseding this one drops the stale fire
  // at flush time instead of duplicate-firing alongside the newer one.
  const pendingDeepLinkRef = useRef<{
    gen: number;
    sessionId: string;
    bridgeToken: string;
    helperToken?: string;
    opts: { trigger: "attach-existing"; forceResumeCwd?: string | null; forceResumeId?: string | null; remoteControl?: boolean; effort?: string };
  } | null>(null);
  // Ref-mirror of `fireLaunchDeepLink` (same idiom as `scheduleReconnectRef`
  // below) so the xterm-init effect above can call the LATEST callback
  // without needing it in that effect's dependency array — `fireLaunchDeepLink`
  // is declared much later in this hook, and adding it as a dependency would
  // re-run (and re-mount) the whole xterm terminal every time ITS OWN deps
  // change, which is never what we want for a mount-once effect.
  const fireLaunchDeepLinkRef = useRef<
    (
      sessionId: string,
      bridgeToken: string,
      helperToken: string | undefined,
      opts: { trigger: "attach-existing"; forceResumeCwd?: string | null; forceResumeId?: string | null; remoteControl?: boolean; effort?: string },
    ) => void
  >(() => {});
  const containerRef = useRef<HTMLDivElement | null>(null);
  const connectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const helperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const launchIframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastDimsRef = useRef<string>("");
  // Redraw nudge (card e5a062a3): true while the socket being brought up is a
  // RE-attach to a session that was already running (grace reconnect, reattach
  // route, pop-out hand-off, bring-back, a bridge that came back). The relay
  // doesn't replay history, so on the next transition into "connected" we
  // narrow-then-restore the PTY width to make the agent repaint. A fresh
  // connect() sets it false: a brand-new agent draws its own first screen.
  const redrawOnConnectedRef = useRef(false);
  const redrawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Single-flight guard: every connect() bumps this and captures its value. If a
  // newer connect() starts while an older one is still awaiting its session mint,
  // the older one aborts before minting a 2nd session / firing a 2nd deep link —
  // otherwise two sessions + two bridges race and the relay tears both down
  // (single-attach / peer-gone). This is the fix for the "connect fires twice" bug.
  const connectGenRef = useRef(0);
  // Reattach-without-relaunch (see RELAUNCH_IF_BRIDGE_SILENT_MS's doc): the
  // timer that fires a reattach's resume deep link ONLY if the relay gave no
  // proof of a live bridge in time. Cancelled by the first bridge-version /
  // peer-reattached / PTY frame of the new attach.
  const relaunchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingRelaunch = useCallback((evidence: string) => {
    if (relaunchTimerRef.current) {
      clearTimeout(relaunchTimerRef.current);
      relaunchTimerRef.current = null;
      logger.info("Terminal reattach: bridge is live — relaunch not needed", { evidence });
      recordSessionEvent(pairRef.current?.sessionId, "relaunch.cancelled", { evidence });
    }
    // A relaunch already queued behind xterm-init (the timer fired before the
    // terminal mounted) is dropped too — same evidence, same conclusion.
    if (pendingDeepLinkRef.current?.opts.trigger === "attach-existing") {
      pendingDeepLinkRef.current = null;
    }
  }, []);
  // Grace-window reconnect bookkeeping. `reconnectDeadlineRef.current === 0` means
  // "healthy, not reconnecting"; it's set on the first transient drop and cleared
  // once a byte proves the link healthy again. The pair (sid + retained tokens) is
  // mirrored into a ref so the timer-driven reconnect loop reads current creds
  // without re-binding. `scheduleReconnectRef` breaks the openBrowserLeg ⇄
  // scheduleReconnect cycle. `degradeTimerRef` bounds the peer-degraded wait.
  const reconnectDeadlineRef = useRef(0);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const degradeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bug fix (regression backfill): whenever the app itself concludes a session
  // is over via any AUTOMATIC path (reconnect-exhausted, or a refused
  // reconnect read as a genuine away-for-a-while ending — mapCloseCode's
  // BAD_TOKEN case), tell the server immediately instead of waiting on the
  // relay's own best-effort grace-alarm notification (ghost-sessions fix A),
  // which can lag by up to the full RECONNECT_GRACE_MS. Without this, "My
  // sessions" / the Launch-in-Browser chooser can show nothing for a session
  // that has, from the user's point of view, already and unambiguously ended.
  // Mirrors endSession's own fire-and-forget call to the same route — never
  // awaited, never surfaced on failure — and is safe to call more than once
  // (the route only touches rows still "active"). A ref (not useCallback) so
  // every dispatch site above can call it without becoming a dependency.
  const notifyRegistryEndedRef = useRef((sid: string | undefined) => {
    if (!sid) return;
    void fetch("/api/terminal/session/end", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sid }),
    }).catch(() => {});
  });
  const pairRef = useRef<PairInfo | null>(null);
  const scheduleReconnectRef = useRef<() => void>(() => {});
  // Reload-reattach instant-continue (card cbe60db5, design item 5): true
  // once output has arrived since the last snapshot save — the periodic
  // snapshot effect below only writes to sessionStorage when this is set, so
  // a quiet connected session doesn't re-serialize+re-write an unchanged
  // buffer every 20s. Cleared the instant a snapshot is taken.
  const snapshotDirtyRef = useRef(false);
  // Silent-link watchdog bookkeeping (fix/terminal-dock-heartbeat).
  // `lastInboundAtRef` is stamped on EVERY inbound frame (PTY bytes, control
  // frames, hb-acks); `hbArmedRef` is a PER-SOCKET latch set on the socket's first
  // hb-ack — an old relay never acks, so the watchdog stays disarmed there and the
  // pre-watchdog behaviour is unchanged (version-skew gate). Both are reset in
  // openBrowserLeg when a fresh socket is opened.
  const lastInboundAtRef = useRef(0);
  const hbArmedRef = useRef(false);
  // Machine identity (Nick's sign-off change 2): once-per-session guard so a
  // bridge that re-announces the SAME host on every attach (grace-window
  // reconnect, etc.) doesn't re-fire the identity PATCH each time — keyed by
  // sessionId so a genuinely NEW session (a fresh mint) always fires again.
  const machineIdentityAnnouncedSidRef = useRef<string | null>(null);
  // Card 6b2cb8ac: the session whose deep link THIS browser fired — the only
  // session whose bridge is known to run on this browser's own Mac. Its
  // announced host is remembered as one of this Mac's names
  // (addMachineIdentity); an attach to a session started elsewhere (another
  // Mac's live session, a pop-out hand-off) never adds that Mac's name, or
  // the page would treat the other Mac's folder as this one's.
  const launchedHereSidRef = useRef<string | null>(null);
  // Card 6b2cb8ac (old-helper rule): the session that has shown at least one
  // PTY byte in this tab, and the helper version it announced — so a bare
  // `pty-exit` from a pre-0.3.25 helper before ANY output reads as "stopped
  // straight away" rather than a normal end.
  const ptyBytesSeenSidRef = useRef<string | null>(null);
  const helperVersionRef = useRef<string | null>(null);
  // Exact-conversation Resume (rework 5, card cbe60db5): the SAME once-per-
  // session pattern for the claude conversation id the bridge announces
  // (relay `bridge-version` frame's `conv` field) — keyed by sessionId so a
  // fresh mint always re-fires, but a grace-window reconnect re-announcing
  // the SAME id doesn't re-PATCH on every reattach. A DIFFERENT id for the same
  // session is taken (card f33a3621): the Mac app can be started again on it and
  // have to begin a new conversation. Cleared by every new start, so "Try again"
  // can trust it to be the current attempt's.
  const ownConversationRef = useRef<{ sid: string; id: string } | null>(null);
  // The compact bootstrap prompt ESSENTIALS (BUG5 follow-through, 4th rework
  // cycle) the LAST launch-bus event carried — i.e. what the launch button
  // resolved. Hook-initiated launches with no bus payload (paired auto-connect
  // on open, Retry) fall back to building the board-level essentials themselves
  // via the same shared builder (see resolveLaunchPromptParts), so every launch
  // is primed.
  const promptPartsRef = useRef<BrowserLaunchPayload | null>(null);
  // Card f33a3621: true while this tab's latest attempt is getting back into a
  // session that already exists. Such a tab has no launch payload naming the
  // conversation, so "Try again" has to know to ask for it.
  const gettingBackInRef = useRef(false);
  // Card f33a3621: a rate-limited tab asks again by itself. The timer, and how
  // many times it has done so since the user last started something here.
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRetriesRef = useRef(0);
  // The program this tab last ran. Unlike
  // `promptPartsRef` it survives the session ending, so every way of starting
  // again on the tab opens the same program unless the caller names another.
  const sessionAgentRef = useRef<"claude" | "codex" | "antigravity" | null>(null);
  // The same, for rendering: a session started from the Ready panel's picker has
  // no program recorded on its tab.
  const [sessionAgent, setSessionAgent] = useState<"claude" | "codex" | "antigravity" | null>(null);

  // ── stuck-pairing recovery watchdog (card cbe60db5, 2026-08-14 incident) ───
  // Nothing re-fires the vibecodes:// deep link for an already-minted sid
  // except a fresh connect({autoLaunch:true}) — so a session that reaches
  // "waiting-to-pair" with launchPhase "idle" (the "legacy-waiting" view,
  // "Waiting for your machine to attach") has NO timeout unless something
  // arms one: the existing helperTimerRef only bounds the "opening" phase of
  // a FRESH same-pageview launch, which this state has already passed
  // through (or, for attachToExisting/fresh-attach-reset, never entered at
  // all). OPT-OUT design: every path that expects its own auto-attach to
  // eventually resolve (or time out) arms this true; the ONE legitimate
  // indefinite wait — a literal manual `connect({autoLaunch:false})`, the
  // "Advanced — pair a remote machine by hand" cross-machine flow — leaves
  // it false so that panel keeps waiting forever, as designed.
  const expectsAutoAttachRef = useRef(true);
  const pairingWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Surfaces the existing TimeoutPanel ("returning" copy) over the
  // legacy-waiting overlay once the watchdog below expires. Reset back to
  // false the instant we're no longer sitting in the stuck condition (a
  // fresh connect/attach moves launchPhase off "idle", data arriving moves
  // status off "waiting-to-pair", etc.) — see the arming effect.
  const [pairingTimedOut, setPairingTimedOut] = useState(false);

  const clearPairingWatchdog = useCallback(() => {
    if (pairingWatchdogRef.current) {
      clearTimeout(pairingWatchdogRef.current);
      pairingWatchdogRef.current = null;
    }
  }, []);

  // Arm/disarm the watchdog whenever the "legacy-waiting" condition
  // (status === "waiting-to-pair" && launchPhase === "idle" — see
  // first-run-flow.ts's resolveDockView) becomes true or false. Re-runs on
  // every status/launchPhase change, so the effect's own cleanup (returned
  // below) clears any pending timer before re-evaluating — the same
  // React-managed cleanup the other per-status effects in this hook rely on,
  // no separate unmount effect needed. `expectsAutoAttachRef` is a ref (read
  // at arm-time, not a dependency) so a manual-pairing session that later
  // times out some OTHER way never retroactively arms a stale watchdog.
  useEffect(() => {
    clearPairingWatchdog();
    const stuck = state.status === "waiting-to-pair" && launchPhase === "idle" && expectsAutoAttachRef.current;
    if (!stuck) {
      setPairingTimedOut(false);
      return;
    }
    pairingWatchdogRef.current = setTimeout(() => {
      setPairingTimedOut(true);
    }, RECONNECT_GRACE_MS);
    return clearPairingWatchdog;
  }, [state.status, launchPhase, clearPairingWatchdog]);

  // Mirror live state into refs so the stable xterm onData handler + socket handlers
  // read current values without re-binding on every render.
  const statusRef = useRef(state.status);
  const readOnlyRef = useRef(readOnly);
  const pairedRef = useRef(paired);
  statusRef.current = state.status;
  readOnlyRef.current = readOnly;
  pairedRef.current = paired;
  pairRef.current = pair;

  // Previous connection status, updated ONLY by the first-connect focus effect
  // below (fix/terminal-dock-launch-defects) — so it reflects status "as of the
  // last time that effect ran" rather than every render, letting it tell a
  // genuine first connect (prev connecting/waiting-to-pair) apart from a
  // grace-window reattach (prev disconnected), which must NOT steal focus.
  const prevStatusRef = useRef<TerminalStatus>(state.status);

  // ── lazy, client-only xterm init ────────────────────────────────────────────
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let term: XTerm | null = null;
    // Split-view focus-sync defect fix: the textarea + listener pair get
    // captured here (not just declared inside the async IIFE below) so the
    // effect's cleanup can remove them — see the attachment site further
    // down for why this is the one thing that can never lie about focus.
    let focusedTextarea: HTMLTextAreaElement | null = null;
    const handleTextareaFocus = () => onKeyboardFocusChangeRef.current?.(true);
    const handleTextareaBlur = () => onKeyboardFocusChangeRef.current?.(false);

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !containerRef.current) return;

      term = new Terminal({
        convertEol: false,
        cursorBlink: true,
        fontFamily: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace',
        fontSize: 12.5,
        theme: { background: "#0c0c0e", foreground: "#cfd8df", cursor: "#cfd8df" },
        scrollback: 5000,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(containerRef.current);
      try {
        fit.fit();
      } catch {
        /* container may be 0-size while collapsed — refit on expand */
      }

      // Split view (task df7a0134, design §5.4 + §6.1, Design Review required
      // change 2): intercept BEFORE xterm processes the keydown, so neither
      // the pane-focus chord nor a drag-cancelling Escape ever reaches the
      // PTY as input — `false` stops xterm's own handling (no data sent,
      // cursor untouched) but does NOT call preventDefault/stopPropagation on
      // the native event, so it still bubbles normally to the dock's own
      // window-level listener, which performs the actual pane-focus move (or
      // lets dnd-kit's own Escape-cancel run — see terminal-dock.tsx).
      // Unconditional on the chord (harmless outside split view — nothing
      // else claims Ctrl+Shift+←/→); Escape is gated on `dragActiveRef` so a
      // NON-drag Escape keeps its ordinary terminal meaning.
      term.attachCustomKeyEventHandler((event) => {
        if (event.type !== "keydown") return true;
        if (matchFocusMoveChord(event)) return false;
        // Opens the search (GlobalSearch in the top bar); never the session's.
        if (isTerminalSearchShortcut(event)) return false;
        if (event.key === "Escape" && dragActiveRef?.current) return false;
        return true;
      });

      // Keystrokes → relay (binary). Guarded by the pure input-enabled predicate so
      // read-only / non-connected states never reach the PTY. Terminal P2
      // (E2EE): AEAD-encrypted here whenever this attach's encryptor is
      // active (WebCrypto is async, so the send happens once it resolves —
      // xterm's onData ordering guarantee doesn't depend on this callback
      // itself being synchronous). `null` (no key, or bridge hasn't
      // announced capability yet) sends the raw bytes exactly as before.
      term.onData((data) => {
        if (statusRef.current !== "connected" || readOnlyRef.current) return;
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const bytes = new TextEncoder().encode(data);
        const enc = e2eeEncRef.current;
        if (enc) {
          void enc.encrypt(bytes).then((frame) => {
            if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) ws.send(frame);
          });
          return;
        }
        ws.send(bytes);
      });

      termRef.current = term;
      fitRef.current = fit;
      // Split view keyboard-focus ground truth (defect fix, task df7a0134 QA
      // rework): xterm's hidden input textarea is the ACTUAL keystroke
      // target — a native focus/blur listener on it is the one source of
      // truth that can never lie about which pane really holds the
      // keyboard, regardless of how focus got there (a click, native Tab
      // order, assistive tech, or anything else `grabFocus`'s own explicit
      // `.focus()` calls don't cover). See `onKeyboardFocusChange`'s doc.
      if (term.textarea) {
        focusedTextarea = term.textarea;
        term.textarea.addEventListener("focus", handleTextareaFocus);
        term.textarea.addEventListener("blur", handleTextareaBlur);
      }
      // A buffer arrived (attachToExisting ran) before the terminal itself
      // was ready to receive it — apply it now that it is (see
      // pendingInitialBufferRef's doc).
      if (pendingInitialBufferRef.current) {
        restoreScrollback(term, pendingInitialBufferRef.current);
        pendingInitialBufferRef.current = null;
      }
      // Squashed-reattach fix: a reattach relaunch deep link queued by
      // attachToExisting above because xterm wasn't mounted yet — flush it
      // now that termRef/fitRef (just above) are populated, so
      // currentLaunchDims() reads real values instead of null. Drop it
      // instead of firing if a newer connect()/attachToExisting has since
      // superseded this attempt (see pendingDeepLinkRef's own doc).
      if (pendingDeepLinkRef.current) {
        const pending = pendingDeepLinkRef.current;
        pendingDeepLinkRef.current = null;
        if (!isConnectSuperseded(pending.gen, connectGenRef.current)) {
          fireLaunchDeepLinkRef.current(pending.sessionId, pending.bridgeToken, pending.helperToken, pending.opts);
        }
      }
      setXtermReady(true);
    })().catch((err) => {
      logger.error("Terminal xterm init failed", { error: err instanceof Error ? err.message : String(err) });
    });

    return () => {
      disposed = true;
      focusedTextarea?.removeEventListener("focus", handleTextareaFocus);
      focusedTextarea?.removeEventListener("blur", handleTextareaBlur);
      term?.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // `dragActiveRef` is a ref (stable identity, read fresh via `.current`
    // inside the customKeyEventHandler at call time, not captured by value)
    // — including it here would only force a pointless re-init of xterm
    // itself whenever the dock passes a differently-identified ref object,
    // which it never does (one ref, created once, shared by every session).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // Correct the install-first gate inputs on mount (navigator is only reliable
  // client-side; the SSR defaults above assume unsupported/unpaired).
  useEffect(() => {
    if (!enabled) return;
    setPlatform(resolveTerminalPlatform(readPlatformSignals()));
    setPaired(isBrowserPaired());
  }, [enabled]);

  // Fit + emit a resize control frame (TEXT) matching the bridge's framing.
  //
  // Deferred via decideResize (fix/terminal-dock-launch-defects,
  // fix/terminal-dock-cold-launch-resize): a resize can only REACH the PTY once the
  // socket is OPEN *and* the bridge/peer is attached (status "connected") — the
  // relay drops browser→bridge frames with no buffering while unpaired, so socket
  // OPEN alone is not sufficient (see the `ResizeDecision` doc comment in
  // connection.ts). On a cold autolaunch the browser's wss handshake beats the
  // helper→bridge attach by hundreds of ms to seconds, so the ResizeObserver /
  // expand-rAF below fire while the socket is OPEN but still unpaired — sending
  // then would be silently dropped by the relay. A "defer" leaves lastDimsRef
  // untouched, so the SAME key resolves to a "send" once the connected-transition
  // effect re-fires this (below).
  const sendResize = useCallback(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    try {
      fit.fit();
    } catch {
      return;
    }
    const msg = encodeResizeMessage(term.cols, term.rows);
    if (!msg) return;
    const key = `${term.cols}x${term.rows}`;
    const ws = wsRef.current;
    const isReachable = ws?.readyState === WebSocket.OPEN && statusRef.current === "connected";
    const decision = decideResize(key, lastDimsRef.current, isReachable);
    if (decision.action !== "send") return;
    lastDimsRef.current = decision.nextLastKey;
    ws?.send(msg);
  }, []);

  // Force the agent to repaint after a reattach (card e5a062a3 — the blank
  // screen). A same-size resize is a no-op on the machine, so send one column
  // narrower, then the real size a moment later: two genuine size changes the
  // agent redraws on. Only when the frame can actually reach the PTY (socket
  // OPEN + "connected", same rule as sendResize). lastDimsRef tracks the
  // squeezed size until the restore lands, so if the socket is replaced in
  // between, the next connected-transition sendResize still sends the real
  // size rather than deduping it away and leaving the PTY one column short.
  const nudgeRedraw = useCallback(() => {
    redrawOnConnectedRef.current = false;
    if (redrawTimerRef.current) {
      clearTimeout(redrawTimerRef.current);
      redrawTimerRef.current = null;
    }
    const term = termRef.current;
    const fit = fitRef.current;
    const ws = wsRef.current;
    if (!term || !fit || !ws) return;
    if (ws.readyState !== WebSocket.OPEN || statusRef.current !== "connected") return;
    try {
      fit.fit();
    } catch {
      return;
    }
    const plan = planRedrawNudge(term.cols, term.rows);
    const squeeze = plan && encodeResizeMessage(plan.squeeze.cols, plan.squeeze.rows);
    if (!plan || !squeeze) {
      sendResize();
      return;
    }
    ws.send(squeeze);
    lastDimsRef.current = `${plan.squeeze.cols}x${plan.squeeze.rows}`;
    redrawTimerRef.current = setTimeout(() => {
      redrawTimerRef.current = null;
      // Re-fits and sends the REAL size (its key differs from the squeezed one).
      sendResize();
    }, REDRAW_NUDGE_GAP_MS);
  }, [sendResize]);
  useEffect(
    () => () => {
      if (redrawTimerRef.current) clearTimeout(redrawTimerRef.current);
    },
    [],
  );

  // Real panel size for the NEXT launch's PTY spawn (Bug B, card cbe60db5 —
  // Nick's field test 2026-08-15): a promptless (Resume) launch's PTY used to
  // spawn at a hardcoded 80x24 because `sendResize()` above can't reach it
  // until status flips to "connected" — which can't happen before something
  // spawns and streams a byte (see its own doc comment). Reading dims via the
  // SAME fit-addon call, right before firing the launch deep link, sidesteps
  // that entirely: the bridge gets the real size in the SAME request that
  // tells it what to spawn (terminal/bridge/src/spawn-dims.js), no wire
  // round-trip or connection-state race involved. `null` when xterm hasn't
  // mounted yet (an unlikely fast-click race, or a brand-new tab whose xterm
  // dynamic import is still in flight) — the caller then omits cols/rows and
  // the bridge falls back to its pre-existing hardcoded default, exactly like
  // before this fix (never worse than today).
  const currentLaunchDims = useCallback((): { cols: number; rows: number } | null => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return null;
    try {
      fit.fit();
    } catch {
      return null;
    }
    return isValidDim(term.cols) && isValidDim(term.rows) ? { cols: term.cols, rows: term.rows } : null;
  }, []);

  // Refit on container resize and whenever the dock expands.
  useEffect(() => {
    if (!xtermReady || !containerRef.current) return;
    const ro = new ResizeObserver(() => sendResize());
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [xtermReady, sendResize]);

  useEffect(() => {
    if (expanded) {
      // Next paint, once the body has non-zero size.
      const id = window.requestAnimationFrame(() => sendResize());
      return () => window.cancelAnimationFrame(id);
    }
  }, [expanded, sendResize]);

  // Resend on the transition to "connected" (fix/terminal-dock-cold-launch-resize).
  // The bridge/peer only becomes reachable the moment status flips to "connected"
  // (first inbound PTY byte), so any resize computed BEFORE that point — the
  // ResizeObserver / expand-rAF above fire well before this on a cold autolaunch —
  // was deferred with its key un-advanced. Re-running sendResize() here is exactly
  // the retry that resolves that deferred key to a real "send" now that it can
  // reach the PTY. Fires on every transition INTO "connected", so it also covers a
  // grace-window reattach; when dims are unchanged that's just a "skip" (harmless).
  //
  // A RE-attach (redrawOnConnectedRef) nudges instead, so an idle agent repaints
  // rather than leaving the reattached tab blank (card e5a062a3).
  useEffect(() => {
    if (state.status !== "connected") return;
    if (redrawOnConnectedRef.current) nudgeRedraw();
    else sendResize();
  }, [state.status, sendResize, nudgeRedraw]);

  // Split view keyboard-focus ground truth, part 2 (defect fix): xterm
  // unconditionally sets its hidden input's `tabIndex` to 0, so with both
  // panes visible and non-hidden, native Tab traversal walks straight into
  // the "Watching" pane's real input — the exact QA repro. `grabFocus`
  // already means "this instance owns the keyboard" everywhere else in this
  // hook (see the focus effects below), so reusing it here keeps tabIndex
  // and the rest of the focus story from ever disagreeing: only the pane
  // that owns the keyboard is reachable by sequential Tab; the other stays
  // reachable by click and by the documented Ctrl+Shift+←/→ chord (both
  // still work on a `tabIndex=-1` element — that only removes it from
  // SEQUENTIAL navigation, not from programmatic `.focus()`). No-op outside
  // split view — every other caller passes the default `true`, so this only
  // ever (re)asserts 0, the native default.
  useEffect(() => {
    const ta = termRef.current?.textarea;
    if (ta) ta.tabIndex = grabFocus ? 0 : -1;
  }, [grabFocus, xtermReady]);

  // ── launch focus (fix/terminal-dock-launch-defects, Defect 2) ──────────────
  // Nothing previously called termRef.current.focus() — a freshly connected
  // terminal never had keyboard focus, so the first keystroke was silently lost
  // (isInputEnabled gates on state.status === "connected", but the DOM node never
  // had focus for the browser to route the keystroke to).
  //
  // First-connect focus: fires only on a genuine "we just reached the bridge for
  // the first time" transition (prior status connecting/waiting-to-pair), never on
  // a grace-window reattach (prior status disconnected) — a user typing mid-drop
  // must not have their cursor/scroll position hijacked by an automatic reattach.
  // Split view: also gated on `grabFocus` — the pane that ISN'T the split's
  // focused one refits (see the resize effects above, keyed on `expanded`
  // alone) but must never steal the keyboard out from under the pane the
  // user is actually typing in (design §9).
  useEffect(() => {
    const prev = prevStatusRef.current;
    if (
      state.status === "connected" &&
      (prev === "connecting" || prev === "waiting-to-pair") &&
      expanded &&
      grabFocus &&
      !teamChatCoversTerminal()
    ) {
      termRef.current?.focus();
    }
    prevStatusRef.current = state.status;
  }, [state.status, expanded, grabFocus]);

  // Expand focus: a user-initiated expand of an already-live session (e.g.
  // collapse then re-expand while connected) should also land focus in the
  // terminal. Keyed ONLY on `expanded` (not state.status) so a background status
  // change — e.g. a reattach completing while the dock is already expanded —
  // never re-triggers this and steals focus; it reads the current status from
  // closure at the moment `expanded` itself transitions. Also gated on
  // `grabFocus` — see the first-connect effect above for why.
  useEffect(() => {
    if (!expanded || !grabFocus || state.status !== "connected") return;
    // Next paint, mirroring the expand-rAF resize above — the container must be
    // un-hidden before focus() can land.
    const id = window.requestAnimationFrame(() => {
      if (!teamChatCoversTerminal()) termRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
    // Deliberately excludes state.status: see comment above (must only re-run on
    // `expanded`/`grabFocus` transitions, not on every status change, or a
    // background reattach while already expanded would steal focus).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, grabFocus]);

  const clearConnectTimer = useCallback(() => {
    if (connectTimerRef.current) {
      clearTimeout(connectTimerRef.current);
      connectTimerRef.current = null;
    }
  }, []);

  const clearHelperTimer = useCallback(() => {
    if (helperTimerRef.current) {
      clearTimeout(helperTimerRef.current);
      helperTimerRef.current = null;
    }
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const clearDegradeTimer = useCallback(() => {
    if (degradeTimerRef.current) {
      clearTimeout(degradeTimerRef.current);
      degradeTimerRef.current = null;
    }
  }, []);

  // Remove the hidden probe iframe used to fire the deep link (see fireLaunchDeepLink).
  const removeLaunchIframe = useCallback(() => {
    const frame = launchIframeRef.current;
    launchIframeRef.current = null;
    if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
  }, []);

  // Nick, 3 Sep 2026 (dock counterpart of the launch button's
  // resolveFreshLaunch): the descriptor's `recordedProjectPaths` is the board
  // page's one-shot SSR snapshot. A folder the agent recorded during an
  // earlier session on this page is invisible to it until a reload, so a
  // hook-initiated launch (dock auto-connect, Retry with no carried payload)
  // used to go out as "new project" — no `cwd=`, and a prompt long enough to
  // lose its work step. `connect()` awaits refreshRecordedPaths() before a
  // hook-initiated mint; resolveLaunchPromptParts then prefers the fresh
  // list. Keyed by ideaId so a board switch can never reuse another board's
  // folders. Best-effort: a failed read keeps the snapshot.
  const freshRecordedPathsRef = useRef<{ ideaId: string; paths: RecordedProjectPath[] } | null>(null);
  const refreshRecordedPaths = useCallback(async () => {
    try {
      const paths = await listRecordedProjectPaths(ideaId);
      if (paths) freshRecordedPathsRef.current = { ideaId, paths };
    } catch {
      /* keep the snapshot */
    }
  }, [ideaId]);

  // The compact bootstrap prompt ESSENTIALS + cwd for THIS launch: the payload
  // the launch button put on the bus (its exact resolved state — task- or
  // board-level) or, for hook-initiated launches (paired auto-connect / Retry),
  // the board-level essentials built here from the SAME shared state resolver +
  // builder the button uses — so the in-browser prompt is byte-identical to the
  // terminal-window deep link's for the same state, and never duplicated. BUG5
  // follow-through (4th rework cycle): built as ESSENTIALS (buildCompactPromptEssentials),
  // not the unconditional buildCompactBootstrapPromptParts this used to call —
  // that builder bakes the raw cwd echo into a never-trimmed head, so
  // fireLaunchDeepLink's own budget clamp had no clean way to drop it on
  // overflow. Also carries `isolate` (concurrent-terminal isolation — see
  // fireLaunchDeepLink's `worktree` param below). Bug cbe60db5-followup-2:
  // `effectiveTarget` mirrors the launch
  // button's own resolveEffectiveLaunchTarget call — the hook now DOES have
  // recordedProjectPaths (threaded via the descriptor), so a hook-initiated
  // launch picks up a recorded DB folder exactly like the button does, instead
  // of always falling to "new project" (the bug: cwd=null recorded even when a
  // real folder was on file, hiding the ended-session overlay's Resume button).
  const resolveLaunchPromptParts = useCallback((): BrowserLaunchPayload => {
    const carried = promptPartsRef.current;
    // Codex support (implementation slice 2): a board-level "+"/chooser
    // "Start new session" launch with no button-built payload still carries
    // the chooser's chosen `agent` alone (no `essentials`, no `resume`/
    // `resumeId` — see terminal-dock.tsx's handleChooserStartNew). Only treat
    // `carried` as fully resolved when it's essentials- or resume-shaped —
    // otherwise fall through and build essentials fresh below, but keep
    // `carried.agent` so the fresh-launch deep link still gets it. (A
    // resume/resumeId payload normally never reaches this function at all —
    // fireLaunchDeepLink's resume branch is checked first — but this OR
    // keeps that shape returned verbatim here too, exactly as it was before
    // this field existed, for any caller that reaches this function
    // directly, e.g. this file's own tests.)
    if (carried && (carried.essentials || carried.resume || carried.resumeId)) return carried;
    const fresh = freshRecordedPathsRef.current;
    const effectiveTarget = resolveEffectiveLaunchTarget({
      hasRepo: !!ideaGithubUrl,
      // The launch-time re-read (refreshRecordedPaths) wins over the
      // descriptor's page-load snapshot when it has run for THIS idea.
      recordedPaths: fresh && fresh.ideaId === ideaId ? fresh.paths : recordedProjectPaths,
      // Read fresh rather than captured: this runs at launch time, and a
      // session launched from this browser may have announced this Mac's
      // name since (see addMachineIdentity below). Only folders saved under
      // one of these names are used (card 6b2cb8ac).
      machineNames: getMachineIdentities(),
    });
    const s = resolveDefaultLaunchState(ideaId, ideaTitle, ideaGithubUrl, effectiveTarget);
    const essentials = buildCompactPromptEssentials({
      appUrl: resolveAppUrl(),
      ideaId,
      ideaTitle,
      mode: s.mode,
      repoUrl: ideaGithubUrl,
      newProject: s.mode === "new" ? { newProjectPath: s.path } : undefined,
      // Parity with the launch button: a pinned existing folder (localStorage
      // or, now, a recorded DB path) emits the same verify-folder step.
      existingPath:
        s.mode === "existing" && s.path.trim() ? s.path.trim() : undefined,
      // FR-6: thread the chosen agent into the board-connect copy. A chooser
      // "Start new session" launch reaches here with `carried` holding only
      // `{ agent }` (no essentials — see the guard above), so without this the
      // essentials were built with the default "claude" board-connect commands
      // while the bridge spawned Codex — Codex was told to run `claude mcp add`
      // and `/mcp` and could not connect (Nick, 7 Sep 2026). The launch button
      // path already threads agent (buildCompactEssentials); this closes the
      // hook path's gap.
      agent: carried?.agent,
      // Task b563f4da: same agent-guide bootstrap as the launch button's
      // browser payload, so a dock/chooser fresh session gets it too.
      guideBootstrap: true,
    });
    return { essentials, cwd: resolveLaunchCwd(s, effectiveTarget.cwd), agent: carried?.agent };
  }, [ideaId, ideaTitle, ideaGithubUrl, recordedProjectPaths]);

  // Fire the signed vibecodes:// deep link so a same-machine helper attaches as the
  // bridge leg with no copied command. The bridge token is a secret — it travels in
  // the link but is NEVER logged (only the redacted form is). The link also carries
  // the compact bootstrap prompt as an INERT string: the helper/bridge hold it and
  // only pass it to a spawned claude AFTER the relay accepts the owner-bound token
  // (R1); an old helper simply ignores the unknown param (graceful cold launch).
  //
  // BEST-EFFORT dialog mitigation (criterion #8): we fire via a hidden, detached
  // iframe rather than a top-level window.location.assign. A top-level navigation to
  // an unhandled custom scheme is the surest way to trigger macOS's "no application
  // set / Search App Store" dialog; routing it through a probe iframe suppresses that
  // dialog in most Chromium builds. It is NOT a cross-browser guarantee (Safari /
  // Firefox may still surface a milder prompt) — the ~8s timeout below is the real
  // safety net, and the authoritative success signal is the first byte from the
  // bridge (ws.onmessage), which proves the helper actually opened AND attached.
  // Fire `link` via the hidden-iframe (falling back to a direct assign) and
  // arm the ~8s helper-open timeout — the tail every launch variant shares,
  // whether it built a bootstrap prompt or a bare resume link. Returns false
  // when even the fallback assign threw, so the caller can set the honest
  // "helper-timeout" phase itself (its own log fields differ per variant, so
  // logging stays with the caller).
  const openLaunchLinkAndArmTimeout = useCallback(
    (link: string): boolean => {
      setLaunchPhase("opening");
      removeLaunchIframe();
      try {
        const frame = document.createElement("iframe");
        frame.setAttribute("aria-hidden", "true");
        frame.style.display = "none";
        frame.src = link;
        document.body.appendChild(frame);
        launchIframeRef.current = frame;
      } catch {
        // Iframe path unavailable — fall back to a direct assign.
        try {
          window.location.assign(link);
        } catch {
          return false;
        }
      }

      // If the helper doesn't stream within ~8s, drop to the calm fallback (never an
      // infinite spinner — criterion #8).
      clearHelperTimer();
      helperTimerRef.current = setTimeout(() => {
        removeLaunchIframe();
        setLaunchPhase(nextLaunchPhaseOnTimeout);
      }, HELPER_OPEN_TIMEOUT_MS);
      return true;
    },
    [clearHelperTimer, removeLaunchIframe],
  );

  const fireLaunchDeepLink = useCallback(
    (
      sessionId: string,
      bridgeToken: string,
      helperToken?: string,
      opts?: {
        /**
         * Reattach-vs-connect visibility (Reproduce & Investigate step's
         * logging-gap note): which call site fired this link, so the
         * structured logs below can tell a fresh mint's autoLaunch apart
         * from a reattach's relaunch without cross-referencing timestamps.
         * Defaults to "connect" so connect()'s existing call site (which
         * predates this option) doesn't need updating just for the log field.
         */
        trigger?: "connect" | "attach-existing";
        /**
         * URGENT reattach fix (task 27d19c68, 2026-08-17 incident — a hard
         * refresh AND a cross-tab Reconnect both killed a live conversation
         * and replaced it with an empty boot screen): when set, this fire is
         * FORCED resume-shaped, bypassing the promptPartsRef-based branch
         * below entirely. `attachToExisting` passes the reattach API's own
         * `cwd`/`claudeSessionId` here — the terminal_sessions registry
         * row's ground truth for the session actually being reattached to —
         * instead of relying on `promptPartsRef`, which is reliably null in
         * exactly the cases that broke this: wiped by a hard refresh
         * (in-memory ref, not persisted), and never populated at all by a
         * brand-new tab reconnecting to someone else's already-live
         * session. With `promptPartsRef` null, this branch used to fall
         * through to the fresh-launch path below — spawning a brand-new
         * `claude` process that the relay's preempt logic then let win,
         * killing the original. A genuinely active/live session's reattach
         * payload carries a `cwd` (confirmed via production evidence in the
         * task), so this covers the real incident; a row with no recorded
         * `cwd` at all (edge case — e.g. a "new project" launch that never
         * resolved one) falls through to the pre-existing fresh-launch
         * branch, logged below so that gap stays visible instead of
         * silently regressing.
         */
        forceResumeCwd?: string | null;
        forceResumeId?: string | null;
        /**
         * Task c4ca2d95 ("Terminal starting model") — the mint route's
         * resolved effective model (user override -> platform default ->
         * omit). Only ever consumed by the FRESH-launch branch below;
         * `connect()` is the sole caller that passes it (from the mint
         * response), sourced fresh every mint so a changed preference takes
         * effect on the very next launch. Deliberately absent from the
         * reattach/reconnect call sites (`attachToExisting`) — a resumed
         * conversation keeps its own model (AC-8), so there's nothing to
         * thread there even when that path's rare no-cwd fallback drops
         * into this same fresh-launch branch.
         */
        model?: string;
        /**
         * The reasoning effort from the mint response. Codex (FR-4): paired
         * with `model` for a FRESH Codex launch (minimal...xhigh), same
         * fresh-only rule as `model`. Claude (task 18a37612): the resolved
         * `--effort` level, threaded into fresh AND resume links (a resume
         * does not keep its effort) and the reattach relaunch; Codex never.
         */
        effort?: string;
        /**
         * Task d3de150c ("Terminal mode" auto-accept toggle) — the mint
         * route's resolved permission mode (set only when the user's own
         * `terminal_auto_accept` preference is on). Same threading rule as
         * `model` immediately above: only ever consumed by the FRESH-launch
         * branch below, deliberately absent from the reattach/reconnect
         * call sites — a resumed conversation keeps whatever permission
         * mode it's already running under (Shift+Tab is the live control
         * for that, not this flag).
         */
        permissionMode?: string;
        /**
         * Concurrent-session isolation — the mint route's answer to "does
         * this user already have another live session on this board?"
         * (session/route.ts (c.7)). Only when this is `true` does a fresh
         * launch fire `claude --worktree`; the first/only session on a board
         * works in the main project folder itself. Same fresh-launch-only
         * threading rule as `model`/`permissionMode` — never read on a
         * resume, which reopens whatever worktree it started in by itself.
         */
        isolate?: boolean;
        /**
         * Task 5c8969cc ("Start with Remote Control on") — the mint or
         * reattach route's answer (set only when the user's own
         * `terminal_remote_control` preference is on, never for Codex).
         * Unlike `model`/`permissionMode` it is threaded into the fresh AND
         * the resume link: Remote Control only lasts for one run of claude.
         * `remoteControlForLaunch` makes the per-link call (Codex never;
         * resumes only while REMOTE_CONTROL_APPLIES_TO_RESUME).
         */
        remoteControl?: boolean;
      },
    ) => {
      const trigger = opts?.trigger ?? "connect";
      // Card 6b2cb8ac: this link goes to THIS Mac's helper — see
      // launchedHereSidRef's doc.
      launchedHereSidRef.current = sessionId;
      // Session entry chooser — Resume (card cbe60db5, design item 7/F4): a
      // resume launch carries no bootstrap prompt at all — a minimal link
      // with `resumeId` (exact-conversation, rework 5) or the legacy
      // `resume: true` + the ended session's recorded `cwd`, so the local
      // bridge runs `claude --resume <id>` or `claude --continue` there
      // instead of building a prompt (see terminal/bridge/src/index.js).
      // Checked FIRST so the normal essentials/budgeting path below never
      // runs for a resume. The resume source is EITHER a forced reattach
      // override (opts.forceResumeCwd — see its doc; checked first so a
      // stale/unrelated promptPartsRef can never veto a real reattach) OR
      // the legacy promptPartsRef-carried intent (a chooser Resume click
      // via launchFromBus/connect).
      // Bug B (card cbe60db5): computed ONCE per fire, used on whichever
      // buildLaunchDeepLink call below actually runs — see
      // `currentLaunchDims`'s own doc comment for why this is read here
      // rather than left to a post-spawn resize.
      const dims = currentLaunchDims();
      // Launch-link size fix (board task d40ce211): omit `helperToken`
      // (~283 chars) when we've recently (<30s) confirmed the helper is
      // already connected — see shouldSkipHelperToken's doc. Computed once
      // per fire and applied to whichever buildLaunchDeepLink call below
      // actually runs, same posture as `dims`.
      const skipHelperToken = shouldSkipHelperToken(lastHelperStatusRef.current, Date.now());
      const effectiveHelperToken = skipHelperToken ? undefined : helperToken;
      // Card 63a60792: a setup session's link carries only the setup word and
      // the agent (no folder, prompt, resume, model or board agents).
      const setupRun = trigger === "connect" ? setupActionRef.current : null;
      if (setupRun) {
        let setupLink: string;
        try {
          setupLink = buildLaunchDeepLink({
            relay: relayBaseUrl(),
            session: sessionId,
            token: bridgeToken,
            helperToken: effectiveHelperToken,
            cols: dims?.cols,
            rows: dims?.rows,
            agent: (setupRun.agent === "codex" || setupRun.agent === "antigravity" ? setupRun.agent : undefined),
            setup: setupRun.action,
          });
        } catch (err) {
          logger.error("Terminal setup deep-link build failed", {
            error: err instanceof Error ? err.message : String(err),
          });
          setLaunchPhase("helper-timeout");
          return;
        }
        logger.info("Terminal firing setup deep link", {
          sessionId,
          action: setupRun.action,
          agent: setupRun.agent,
          url: redactDeepLinkToken(setupLink),
        });
        if (!openLaunchLinkAndArmTimeout(setupLink)) setLaunchPhase("helper-timeout");
        return;
      }
      const carriedForResume = promptPartsRef.current;
      const forcedCwd = opts?.forceResumeCwd?.trim() || null;
      // Card 5e654dd1 (Nick, 26 Oct 2026): a reattach whose row has a Claude
      // conversation id but no recorded folder still resumes. The helper finds
      // the conversation in Claude's own transcript store and resumes it in the
      // folder it really ran in, so the link carries resume_id and no cwd.
      const forcedResumeId = trigger === "attach-existing" ? opts?.forceResumeId?.trim() || null : null;
      const resumeSource = forcedCwd || forcedResumeId
        ? { cwd: forcedCwd, resumeId: opts?.forceResumeId ?? undefined, forced: true, agent: sessionAgentRef.current ?? carriedForResume?.agent }
        : carriedForResume?.resume || carriedForResume?.resumeId
          ? { cwd: carriedForResume.cwd, resumeId: carriedForResume.resumeId, forced: false, agent: carriedForResume.agent }
          : null;
      if (resumeSource) {
        const { cwd, resumeId, forced, agent } = resumeSource;
        if (!cwd && !resumeId) {
          // Should never happen — the chooser only offers Resume for a row
          // with a recorded folder (F4) — but stay honest rather than fire a
          // resume with neither a folder nor a conversation to find.
          logger.error("Terminal resume launch missing cwd — refusing to fire");
          toast.error("Couldn't resume — no folder was recorded for that session");
          setLaunchPhase("helper-timeout");
          return;
        }
        // Task 5c8969cc: Remote Control only lasts one run of claude, so a
        // resume asks for it again (gated by REMOTE_CONTROL_APPLIES_TO_RESUME).
        const resumeRc = remoteControlForLaunch({ requested: opts?.remoteControl === true, isResume: true });
        let link: string;
        try {
          link = buildLaunchDeepLink({
            relay: relayBaseUrl(),
            session: sessionId,
            token: bridgeToken,
            helperToken: effectiveHelperToken,
            cwd: cwd ?? undefined,
            resume: resumeId ? undefined : true,
            resumeId,
            cols: dims?.cols,
            rows: dims?.rows,
            // Codex support (FR-2, implementation slice 2) — Resume never
            // shows the picker; it fires with the ROW's own recorded agent
            // (carried on the payload by chooser-data.ts's row.agent /
            // buildResumePayload), never the chooser's current picker value.
            agent: (agent === "codex" || agent === "antigravity" ? agent : undefined),
            remoteControl: resumeRc,
            // Task 18a37612: a resumed conversation does NOT keep its effort,
            // so a resume asks for the resolved level again (Claude only).
            effort: claudeEffortForLaunch({ effort: opts?.effort, agent }),
          });
        } catch (err) {
          logger.error("Terminal resume deep-link build failed", {
            error: err instanceof Error ? err.message : String(err),
          });
          setLaunchPhase("helper-timeout");
          return;
        }
        logger.info("Terminal firing resume deep link", {
          sessionId,
          trigger,
          forced,
          exact: !!resumeId,
          url: redactDeepLinkToken(link).replace(/([?&]cwd=)[^&]*/g, "$1***"),
          urlChars: link.length,
        });
        if (!openLaunchLinkAndArmTimeout(link)) setLaunchPhase("helper-timeout");
        else {
          rcLaunchRef.current = resumeRc === true ? { sessionId, firstOutputAt: null } : null;
          // A resume never asks for a copy or auto mode.
          setLaunchAsks({
            sid: sessionId,
            agent: agent === "codex" || agent === "antigravity" ? agent : "claude",
            copy: false,
            auto: false,
            remoteControl: resumeRc === true,
            model: false,
          });
        }
        return;
      }

      // Reattach relaunch with nowhere to resume into (the registry row
      // itself never recorded a cwd) — falls through to the fresh-launch
      // branch below same as before this fix, but say so loudly: this is
      // the ONE gap the reattach fix (task 27d19c68) doesn't close, and it
      // must stay visible rather than silently look identical to a normal
      // fresh mint in the logs.
      if (trigger === "attach-existing") {
        logger.warn(
          "Terminal reattach relaunch has no recorded cwd and no conversation id — falling back to fresh-launch deep link (will not resume)",
          { sessionId },
        );
        // Never silent: there is no conversation to pick up, so say it started fresh.
        toast.info("Couldn't find your earlier conversation, so this started a fresh session.");
      }

      // Task 5c8969cc: computed once — the link and the early-exit tracking
      // below must agree on whether this launch asked for Remote Control.
      const freshRc = remoteControlForLaunch({ requested: opts?.remoteControl === true, isResume: false });
      let link: string;
      let urlChars = 0;
      let hasCwd = false;
      let droppedCwd = false;
      let helperTokenDroppedForBudget = false;
      try {
        const { essentials, cwd } = resolveLaunchPromptParts();
        if (!essentials) {
          // Only reachable for a resume-shaped payload that somehow bypassed
          // the branch above — defensive, never expected in practice (see
          // BrowserLaunchPayload's doc: essentials is optional ONLY for resume).
          logger.error("Terminal deep-link build failed", { reason: "missing_essentials" });
          setLaunchPhase("helper-timeout");
          return;
        }
        hasCwd = !!cwd;
        // Budget the prompt against the vibecodes:// URL ceiling via
        // buildBoundedDeepLink (FIX A, QA BUG A) — the SAME shared helper the
        // claude-cli:// deep link uses. It routes through fitCompactEssentials
        // so the essentials degrade cleanly against the budget, and ALSO
        // guarantees the fired URL is never over-cap when `cwd` ITSELF (not
        // just the prompt) is long enough to blow the cap alone — the
        // vibecodes:// `prompt=` param key is only present once the prompt is
        // non-empty, so `promptKeyOverhead` reserves room for it up front
        // (mirrors the manual `- "&prompt=".length` this replaces).
        const buildWithHelperToken = (linkHelperToken: string | undefined) => buildBoundedDeepLink({
          essentials,
          cwd,
          cap: MAX_LAUNCH_URL_LENGTH,
          promptKeyOverhead: "&prompt=".length,
          // Nick, 29 Aug 2026: the folder is NEVER traded away to make the
          // prompt fit. The old default ladder dropped `cwd=` from a
          // personal-finance-board launch whose full prompt missed the cap by
          // 56 chars; the bridge then spawned claude at `/`, the agent cd'd
          // into the VibeCodes checkout and recorded THAT as the board's
          // folder. With "keep", the prompt shrinks around the folder
          // (compact work step, then head only) and a path that can't fit at
          // all gets the "path too long" toast below instead of a launch.
          cwdPolicy: "keep",
          // Nick, 3 Sep 2026: buildLaunchDeepLink encodes `prompt=` with
          // spaces as `+` (encodePromptParam), so measure candidates the same
          // way — otherwise the ladder degrades against a ~340-char-larger
          // estimate and still drops the work step it now has room for.
          promptMeasure: formEncodedLength,
          buildLink: ({ prompt, cwd: linkCwd }) =>
            buildLaunchDeepLink({
              relay: relayBaseUrl(),
              session: sessionId,
              token: bridgeToken,
              helperToken: linkHelperToken,
              cwd: linkCwd,
              prompt,
              cols: dims?.cols,
              rows: dims?.rows,
              // Task c4ca2d95: fresh-launch only — the resume branch above
              // never reaches this call.
              model: opts?.model,
              // FR-4: the Codex reasoning effort, paired with `model` for a
              // fresh Codex launch. Same fresh-launch-only posture as `model`.
              effort: opts?.effort,
              // Task d3de150c: same fresh-launch-only posture as `model`.
              permissionMode: opts?.permissionMode,
              // Concurrent-terminal isolation (QA-flagged fix): this destination
              // IS our own bridge (unlike the claude-cli:// scheme), so it can
              // actually act on `essentials.isolate` — firing the launch with
              // `worktree: true` makes the bridge append Claude Code's native
              // `--worktree <name>` flag (terminal/bridge/src/resume-cmd.js)
              // instead of the old advisory prompt text. Same fresh-launch-only
              // posture as model/permissionMode above — a resume never reaches
              // this call, and Claude Code's own `--resume` already reopens
              // whatever worktree the session originally spawned in.
              //
              // Gated on `!!linkCwd`, NOT just `essentials.isolate`. Under
              // `cwdPolicy: "keep"` (above) the folder is never dropped, so
              // this is belt-and-braces now — but it stays: buildBoundedDeepLink
              // calls THIS closure with the exact params of the candidate it's
              // measuring, and the bridge (terminal/bridge/src/index.js) reads
              // the folder from the `cwd` QUERY PARAM ONLY. Firing `--worktree`
              // with no real `cwd` left the bridge at `process.cwd()` (`/` for
              // a helper-forked process), and Claude Code refuses to start
              // there ("Can only use --worktree in a git repository, but / is
              // not a git repository").
              //
              // AND gated on `opts.isolate` — the mint route's "another of
              // your sessions is already live on this board" answer (see
              // session/route.ts (c.7)). `essentials.isolate` only says a
              // known folder COULD be shared; whether it actually IS shared
              // right now is what decides. Isolating every launch put even a
              // lone first session in a throwaway `.claude/worktrees/<id>`
              // copy, which then got recorded as the project folder and sent
              // every later launch there too (Nick, 28 Aug 2026).
              worktree: essentials.isolate && !!linkCwd && opts?.isolate === true,
              // Codex support (FR-1, implementation slice 2) — the payload
              // carried through resolveLaunchPromptParts() below (which
              // reads promptPartsRef.current, itself the BrowserLaunchPayload
              // the launch button/chooser built). Absent/"claude" is dropped
              // entirely by buildLaunchDeepLink (byte-identical link, AC-1).
              agent: (promptPartsRef.current?.agent === "codex" || promptPartsRef.current?.agent === "antigravity" ? promptPartsRef.current?.agent : undefined),
              // Task 5c8969cc: off = field omitted (byte-identical).
              remoteControl: freshRc,
            }),
        });
        let result = buildWithHelperToken(effectiveHelperToken);
        // Nick, 3 Sep 2026: a task-card launch went out with NO "Work this
        // task" step — the prompt had degraded to head-only around both
        // 283-char tokens. The helperToken is the one optional, ~290-char
        // thing on this link: it only (re)establishes the helper's standing
        // control connection, which the helper also does on its own from
        // its persisted credentials (2s→30s backoff). Losing the task id has
        // no recovery path at all. So if the work step didn't survive WITH
        // the helper token, rebuild without it before accepting any prompt
        // degradation — deterministic, unlike the <30s status-freshness
        // skip above, which made the same click succeed or fail depending
        // on how recently the dock had polled the helper.
        // Task b563f4da: also rebuild when the launch was REFUSED with the
        // token — the agent-guide step makes the required setup larger. The
        // cap was raised so realistic launches keep the token; this is the
        // fallback for longer-than-realistic folders/titles.
        if (
          effectiveHelperToken &&
          (!result.ok || !promptCarriesWorkStep(result.url, essentials.work))
        ) {
          const withoutHelperToken = buildWithHelperToken(undefined);
          if (withoutHelperToken.ok) {
            result = withoutHelperToken;
            helperTokenDroppedForBudget = true;
          }
        }
        if (!result.ok) {
          logger.error("Terminal deep-link build failed", {
            reason: essentials.guideStep ? "required_setup_too_long" : "path_too_long",
          });
          // A guide launch refuses rather than fire partial setup (design:
          // "Launch refusal copy"). The copy-command fallback doesn't carry
          // the guide policy, so the design's shorter-folder-only copy applies.
          toast.error(
            essentials.guideStep
              ? GUIDE_LAUNCH_REFUSAL_MESSAGE
              : "Project path too long to launch — open the folder manually and run Claude Code there",
          );
          setLaunchPhase("helper-timeout");
          return;
        }
        link = result.url;
        droppedCwd = result.droppedCwd;
        urlChars = link.length;
      } catch (err) {
        logger.error("Terminal deep-link build failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        setLaunchPhase("helper-timeout");
        return;
      }
      // redactDeepLinkToken elides BOTH the token (secret) and the prompt (user
      // content); the cwd (a local filesystem path) is stripped here too — only
      // its PRESENCE and the prompt's length are logged.
      logger.info("Terminal firing launch deep link", {
        sessionId,
        trigger,
        url: redactDeepLinkToken(link).replace(/([?&]cwd=)[^&]*/g, "$1***"),
        urlChars,
        hasCwd,
        droppedCwd,
        // Launch-link size fix (board task d40ce211): whether this fire
        // omitted `helperToken` because the helper was recently confirmed
        // connected — see shouldSkipHelperToken's doc.
        helperTokenOmitted: skipHelperToken || helperTokenDroppedForBudget,
        // Nick, 3 Sep 2026: omitted specifically to keep the work step whole.
        helperTokenDroppedForBudget,
      });
      if (!openLaunchLinkAndArmTimeout(link)) setLaunchPhase("helper-timeout");
      else {
        rcLaunchRef.current = freshRc === true ? { sessionId, firstOutputAt: null } : null;
        const launched = promptPartsRef.current?.agent;
        setLaunchAsks({
          sid: sessionId,
          agent: launched === "codex" || launched === "antigravity" ? launched : "claude",
          copy: opts?.isolate === true,
          auto: opts?.permissionMode === "auto",
          remoteControl: freshRc === true,
          model: !!opts?.model,
        });
      }
    },
    [resolveLaunchPromptParts, openLaunchLinkAndArmTimeout, currentLaunchDims],
  );
  fireLaunchDeepLinkRef.current = fireLaunchDeepLink;

  // Card f4be2981 stage 2: every change of what this tab shows, with why.
  useEffect(() => {
    if (!enabled) return;
    recordSessionEvent(state.sessionId, "state", {
      status: state.status,
      errorKind: state.errorKind ?? null,
      endedReason: state.endedReason ?? null,
      helper: helperVersionRef.current,
    });
  }, [enabled, state.status, state.sessionId, state.errorKind, state.endedReason]);

  // Card 63a60792: how a setup session ended (outcome only, once per session).
  const setupResultSentRef = useRef<string | null>(null);
  useEffect(() => {
    const run = setupActionRef.current;
    if (!run || state.status !== "session-ended" || !state.sessionId) return;
    const reason = state.endedReason;
    if (!reason || !reason.startsWith("setup-") || setupResultSentRef.current === state.sessionId) return;
    setupResultSentRef.current = state.sessionId;
    posthogRef.current?.capture("terminal_setup_result", { agent: run.agent, action: run.action, outcome: reason });
  }, [state.status, state.sessionId, state.endedReason]);

  const clearAutoRetry = useCallback(() => {
    if (autoRetryTimerRef.current) clearTimeout(autoRetryTimerRef.current);
    autoRetryTimerRef.current = null;
  }, []);

  const teardownSocket = useCallback(() => {
    clearConnectTimer();
    clearAutoRetry();
    // Cancel any in-flight grace-window reconnect loop / degrade wait, and reset the
    // reconnect budget. Nulling the socket's handlers below means a teardown-initiated
    // close never re-triggers the reconnect loop (only genuine drops do).
    clearReconnectTimer();
    clearDegradeTimer();
    if (e2eeGraceTimerRef.current) {
      clearTimeout(e2eeGraceTimerRef.current);
      e2eeGraceTimerRef.current = null;
    }
    reconnectDeadlineRef.current = 0;
    reconnectAttemptRef.current = 0;
    setPeerDegraded(false);
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* already closing */
      }
    }
  }, [clearConnectTimer, clearAutoRetry, clearReconnectTimer, clearDegradeTimer]);

  // Open (or RE-open) the BROWSER leg to the relay and wire its handlers. Shared by
  // connect() (fresh session) and the grace-window reconnect loop (same sid, retained
  // token — NO re-mint). `reconnect` skips the hard 30s connect-timeout→error: while
  // reconnecting the grace-window scheduler bounds the retries instead.
  const openBrowserLeg = useCallback(
    (sessionId: string, browserToken: string, opts?: { reconnect?: boolean }) => {
      const reconnect = opts?.reconnect ?? false;
      const url = buildRelayUrl(relayBaseUrl(), sessionId, browserToken);
      // Card 3746b312 (frozen typing): retire any socket this tab still holds
      // BEFORE replacing it. "Reconnect now" pressed while the auto-retry
      // socket was still opening used to leave BOTH wired: the relay then
      // preempted the older one (4001), whose onclose flipped the tab to the
      // "taken over" error and nulled wsRef — while the newer socket kept
      // streaming output. Output showed, keystrokes (which need wsRef) went
      // nowhere. Unwire first so its eventual close can't drive this tab.
      const previous = wsRef.current;
      if (previous) {
        wsRef.current = null;
        previous.onopen = previous.onmessage = previous.onclose = previous.onerror = null;
        try {
          previous.close();
        } catch {
          /* already closing */
        }
        logger.info("Terminal relay socket retired before reopening", { sessionId, reconnect });
      }
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch (err) {
        logger.error("Terminal relay socket open failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        dispatch({ type: "closed", code: 1006 });
        return;
      }
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;
      // A same-sid reopen is a RE-attach to a running agent → repaint once it
      // connects (card e5a062a3). Never cleared here: a non-reconnect open may
      // itself be a reattach (attachToExisting / fresh-attach-reset set it).
      if (reconnect) redrawOnConnectedRef.current = true;
      // Terminal P2 (E2EE, FR-4): every fresh attach (a real reconnect, a
      // pop-out reattach, or the very first open) gets its own encryptor/
      // decryptor pair, reset here — a decryptor pinned to the PREVIOUS
      // attach's attachId would reject every frame on this new one. Real
      // objects are only built once this attach's bridge announces `e2ee`
      // capability (see the bridge-version frame handler below); until then
      // (or if it never does — Phase A fallback) this session runs plaintext.
      e2eeEncRef.current = null;
      e2eeDecRef.current = null;
      e2eeActivatedSidRef.current = null;
      setBridgeE2ee(false);
      // Fresh socket → fresh watchdog: disarm until ITS first hb-ack and restart
      // the silence clock (an inherited stale stamp must never condemn a new leg).
      hbArmedRef.current = false;
      lastInboundAtRef.current = Date.now();

      if (!reconnect) {
        connectTimerRef.current = setTimeout(() => {
          dispatch({ type: "connect-timeout" });
          teardownSocket();
        }, CONNECT_TIMEOUT_MS);
      }

      // Every handler below ignores a socket that is no longer this tab's
      // current one (card 3746b312) — belt-and-braces with the retire step
      // above and teardownSocket's unwiring, so a stale leg can never flip the
      // tab's state or null the live socket out from under the keyboard.
      ws.onopen = () => {
        if (ws !== wsRef.current) return;
        clearConnectTimer();
        recordSessionEvent(sessionId, "socket.open", { reconnect, helper: helperVersionRef.current });
        setCarryOnStatus({});
        setCarryOnEpoch((e) => e + 1);
        dispatch({ type: "relay-open" });
        // No sendResize() retry here (fix/terminal-dock-cold-launch-resize): OPEN
        // means the socket reached the relay, but the bridge/peer may not be
        // attached yet, so decideResize would just "defer" again — a wasted call.
        // The connected-transition effect (see sendResize's call sites) is the one
        // retry that matters: it fires once reachability is actually true.

        // Terminal P2 (E2EE, FR-5) — Phase B fail-closed. Always a no-op today
        // (e2eeRequiredRef is only ever true if TERMINAL_E2EE_REQUIRED is
        // flipped on server-side, which this task deliberately does not do).
        // Gives negotiation a bounded window (the bridge's own bridge-version
        // announce/relay-forward round trip) before deciding: if this attach
        // is still missing a working E2EE pairing once it elapses, the
        // session must end distinctly — never silently run plaintext when
        // the flag is on.
        if (e2eeGraceTimerRef.current) clearTimeout(e2eeGraceTimerRef.current);
        if (e2eeRequiredRef.current) {
          e2eeGraceTimerRef.current = setTimeout(() => {
            e2eeGraceTimerRef.current = null;
            const policy = decideE2eePolicy({
              required: e2eeRequiredRef.current,
              browserHasKey: sessionKeyBytesRef.current !== null,
              bridgeE2ee: e2eeDecRef.current !== null,
            });
            if (policy === "fail-closed") {
              logger.error("Terminal E2EE required but negotiation failed — ending session", { sessionId });
              try {
                wsRef.current?.close(4011, "e2ee-required-negotiation-failed");
              } catch {
                /* already closing */
              }
            }
          }, E2EE_NEGOTIATION_GRACE_MS);
        }
      };
      ws.onmessage = (ev) => {
        if (ws !== wsRef.current) return;
        // ANY inbound frame proves the link carried something just now — feed the
        // silent-link watchdog before any classification.
        lastInboundAtRef.current = Date.now();
        // TEXT = relay control frame on the BROWSER leg. The grace-window notices
        // arrive here (the R1 `attached` frame goes to the bridge leg only).
        if (typeof ev.data === "string") {
          if (isHeartbeatAckFrame(ev.data)) {
            // The relay's liveness echo — arm the watchdog for THIS socket. Never
            // written to the xterm and never logged as content.
            hbArmedRef.current = true;
            return;
          }
          if (isBridgeVersionFrame(ev.data)) {
            // The relay only replays this to a browser leg while a bridge is
            // genuinely attached — proof the bridge is live, so a pending
            // reattach relaunch must not fire (it would fork a 2nd bridge and
            // kill this one).
            cancelPendingRelaunch("bridge-version");
            // Card 6b2cb8ac (cause F): the bridge's hello is proof the helper
            // on this Mac answered — clear the 8s "Couldn't reach the helper"
            // timer now. It used to be cleared only by PTY bytes, so an agent
            // that died at once (0 bytes) showed that message although the
            // helper had answered.
            clearHelperTimer();
            removeLaunchIframe();
            setLaunchPhase("idle");
            // The bridge announced its helper version (2a) — never written to the
            // xterm; the dock decides whether it's stale enough to nudge
            // (src/lib/terminal/helper-version.ts). A malformed `v` parses to null,
            // which leaves helperVersion at whatever it already was (never
            // regresses a known-good value to "unknown").
            const v = parseBridgeVersionFrame(ev.data);
            if (v) {
              if (helperVersionRef.current !== v) recordSessionEvent(sessionId, "bridge.version", { v });
              setHelperVersion(v);
              helperVersionRef.current = v;
            }
            // Card ea6519ad: auto mode the installed program can't do was left out.
            if (parseBridgeVersionDropped(ev.data).includes("auto")) setAutoAccept(false);
            // Machine identity (Nick's sign-off change 2): the SAME frame
            // optionally carries the bridge's hostname. Recorded once per
            // session (see machineIdentityAnnouncedSidRef's doc) — (1) ADDED
            // to this browser's remembered set of every hostname it has seen
            // (machine-identity.ts, read by the chooser's Recent filter — one
            // Mac can report more than one name across networks, so this
            // accumulates rather than overwrites; accumulating is idempotent,
            // so re-announcing an already-known name on a later session is
            // harmless and the once-per-session guard below is purely to
            // avoid redundant work, not correctness), and (2) a best-effort
            // PATCH onto the registry row so OTHER browsers can filter
            // against it too. Never awaited/blocking — an old bridge that
            // omits `host` simply never triggers this (parses to null,
            // nothing to record).
            const host = parseBridgeVersionHost(ev.data);
            if (host && machineIdentityAnnouncedSidRef.current !== sessionId) {
              machineIdentityAnnouncedSidRef.current = sessionId;
              // Card 6b2cb8ac: only a session launched from this browser runs
              // on this browser's Mac (see launchedHereSidRef). The registry
              // PATCH below still records every session's machine.
              if (launchedHereSidRef.current === sessionId) addMachineIdentity(host);
              void fetch(`/api/terminal/session/${encodeURIComponent(sessionId)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ machineLabel: host }),
              }).catch(() => {});
            }
            // Exact-conversation Resume (rework 5): the SAME frame optionally
            // carries the id of the claude conversation this bridge just
            // spawned/resumed. Best-effort PATCH onto the registry row (same
            // once-per-session guard as machine identity above) so a FUTURE
            // Resume of this row can pass `--resume <id>` instead of falling
            // back to `--continue` — never awaited/blocking, and an old
            // bridge that omits `conv` simply never triggers this.
            const conv = parseBridgeVersionConv(ev.data);
            if (conv && (ownConversationRef.current?.sid !== sessionId || ownConversationRef.current.id !== conv)) {
              ownConversationRef.current = { sid: sessionId, id: conv };
              // Bug A: the bridge's own announcement is the authoritative id —
              // supersedes whatever `claudeSessionId` was seeded with at
              // connect()-time (a carried resumeId, or null).
              setClaudeSessionId(conv);
              void fetch(`/api/terminal/session/${encodeURIComponent(sessionId)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ claudeSessionId: conv }),
              }).catch(() => {});
            }
            // Terminal P2 (E2EE, FR-4/FR-5): activate once per attach — the
            // frame can be re-sent (e.g. a later field updates), so guard on
            // e2eeActivatedSidRef the same way host/conv guard on their own
            // "once per session" refs above. Only ever builds NEW encryptor/
            // decryptor instances (never reused across attaches).
            const e2ee = parseBridgeVersionE2ee(ev.data);
            if (e2ee && sessionKeyBytesRef.current && e2eeActivatedSidRef.current !== sessionId) {
              e2eeActivatedSidRef.current = sessionId;
              setBridgeE2ee(true);
              e2eeEncRef.current = new FrameEncryptor(sessionKeyBytesRef.current, DIRECTION_BROWSER_TO_BRIDGE, sessionId);
              e2eeDecRef.current = new FrameDecryptor(sessionKeyBytesRef.current, DIRECTION_BRIDGE_TO_BROWSER, sessionId);
            } else if (e2ee && !sessionKeyBytesRef.current) {
              // Pop-out fix (2 Sep 2026): the bridge encrypts everything, and
              // this attach has no key (a hand-off that dropped it — the
              // pre-fix pop-out payload did exactly that). Running on would
              // paint raw ciphertext into xterm and, worse, send the next
              // keystroke as plaintext, which the bridge treats as a
              // verification failure and shuts claude down. Fail closed here
              // instead, with the "couldn't set up the secure link" state.
              logger.error("Terminal bridge announced E2EE but this attach has no session key — closing", { sessionId });
              try {
                wsRef.current?.close(E2EE_CLOSE.REQUIRED_NEGOTIATION_FAILED, "e2ee-key-missing");
              } catch {
                /* already closing */
              }
            }
            return;
          }
          if (isBridgeCwdFrame(ev.data)) {
            // Card 6b2cb8ac: the bridge resolved the project folder on the Mac
            // (and already recorded it server-side) — this tab's folder for
            // Resume and the header. No PATCH needed.
            const cwd = parseBridgeCwdFrame(ev.data);
            if (cwd) setSessionCwd(cwd);
            return;
          }
          if (isCarryOnStatusFrame(ev.data)) {
            // Card 1145: the Mac app's report on a carry-on request (held /
            // delivered / ...). Never written to the terminal. A forged one can
            // only show or hide a bar; it can never type anything.
            const m = parseCarryOnStatusFrame(ev.data);
            if (m) setCarryOnStatus((prev) => ({ ...prev, [`${m.stepId}@${m.at}`]: m }));
            return;
          }
          if (isMsgCountFrame(ev.data)) {
            // Card 8d85be83: messages from other sessions reached this one.
            // The dock turns it into the tab's "message" label.
            const n = parseMsgCountFrame(ev.data);
            if (n !== null) setReachedCount({ sid: sessionId, n });
            return;
          }
          if (isSessionNamedFrame(ev.data)) {
            // Card e90cd22f: the session named itself. The frame carries no
            // name; whoever shows this tab re-reads the session list.
            onSessionNamedRef.current?.();
            return;
          }
          if (isPeerDegradedFrame(ev.data)) {
            // Our peer (the bridge) dropped; the relay is HOLDING the session. Keep
            // the terminal, show a subtle hint, and bound the wait to the grace window.
            setPeerDegraded(true);
            recordSessionEvent(sessionId, "peer.degraded", {
              helper: helperVersionRef.current,
              longHold: supportsLongHold(helperVersionRef.current),
            });
            // Helper 0.3.34+ keeps the agent alive and the relay holds the session with
            // no time limit, so there is no 90s countdown to wait out (card f4be2981).
            if (!supportsLongHold(helperVersionRef.current) && !degradeTimerRef.current) {
              degradeTimerRef.current = setTimeout(() => {
                degradeTimerRef.current = null;
                setPeerDegraded(false);
                recordSessionEvent(sessionId, "gave-up.peer-degraded-timer", { helper: helperVersionRef.current });
                dispatch({ type: "reconnect-exhausted" });
                notifyRegistryEndedRef.current(pairRef.current?.sessionId);
                try {
                  wsRef.current?.close(1000, "reconnect-grace-expired");
                } catch {
                  /* already closing */
                }
              }, RECONNECT_GRACE_MS);
            }
          } else if (isPeerReattachedFrame(ev.data)) {
            // The pair is whole again inside the window — resume. Proves the pipe is
            // restored even before the next byte, so drop back to connected + reset
            // the reconnect budget (a scenario-1 already-connected leg no-ops).
            cancelPendingRelaunch("peer-reattached");
            recordSessionEvent(sessionId, "peer.reattached");
            clearDegradeTimer();
            // The pair is whole again after a gap — repaint (card e5a062a3).
            // Already "connected" → the connected-transition effect won't
            // re-fire, so nudge directly (after the dispatch below lands).
            redrawOnConnectedRef.current = true;
            if (statusRef.current === "connected") setTimeout(() => nudgeRedraw(), 0);
            setPeerDegraded(false);
            reconnectDeadlineRef.current = 0;
            reconnectAttemptRef.current = 0;
            // Terminal P2 (E2EE) reconnect fix (1–2 Sep 2026 incident): the
            // pair became whole again, which includes the BRIDGE having
            // reconnected on its own (missed pongs, Wi-Fi blip) while this
            // socket stayed up — it rekeyed to a fresh attachId, and so must
            // we: a fresh encryptor so the bridge's fresh decryptor follows
            // us, a fresh decryptor so we follow it. The bridge does the same
            // on this frame. Frames still in flight under the previous attach
            // are dropped by FrameDecryptor, never fatal. Only once this
            // attach has actually negotiated E2EE (both objects exist).
            if (e2eeDecRef.current && e2eeEncRef.current && sessionKeyBytesRef.current) {
              e2eeEncRef.current = new FrameEncryptor(sessionKeyBytesRef.current, DIRECTION_BROWSER_TO_BRIDGE, sessionId);
              e2eeDecRef.current = new FrameDecryptor(sessionKeyBytesRef.current, DIRECTION_BRIDGE_TO_BROWSER, sessionId);
            }
            dispatch({ type: "data" });
          }
          return;
        }
        // BINARY = opaque PTY bytes → the bridge is streaming; the link is HEALTHY.
        // Clear the launch nudges, mark paired on first success, and reset every
        // reconnect/degrade timer + budget so a later drop starts a fresh window.
        const markLinkHealthyAndWrite = (plaintext: Uint8Array) => {
          cancelPendingRelaunch("pty-bytes");
          ptyBytesSeenSidRef.current = sessionId;
          clearHelperTimer();
          removeLaunchIframe();
          setLaunchPhase("idle");
          clearDegradeTimer();
          setPeerDegraded(false);
          reconnectDeadlineRef.current = 0;
          reconnectAttemptRef.current = 0;
          if (!pairedRef.current) {
            markBrowserPaired();
            setPaired(true);
          }
          dispatch({ type: "data" });
          // Task 5c8969cc: first PTY output of a Remote Control launch — the
          // early-exit hint measures from here.
          const r = rcLaunchRef.current;
          if (r && r.sessionId === sessionId && r.firstOutputAt === null) r.firstOutputAt = Date.now();
          termRef.current?.write(plaintext);
          // Reload-reattach instant-continue (design item 5): mark the buffer
          // dirty so the periodic snapshot effect below has something new to
          // save next tick.
          snapshotDirtyRef.current = true;
        };
        // Terminal P2 (E2EE, FR-5): once this attach's decryptor is active,
        // EVERY binary frame must verify before anything is trusted — a
        // failure (tamper, replay, wrong key, cross-direction reflection)
        // fails closed: the frame is NEVER written to xterm, and the socket
        // is closed with a distinct reason rather than silently dropped or
        // downgraded to plaintext.
        if (e2eeDecRef.current) {
          const dec = e2eeDecRef.current;
          void dec
            .decrypt(new Uint8Array(ev.data as ArrayBuffer))
            .then((plaintext) => {
              // `null` = an in-flight frame from a bridge attach this decryptor
              // has moved past (the bridge rekeyed after a reconnect; this
              // frame predates it). Nothing to write — and NOT a failure.
              if (plaintext === null) return;
              // Decryption is async: the socket may have been replaced meanwhile.
              if (ws !== wsRef.current) return;
              markLinkHealthyAndWrite(plaintext);
            })
            .catch((err) => {
              // A stale socket's failure must not close the CURRENT one.
              if (ws !== wsRef.current) return;
              logger.error("Terminal E2EE frame verification failed — closing session", {
                sessionId,
                error: err instanceof PtyCryptoError ? err.message : String(err),
              });
              try {
                ws.close(4010, "e2ee-verify-failed");
              } catch {
                /* already closing */
              }
            });
          return;
        }
        markLinkHealthyAndWrite(new Uint8Array(ev.data as ArrayBuffer));
      };
      ws.onerror = () => {
        logger.warn("Terminal relay socket error", { sessionId, current: ws === wsRef.current });
      };
      ws.onclose = (ev) => {
        const current = ws === wsRef.current;
        // Card 3746b312: every close, with whether it was this tab's live
        // socket — the evidence a future "froze / taken over" report needs.
        logger.info("Terminal relay socket closed", { sessionId, code: ev.code, reason: ev.reason, current });
        recordSessionEvent(sessionId, "socket.closed", {
          code: ev.code,
          reason: ev.reason,
          current,
          wasClean: ev.wasClean,
          prior: statusRef.current,
          helper: helperVersionRef.current,
        });
        if (!current) return;
        clearConnectTimer();
        wsRef.current = null;
        // Bug fix (regression backfill): how long we've actually been trying to
        // reattach — the one signal mapCloseCode's BAD_TOKEN case has to tell a
        // genuine away-for-a-while gap from a live refusal happening right now
        // (see that case's own doc). 0 outside a reconnect loop (deadline unset).
        const sinceDisconnectMs =
          reconnectDeadlineRef.current > 0
            ? Math.max(0, Date.now() - (reconnectDeadlineRef.current - RECONNECT_GRACE_MS))
            : 0;
        dispatch({
          type: "closed",
          code: ev.code,
          reason: ev.reason,
          sinceDisconnectMs,
          // Card 6b2cb8ac old-helper rule inputs (connection.ts reducer).
          ptyBytesSeen: ptyBytesSeenSidRef.current === sessionId,
          helperVersion: helperVersionRef.current,
        });
        // Grace-window reconnect: a transient drop AFTER a live stream (PEER_GONE /
        // abnormal 1006) is recoverable → keep reattaching within the window. Any
        // terminal / clean-end code maps to a non-disconnected state and stops here.
        // A teardown-initiated close nulled these handlers, so it never reaches this.
        const mapped = mapCloseCode(ev.code, ev.reason, statusRef.current, sinceDisconnectMs);
        recordSessionEvent(sessionId, "socket.closed.mapped", {
          code: ev.code,
          to: mapped.status,
          errorKind: mapped.errorKind,
          endedReason: mapped.endedReason,
          sinceDisconnectMs,
        });
        if (mapped.status === "disconnected") scheduleReconnectRef.current();
        // Bug fix (regression backfill): a refused reconnect read as a genuine
        // ended-while-away close (BAD_TOKEN past BAD_TOKEN_CALM_THRESHOLD_MS —
        // see mapCloseCode) is just as much an automatic, non-user-initiated
        // ending as reconnect-exhausted — tell the server now, same reasoning.
        if (mapped.status === "session-ended" && mapped.endedReason === "reconnect-failed") {
          notifyRegistryEndedRef.current(pairRef.current?.sessionId);
        }
      };
    },
    [teardownSocket, clearConnectTimer, clearHelperTimer, removeLaunchIframe, clearDegradeTimer, nudgeRedraw],
  );

  // Drive the grace-window reconnect loop: reattach to the SAME sid with the retained
  // browser token, with jittered exponential backoff, bounded purely by the grace
  // window (the relay waives token expiry for a same-owner reattach to a live
  // session, so an AGED session reconnects too — fix/terminal-expired-reattach).
  // When the window is spent with no reattach, end honestly (reconnect-exhausted →
  // the calm "session ended, start a new one" overlay). No re-mint, no deep link —
  // a bounded, silent reattach.
  const scheduleReconnect = useCallback(() => {
    clearDegradeTimer();
    const p = pairRef.current;
    const now = Date.now();
    if (reconnectDeadlineRef.current === 0) reconnectDeadlineRef.current = now + RECONNECT_GRACE_MS;
    // Card f4be2981: with a long-hold helper the session is kept until the user ends
    // it (or the 24h backstop), so the browser never gives up on a clock. Timers
    // freeze while the Mac sleeps, which is exactly why a deadline cannot be used.
    const longHold = supportsLongHold(helperVersionRef.current);
    if (!p || (!longHold && now >= reconnectDeadlineRef.current)) {
      recordSessionEvent(p?.sessionId, "gave-up.reconnect-window", {
        noPair: !p,
        helper: helperVersionRef.current,
        attempts: reconnectAttemptRef.current,
      });
      reconnectDeadlineRef.current = 0;
      reconnectAttemptRef.current = 0;
      dispatch({ type: "reconnect-exhausted" });
      notifyRegistryEndedRef.current(p?.sessionId);
      return;
    }
    const attempt = reconnectAttemptRef.current++;
    const delay = reconnectBackoffMs(attempt, longHold);
    recordSessionEvent(p.sessionId, "reconnect.scheduled", { attempt, delay, longHold, helper: helperVersionRef.current });
    clearReconnectTimer();
    reconnectTimerRef.current = setTimeout(() => {
      const pp = pairRef.current;
      if (!pp || (!supportsLongHold(helperVersionRef.current) && Date.now() >= reconnectDeadlineRef.current)) {
        recordSessionEvent(pp?.sessionId, "gave-up.reconnect-window-timer", { noPair: !pp, helper: helperVersionRef.current });
        reconnectDeadlineRef.current = 0;
        reconnectAttemptRef.current = 0;
        dispatch({ type: "reconnect-exhausted" });
        notifyRegistryEndedRef.current(pp?.sessionId);
        return;
      }
      openBrowserLeg(pp.sessionId, pp.browserToken, { reconnect: true });
    }, delay);
  }, [openBrowserLeg, clearReconnectTimer, clearDegradeTimer]);
  scheduleReconnectRef.current = scheduleReconnect;

  // ── wake / unlock / network-back: reattach at once (card f4be2981) ─────────
  // While disconnected, the backoff timer may be 30s long, or frozen by a sleep.
  // On the tab becoming visible, the network coming back, or a clock jump (the
  // computer slept), drop the wait and reattach to the SAME session right now.
  useEffect(() => {
    if (!enabled || state.status !== "disconnected") return;
    const reattachNow = (trigger: string) => {
      if (statusRef.current !== "disconnected") return;
      const p = pairRef.current;
      if (!p) return;
      recordSessionEvent(p.sessionId, "reconnect.wake", { trigger });
      clearReconnectTimer();
      reconnectAttemptRef.current = 0;
      openBrowserLeg(p.sessionId, p.browserToken, { reconnect: true });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reattachNow("visible");
    };
    let lastTick = Date.now();
    const tick = setInterval(() => {
      const now = Date.now();
      const jumped = now - lastTick > CLOCK_JUMP_MS;
      lastTick = now;
      if (jumped) reattachNow("clock-jump");
    }, 5_000);
    document.addEventListener("visibilitychange", onVisible);
    const onOnline = () => reattachNow("online");
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [enabled, state.status, openBrowserLeg, clearReconnectTimer]);

  // ── "Still waiting for your Mac" (card f4be2981, decision 2) ──────────────
  // Only when our own link is up and the Mac is the missing piece. Never ends
  // the session; it only changes the wording and offers End session.
  useEffect(() => {
    if (!peerDegraded || state.status !== "connected") {
      setLongWait(false);
      return;
    }
    const since = Date.now();
    const check = () =>
      setLongWait(
        shouldShowLongWait({
          waitingSince: since,
          now: Date.now(),
          visible: typeof document === "undefined" || document.visibilityState === "visible",
          online: typeof navigator === "undefined" || navigator.onLine !== false,
          browserLinkUp: true,
        }),
      );
    const id = setInterval(check, 5_000);
    return () => clearInterval(id);
  }, [peerDegraded, state.status]);

  // ── silent-link watchdog (fix/terminal-dock-heartbeat) ─────────────────────
  // The watchdog verdict landed: the socket still LOOKS open but nothing inbound
  // (PTY bytes or hb-acks) arrived for the whole silence threshold — a silent link
  // death (wifi off / network switch; macOS never RSTs, so no close event ever
  // fires). Tear down the ZOMBIE socket exactly like teardownSocket's socket step
  // — null the handlers FIRST so its eventual close can't double-drive the state —
  // then route into the EXISTING reattach machinery: disconnected + the
  // grace-window reconnect loop (same sid, retained token, no re-mint).
  const declareLinkSilent = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* already closing */
      }
    }
    clearDegradeTimer();
    setPeerDegraded(false);
    dispatch({ type: "link-silent" });
    scheduleReconnectRef.current();
  }, [clearDegradeTimer]);

  // While CONNECTED: probe the relay with the app-level heartbeat every
  // HEARTBEAT_INTERVAL_MS and run the silence check every LINK_SILENT_CHECK_MS.
  // The check computes WALL-CLOCK elapsed (a hidden tab's clamped timers can only
  // delay a tick, never fake recency) and re-runs immediately when the tab becomes
  // visible or the browser flips online/offline — the moments a silent death is
  // most likely to be discovered.
  useEffect(() => {
    if (!enabled || state.status !== "connected") return;

    const sendHeartbeat = () => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(encodeHeartbeatFrame());
    };
    // Probe-before-declare (see LINK_SILENT_PROBE_MS's doc): a hidden tab's
    // throttled timers make >45 s of silence routine on a healthy socket, so a
    // crossed threshold first sends ONE heartbeat and waits LINK_SILENT_PROBE_MS
    // for anything inbound before the link is declared dead. `probeSentAt` is
    // 0 while no probe is outstanding; any inbound frame after it proves the
    // link (the next check sees lastInboundAt >= probeSentAt and clears it).
    let probeSentAt = 0;
    let probeTimer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      if (statusRef.current !== "connected") return;
      const now = Date.now();
      if (!shouldDeclareLinkSilent(lastInboundAtRef.current, now, hbArmedRef.current)) {
        probeSentAt = 0;
        if (probeTimer) {
          clearTimeout(probeTimer);
          probeTimer = null;
        }
        return;
      }
      if (probeSentAt === 0) {
        probeSentAt = now;
        logger.info("Terminal link quiet — probing before declaring it dead", {
          silentMs: now - lastInboundAtRef.current,
        });
        sendHeartbeat();
        // Re-check exactly when the probe window ends, not just on the next
        // (possibly throttled) interval tick.
        probeTimer = setTimeout(check, LINK_SILENT_PROBE_MS + 50);
        return;
      }
      if (shouldDeclareAfterProbe(lastInboundAtRef.current, probeSentAt, now)) {
        logger.warn("Terminal link silent — probe unanswered, declaring dead, reattaching", {
          silentMs: now - lastInboundAtRef.current,
          probeMs: now - probeSentAt,
        });
        probeSentAt = 0;
        declareLinkSilent();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") check();
    };

    // Probe immediately so the watchdog ARMS on the first ack instead of waiting a
    // whole interval (matters when a drop happens right after connecting).
    sendHeartbeat();
    const sendTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
    const checkTimer = setInterval(check, LINK_SILENT_CHECK_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      clearInterval(sendTimer);
      clearInterval(checkTimer);
      if (probeTimer) clearTimeout(probeTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, [enabled, state.status, declareLinkSilent]);

  // ── reload-reattach instant-continue (card cbe60db5, design item 5) ────────
  // Mirror this session's live scrollback into THIS TAB's own sessionStorage
  // while connected: every SNAPSHOT_SAVE_INTERVAL_MS (20s) if output arrived
  // since the last save (snapshotDirtyRef), and again on pagehide if there is
  // anything new. A quiet session keeps its older snapshot, which is still
  // accurate; the effect below is what says it was still open. A same-tab
  // reload within SNAPSHOT_FRESHNESS_MS (60s) then lets the dock's
  // `decideEntryBehaviour` skip the chooser and reattach automatically,
  // restoring this buffer with the "reconnected" divider (design's veto
  // note — Nick: yes).
  const doSnapshotNow = useCallback(() => {
    const sid = pairRef.current?.sessionId;
    const term = termRef.current;
    if (!sid || !term || !snapshotDirtyRef.current) return;
    const buffer = serializeScrollback(term, SCROLLBACK_TRANSFER_CAP_BYTES);
    saveSessionSnapshot(sid, buffer);
    snapshotDirtyRef.current = false;
  }, []);

  useEffect(() => {
    if (!enabled || state.status !== "connected") return;
    const interval = setInterval(doSnapshotNow, SNAPSHOT_SAVE_INTERVAL_MS);
    window.addEventListener("pagehide", doSnapshotNow);
    return () => {
      clearInterval(interval);
      window.removeEventListener("pagehide", doSnapshotNow);
    };
  }, [enabled, state.status, doSnapshotNow]);

  // Stamp this session as open here when the page goes away, quiet or not, so a
  // refresh brings back every session the tab held. "disconnected" counts too:
  // a dropped link is a common reason to refresh. A session taken over by
  // another window is in "error" (duplicate) and must not be taken back.
  useEffect(() => {
    if (!enabled || (state.status !== "connected" && state.status !== "disconnected")) return;
    const stamp = () => {
      const sid = pairRef.current?.sessionId;
      if (sid) markTabSidHeld(sid);
    };
    window.addEventListener("pagehide", stamp);
    return () => window.removeEventListener("pagehide", stamp);
  }, [enabled, state.status]);

  // Remember this tab's own sid the moment a pair is established (mint,
  // attach-existing, or a fresh-attach-reset reconnect) — independent of the
  // snapshot's own freshness. Feeds both the reload-restore set (EVERY sid
  // this tab holds — multi-terminal reload restore) and the chooser's "was
  // open in this tab" badge (session-snapshot.ts's `rememberTabSid` updates
  // the legacy last-sid slot too).
  useEffect(() => {
    if (pair?.sessionId) rememberTabSid(pair.sessionId);
  }, [pair?.sessionId]);

  // Clear this session's snapshot AND release its slot in the tab's
  // reload-restore set on any terminal end (user End, idle, max-duration, or
  // a reconnect-grace exhaustion) — a later reload must never restore a dead
  // session's output as if it were still live, nor try to reattach it.
  useEffect(() => {
    if (state.status !== "session-ended") return;
    const sid = pairRef.current?.sessionId;
    if (sid) {
      clearSessionSnapshot(sid);
      forgetTabSid(sid);
    }
  }, [state.status]);

  // ── connect (browser leg) ───────────────────────────────────────────────────
  // `autoLaunch` = the same-machine path: after minting, fire the vibecodes:// deep
  // link so the local helper attaches automatically (no copied command). Without it
  // (manual reconnect), we stay in the cross-machine "copy a command" flow. Callers
  // must gate autoLaunch behind the install-first flow (setup Connect / paired
  // auto-connect / Retry) — never on a bare "open" for an unpaired browser.
  // `autoRetry` = a rate-limited tab asking again by itself (card f33a3621).
  const connectRef = useRef<(opts: ConnectOptions & { autoRetry: true }) => void>(() => {});
  const connect = useCallback(async (opts?: ConnectOptions & { autoRetry?: boolean }) => {
    // Claim this attempt's generation. A later connect() bumps it, which makes this
    // one abort at the post-mint checkpoint below instead of racing a 2nd session.
    const gen = (connectGenRef.current = claimConnectGeneration(connectGenRef.current));
    const autoLaunch = opts?.autoLaunch ?? false;
    const autoRetry = opts?.autoRetry === true;
    if (!autoRetry) autoRetriesRef.current = 0;
    gettingBackInRef.current = false;
    ownConversationRef.current = null;
    teardownSocket();
    clearHelperTimer();
    // Reset for THIS attempt — set true below only if the mint response
    // actually carries the flag (task d3de150c). Never carried forward from
    // a previous connect() on this same tab.
    setAutoAccept(false);
    // Task 5c8969cc: same per-attempt reset for the early-exit hint.
    rcLaunchRef.current = null;
    setRemoteControlEarlyExit(false);
    // Card 63a60792: this attempt is a setup session only when asked to be.
    const setupRun = opts?.setup ? { action: opts.setup, agent: (opts.agent === "codex" || opts.agent === "antigravity" ? opts.agent : ("claude" as const)) } : null;
    setupActionRef.current = setupRun;
    setSetupAction(setupRun?.action ?? null);
    removeLaunchIframe();
    // Stuck-pairing watchdog (card cbe60db5): the ONE opt-out — a literal
    // manual connect({autoLaunch:false}) is the legitimate indefinite-wait
    // cross-machine flow, so it alone leaves this false.
    expectsAutoAttachRef.current = autoLaunch;
    setLaunchPhase(autoLaunch ? "opening" : "idle");
    // A tab trying again by itself never reopens a panel the user has closed.
    if (!autoRetry) requestExpand();
    lastDimsRef.current = "";
    // A brand-new session draws its own first screen — no redraw nudge.
    redrawOnConnectedRef.current = false;
    setHelperVersion(null);
    helperVersionRef.current = null;
    setLaunchAsks(null);
    dispatch({ type: "connect" });

    // Hook-initiated launch (no payload carried from the launch button, which
    // already did its own fresh read): re-read the recorded folders now so the
    // prompt + cwd below reflect a folder recorded since the page loaded.
    if (!promptPartsRef.current && !setupRun) {
      await refreshRecordedPaths();
      // A newer connect() started while we awaited the read → it owns the
      // outcome; don't mint a session nobody is waiting on.
      if (isConnectSuperseded(gen, connectGenRef.current)) return;
      // Codex support (design §1b, implementation slice 2) — the "Ready when
      // you are" panel's own picker calls connect() directly (no
      // launchFromBus payload precedes it, unlike every other launch
      // surface), so this is the one place `agent` is seeded onto
      // `promptPartsRef` rather than read off an already-carried payload.
      // Seeded AFTER the fresh-paths read above so this launch still gets
      // the same folder-freshness fix every other hook-initiated connect()
      // gets; only ever seeds an otherwise-still-null ref (a resume/task
      // launch that somehow also reaches here already carries its own
      // payload and is left untouched).
      // No agent named (Start again, a reconnect that has to start over): the
      // tab's own last program, never a silent switch to Claude.
      const seedAgent = opts?.agent ?? sessionAgentRef.current;
      if ((seedAgent === "codex" || seedAgent === "antigravity") && !promptPartsRef.current) {
        promptPartsRef.current = { agent: seedAgent };
      }
    }
    sessionAgentRef.current = setupRun?.agent ?? promptPartsRef.current?.agent ?? "claude";
    setSessionAgent(sessionAgentRef.current);

    let data: {
      sessionId: string;
      browserToken: string;
      bridgeToken: string;
      helperToken?: string;
      expiresAt: number;
      /** Task c4ca2d95 — the mint route's resolved effective terminal model, fresh-launch only. */
      model?: string;
      /** FR-4 — the Codex reasoning effort paired with `model` for a fresh Codex launch. */
      effort?: string;
      /** Task d3de150c — the mint route's resolved permission mode ("auto" or absent), fresh-launch only. */
      permissionMode?: string;
      /** Concurrent-session isolation — true when another of this user's sessions is already live on this board (fires `--worktree`), fresh-launch only. */
      isolate?: boolean;
      /** Task 5c8969cc — true when the user's Remote Control preference is on (never Codex); fresh AND resume. */
      remoteControl?: boolean;
      /** Terminal P2 (E2EE) — base64 256-bit session key, browser-side only (FR-1). */
      sessionKey?: string;
      /** Terminal P2 (E2EE, FR-5) — Phase B enforcement flag (see e2ee-policy.ts). */
      e2eeRequired?: boolean;
    };
    try {
      const res = await fetch("/api/terminal/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ideaId,
          ...(taskId ? { taskId } : {}),
          ...(taskTitle ? { taskTitle } : {}),
          ...(displayName ? { displayName } : {}),
          ...(autoNameRef.current ? { autoName: autoNameRef.current } : {}),
          // Card 0301fe8e: tell the mint route WHICH conversation an
          // exact-conversation Resume is about to reopen, so it can refuse
          // one that's already live and stamp the new row's id up front.
          // `promptPartsRef` is the carried launch intent (set by
          // launchFromBus before this connect() runs) — a fresh launch or
          // the legacy `--continue` resume has no `resumeId` and sends
          // nothing here.
          ...(!setupRun && promptPartsRef.current?.resumeId ? { resumeId: promptPartsRef.current.resumeId } : {}),
          // Codex support (FR-1/FR-5, implementation slice 2): tell the mint
          // route which agent this launch is starting so it stamps the new
          // registry row's `agent` column correctly. Omitted for "claude"
          // (the mint route's own default) — same posture as every other
          // optional field here.
          ...(setupRun
            ? { setup: setupRun.action, ...(setupRun.agent !== "claude" ? { agent: setupRun.agent } : {}) }
            : promptPartsRef.current?.agent === "codex" || promptPartsRef.current?.agent === "antigravity"
              ? { agent: promptPartsRef.current.agent }
              : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as MintErrorBody | null;
        // Superseded while minting → let the newer attempt own the outcome
        // (a stale refusal toast for an attempt nobody's waiting on anymore).
        if (isConnectSuperseded(gen, connectGenRef.current)) return;
        // Fix C (ghost-sessions): thread WHICH refusal this was into the
        // reducer so the persistent error pane can render cap-specific copy
        // instead of the generic "check your connection" message — the toast
        // (reportMintFailure, below) already had this distinction; the pane
        // never did.
        // Card 695c2c54: also forward the route's own `cap` so the pane shows
        // the server's real limit, not the client default (they can differ if
        // TERMINAL_SESSION_CAP changes) — same field the toast already reads.
        // Card f33a3621: and the server's own reason, whatever it was. An
        // answer of any kind means the connection worked.
        const message = body?.error || SESSION_REFUSED_MESSAGE;
        if (body?.code === RATE_LIMIT_CODE) {
          const delay = autoRetryDelayMs(body.retryAfterSeconds, autoRetriesRef.current);
          dispatch({
            type: "session-mint-failed",
            refusal: "rate-limit",
            message,
            retryAt: delay === null ? null : Date.now() + delay,
          });
          if (delay !== null) {
            autoRetryTimerRef.current = setTimeout(() => {
              autoRetryTimerRef.current = null;
              autoRetriesRef.current += 1;
              connectRef.current({ ...opts, autoRetry: true });
            }, delay);
          }
          // Said once when the wait starts and once when it gives up; the tab
          // itself says it the whole time.
          if (autoRetry && delay !== null) return;
          if (autoRetry) {
            toast.error("Still can't start this session", {
              description: "It won't try again by itself. Press Try again in its tab when you're ready.",
            });
            return;
          }
        } else {
          dispatch({
            type: "session-mint-failed",
            refusal: body?.code === CAP_REFUSAL_CODE ? "cap" : undefined,
            cap: typeof body?.cap === "number" ? body.cap : undefined,
            message,
          });
        }
        reportMintFailure(
          res.status,
          body,
          posthogRef.current,
          onCapExceededRef.current,
          onConversationLiveRef.current,
        );
        return;
      }
      data = await res.json();
    } catch (err) {
      // Superseded while minting → let the newer attempt own the outcome.
      if (isConnectSuperseded(gen, connectGenRef.current)) return;
      logger.error("Terminal session mint failed (client)", {
        error: err instanceof Error ? err.message : String(err),
      });
      dispatch({ type: "session-mint-failed" });
      toast.error("Couldn't start a terminal session", {
        description: err instanceof Error ? err.message : undefined,
      });
      return;
    }

    // A newer connect() started while we awaited the mint → abort BEFORE firing a
    // second deep link or opening a second socket. The newer attempt already ran
    // teardownSocket() + dispatch(connect); doing anything here would orphan a
    // bridge and trip the relay's single-attach. This is the double-connect fix.
    if (isConnectSuperseded(gen, connectGenRef.current)) return;

    dispatch({ type: "session-created", sessionId: data.sessionId });
    // Retain the browser token too, so a transient drop can REATTACH to this same
    // sid with no re-mint (grace-window reconnect).
    setPair({
      sessionId: data.sessionId,
      bridgeToken: data.bridgeToken,
      browserToken: data.browserToken,
      // Pop-out fix (2 Sep 2026): the popped window opens its OWN fresh
      // attach and needs the same key, so the dock must be able to hand it
      // over (terminal-dock.tsx handlePopOut → PopoutPayload.sessionKey).
      sessionKey: typeof data.sessionKey === "string" && data.sessionKey.length > 0 ? data.sessionKey : undefined,
    });
    // Terminal P2 (E2EE, FR-1/FR-6): decode once, keep in memory only. A
    // malformed/missing key (old app, or the feature simply unavailable) is
    // an honest "no E2EE this session" — openBrowserLeg's Phase A fallback
    // handles it the same as an old bridge that never announces capability.
    sessionKeyBytesRef.current = decodeBase64SessionKey(data.sessionKey);
    e2eeRequiredRef.current = data.e2eeRequired === true;
    // Cheap cross-component telemetry (card cc74a067, design §9): pairs THIS
    // mint with a previously observed helper idle-quit (the Helper row's own
    // status-transition detection — see helper-relaunch-signal.ts) if one
    // happened within the last 2 minutes. Consumed at most once per pairing.
    if (consumeRecentHelperIdleQuit()) {
      posthogRef.current?.capture("terminal_helper_relaunch_within_2m");
    }
    // A fresh mint starts a fresh reconnect budget.
    reconnectDeadlineRef.current = 0;
    reconnectAttemptRef.current = 0;
    termRef.current?.clear();

    // Bug A (card cbe60db5 rework 9): seed this tab's own resume bookkeeping
    // for THIS mint. `claudeSessionId` starts as whatever resumeId this very
    // launch carried (if it WAS a resume) — the bridge-version-frame handler
    // above overwrites it with the bridge's own announced `conv` once that
    // arrives, which is the more authoritative id.
    setClaudeSessionId(setupRun ? null : promptPartsRef.current?.resumeId ?? null);

    // Best-effort identity PATCH (C4): the browser already resolves a cwd to
    // build the launch prompt — forward it to the registry row so "My
    // sessions" can show it. Never awaited/blocking: a failure here changes
    // nothing about the terminal itself, the identity line is just honestly
    // blank until it lands (or forever, if there's no cwd to report).
    try {
      // A setup session has no project folder: record none, so it never shows
      // in Recent or counts as the board's folder (card 63a60792, R6).
      const { cwd } = setupRun ? { cwd: null } : resolveLaunchPromptParts();
      setSessionCwd(cwd && cwd.trim() ? cwd.trim() : null);
      if (cwd && cwd.trim()) {
        void fetch(`/api/terminal/session/${encodeURIComponent(data.sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: cwd.trim() }),
        }).catch(() => {});
      }
    } catch {
      /* best-effort only — never blocks the terminal actually connecting */
    }

    // Task d3de150c: the mint route only ever returns the literal
    // "auto" or omits the field entirely (see session/route.ts) — no
    // further validation needed here, but the exact-literal check stays as
    // defense in depth against a future response shape drifting.
    // A resumed conversation is launched without the auto flag (the bridge only
    // passes it on a fresh start), so it gets no Auto mode badge.
    setAutoAccept(
      data.permissionMode === "auto" && !promptPartsRef.current?.resume && !promptPartsRef.current?.resumeId,
    );

    // Same-machine: hand the bridge token to the local helper via the deep link.
    if (autoLaunch)
      fireLaunchDeepLink(data.sessionId, data.bridgeToken, data.helperToken, {
        trigger: "connect",
        model: data.model,
        effort: data.effort,
        permissionMode: data.permissionMode,
        isolate: data.isolate,
        remoteControl: data.remoteControl === true,
      });

    openBrowserLeg(data.sessionId, data.browserToken);
  }, [
    ideaId,
    taskId,
    taskTitle,
    displayName,
    teardownSocket,
    clearHelperTimer,
    removeLaunchIframe,
    requestExpand,
    refreshRecordedPaths,
    resolveLaunchPromptParts,
    fireLaunchDeepLink,
    openBrowserLeg,
  ]);
  // The waiting tab uses whatever `connect` is when the wait is over, so a
  // rename during the wait is carried.
  useEffect(() => {
    connectRef.current = (opts) => void connect(opts);
  }, [connect]);

  const stopWaiting = useCallback(() => {
    clearAutoRetry();
    dispatch({ type: "auto-retry-stopped" });
  }, [clearAutoRetry]);

  // ── attach-existing (multi-session stage 4, D1/D2) ─────────────────────────
  // The popped-out window's whole entry point: no fetch, no deep link, no
  // install-first gate — just open the browser leg for a session that was
  // ALREADY minted elsewhere (the dock tab that popped it out). Deliberately
  // mirrors connect()'s bookkeeping (teardown, timer resets, dispatch
  // sequence, setPair, fresh reconnect budget) minus everything that assumes
  // this window is the one originating the session.
  const attachToExisting = useCallback(
    (p: AttachExistingPair) => {
      recordSessionEvent(p.sessionId, "attach-existing", { viaReattachRoute: !!p.bridgeToken, hasBuffer: !!p.initialBuffer });
      const gen = (connectGenRef.current = claimConnectGeneration(connectGenRef.current));
      gettingBackInRef.current = true;
      teardownSocket();
      clearHelperTimer();
      removeLaunchIframe();
      setLaunchPhase("idle");
      // Task 5c8969cc: a fresh attempt — only a relaunch fired below can arm
      // the Remote Control early-exit hint again.
      rcLaunchRef.current = null;
      setRemoteControlEarlyExit(false);
      // Stuck-pairing watchdog (card cbe60db5): a reload-reattach / instant-
      // continue / chooser Reconnect all expect the bridge to show back up
      // on its own — no deep link fires here, so nothing else times this
      // out. See expectsAutoAttachRef's doc above.
      expectsAutoAttachRef.current = true;
      lastDimsRef.current = "";
      // Attaching to a session that's already running: the relay replays
      // nothing, so make the agent repaint once connected (card e5a062a3).
      redrawOnConnectedRef.current = true;
      setHelperVersion(null);
      helperVersionRef.current = null;
      // Two dispatches back-to-back, no await between them — React folds them
      // through the reducer IN ORDER against the queued (not the stale
      // closure) state, so "session-created"'s `state.status !== "connecting"`
      // guard sees the "connect" transition that just landed ahead of it.
      // Same guarantee connect() relies on across its own await gap.
      dispatch({ type: "connect" });
      dispatch({ type: "session-created", sessionId: p.sessionId });
      setPair({ sessionId: p.sessionId, browserToken: p.browserToken, sessionKey: p.sessionKey });
      // Bug cbe60db5-followup: mirror connect()'s cwd/claudeSessionId seeding
      // (lines ~1443/1452 above) so a reload-reattach / instant-continue /
      // chooser-Reconnect / pop-out bring-back can still resume once this
      // session later ends for a non-user reason. `p.cwd`/`p.claudeSessionId`
      // come from the reattach route's registry read; a pop-out hand-off
      // (attachExisting prop, no reattach round-trip) simply omits them, same
      // as today's null/no-resume behaviour. The bridge's own bridge-version
      // "conv" announcement (line ~1124 above) is still authoritative and
      // will overwrite this the moment it arrives — last-write-wins, same as
      // it already does over connect()'s seeded resumeId.
      setSessionCwd(p.cwd ?? null);
      setClaudeSessionId(p.claudeSessionId ?? null);
      // The relaunch below and any later "Start again" open this program. With
      // nothing to resume, the relaunch reads it off `promptPartsRef` instead.
      if (p.agent) {
        sessionAgentRef.current = p.agent;
        setSessionAgent(p.agent);
        if (!promptPartsRef.current && p.agent !== "claude") promptPartsRef.current = { agent: p.agent };
      }
      // Terminal P2 (E2EE, FR-1/FR-6): mirror connect()'s own decode — a
      // reattach (My sessions Reconnect, chooser, reload-reattach) is just as
      // entitled to the key as the original mint, per the approved
      // key-delivery design. Absent (pop-out hand-off, a pre-feature/ended
      // session) decodes to null, the same honest "no E2EE this session"
      // openBrowserLeg's Phase A fallback already handles.
      sessionKeyBytesRef.current = decodeBase64SessionKey(p.sessionKey);
      reconnectDeadlineRef.current = 0;
      reconnectAttemptRef.current = 0;
      // Scrollback transfer (card 35cffc10, Flow A): a handed-over buffer
      // REPLACES the plain clear() below — restoreScrollback does its own
      // full reset before writing the history, so the two are mutually
      // exclusive, never both. No buffer (deploy skew, or the dock had
      // nothing to serialize yet) falls back to today's plain clear().
      if (p.initialBuffer) {
        if (termRef.current) {
          restoreScrollback(termRef.current, p.initialBuffer);
        } else {
          // Terminal hasn't mounted yet — the xterm-init effect applies this
          // the moment it does (pendingInitialBufferRef's doc).
          pendingInitialBufferRef.current = p.initialBuffer;
        }
      } else {
        termRef.current?.clear();
      }
      // A newer attach/connect raced this one while it was doing its
      // (synchronous, but still checked for symmetry with connect()) setup —
      // abort before opening a socket that a newer attempt would immediately
      // have to tear down again.
      if (isConnectSuperseded(gen, connectGenRef.current)) return;
      // Reconnect-relaunch fix: a bridgeToken riding the attach pair means
      // this came through the reattach route (My sessions / chooser /
      // ?reconnect=<sid> Reconnect), not a popped-out window's hand-off —
      // fire the SAME deep link connect({autoLaunch:true}) fires for a fresh
      // mint, so the local helper actually relaunches instead of the browser
      // leg waiting passively forever. Mirrors connect()'s own
      // `if (autoLaunch) fireLaunchDeepLink(...)` call exactly, just gated on
      // the token being present instead of an autoLaunch flag.
      //
      // URGENT reattach fix (task 27d19c68, 2026-08-17): that relaunch used
      // to be UNCONDITIONALLY fresh-boot-shaped (decided by promptPartsRef,
      // which is null on both a hard refresh and a brand-new tab's
      // Reconnect — see fireLaunchDeepLink's forceResumeCwd doc). The local
      // helper always forks a brand-new bridge with no liveness check, and
      // the relay always lets it preempt the still-live original — so that
      // fresh-boot deep link was what killed the running conversation and
      // replaced it with an empty boot screen, even though the server-side
      // session record never changed. `p.cwd`/`p.claudeSessionId` are the
      // reattach route's OWN read of the registry row being reattached to —
      // passing them here forces this relaunch to always be resume-shaped
      // for a genuinely live session, instead of depending on a ref that's
      // reliably empty in exactly this path.
      //
      // Reattach-without-relaunch (1–2 Sep 2026 incident, see
      // RELAUNCH_IF_BRIDGE_SILENT_MS's doc): that relaunch ALSO used to fire
      // for a bridge that was still perfectly alive — the helper forks a
      // brand-new bridge with no liveness check, the relay lets it preempt
      // the original, and the running claude was killed and resumed on every
      // hard refresh / Reconnect. So the browser leg attaches FIRST (below)
      // and the relaunch is armed on a timer; the relay's bridge-version
      // replay / peer-reattached broadcast / first PTY bytes all prove the
      // bridge is live and cancel it (cancelPendingRelaunch). Only a bridge
      // that stays silent for the whole window gets relaunched.
      if (relaunchTimerRef.current) clearTimeout(relaunchTimerRef.current);
      relaunchTimerRef.current = null;
      if (p.bridgeToken) {
        const deepLinkOpts = {
          trigger: "attach-existing" as const,
          forceResumeCwd: p.cwd,
          forceResumeId: p.claudeSessionId,
          remoteControl: p.remoteControl === true,
          effort: p.effort,
        };
        const { sessionId, bridgeToken, helperToken } = p;
        const hasResumeCwd = !!(p.cwd && p.cwd.trim());
        const hasClaudeSessionId = !!p.claudeSessionId;
        recordSessionEvent(sessionId, "relaunch.armed", { hasResumeCwd, hasClaudeSessionId });
        relaunchTimerRef.current = setTimeout(() => {
          relaunchTimerRef.current = null;
          // A newer connect()/attachToExisting superseded this attempt while
          // we waited — its own timer (or evidence) governs now.
          if (isConnectSuperseded(gen, connectGenRef.current)) return;
          // The Mac's existing connection stayed silent: start a new one.
          recordSessionEvent(sessionId, "relaunch.fired", { hasResumeCwd, hasClaudeSessionId });
          // Squashed-reattach fix (task 6ac2cd44, 2026-08-17 follow-up): on a
          // FRESH mount (hard refresh, or a brand-new tab with no pristine
          // slot to reuse) xterm may still be loading via the async import()
          // above — termRef/fitRef null here would make currentLaunchDims()
          // return null, spawning the remote PTY at the bridge's narrow 80x24
          // fallback (the squash). Mirrors pendingInitialBufferRef's pattern
          // for the identical not-yet-mounted problem: fire immediately if
          // xterm is already up, otherwise queue and let the xterm-init
          // effect's flush (see pendingDeepLinkRef's doc) fire it once real
          // dims are actually readable.
          if (termRef.current && fitRef.current) {
            logger.info("Terminal reattach firing relaunch deep link — no live bridge seen", {
              sessionId,
              waitedMs: RELAUNCH_IF_BRIDGE_SILENT_MS,
              hasResumeCwd,
              hasClaudeSessionId,
              promptPartsPopulated: !!promptPartsRef.current,
            });
            fireLaunchDeepLinkRef.current(sessionId, bridgeToken, helperToken, deepLinkOpts);
          } else {
            logger.info("Terminal reattach relaunch deferred — xterm not mounted yet", { sessionId });
            pendingDeepLinkRef.current = { gen, sessionId, bridgeToken, helperToken, opts: deepLinkOpts };
          }
        }, RELAUNCH_IF_BRIDGE_SILENT_MS);
      }
      openBrowserLeg(p.sessionId, p.browserToken);
    },
    [teardownSocket, clearHelperTimer, removeLaunchIframe, openBrowserLeg],
  );

  // Fire attachToExisting once per distinct transferred session id — the
  // popped window's `attachExisting` prop starts `null` (no payload yet) and
  // becomes non-null asynchronously, whenever the hand-off channel delivers it
  // (see terminal-popout-view.tsx). NOT gated on xtermReady: connect() itself
  // opens the browser leg with no such gate (an inbound byte arriving before
  // xterm has mounted is already a pre-existing, harmless no-op there —
  // `termRef.current?.write(...)` — so attach-existing keeps the same
  // characteristics rather than inventing a stricter rule for one path).
  const attachedSessionIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !attachExisting) return;
    if (attachedSessionIdRef.current === attachExisting.sessionId) return;
    attachedSessionIdRef.current = attachExisting.sessionId;
    attachToExisting(attachExisting);
  }, [enabled, attachExisting, attachToExisting]);

  // Manual "Reconnect now" — force an immediate reattach attempt (skip the backoff
  // wait) using the retained token. A clean fresh launch happens ONLY when this
  // tab never had a session at all (no pair) — see the FOURTH case below. Fixes the old button, which minted an EMPTY session with
  // no autoLaunch and timed out after 30s.
  //
  // A THIRD case (fix/terminal-bringback-state-reset): "Bring back to dock" after a
  // pop-out also lands here. The dock's OWN leg was preempted when the pop-out
  // attached (relay close 4001 → errorKind "duplicate") while the "Popped out"
  // placeholder masked it, so the underlying state machine is stuck in "error".
  // decideReconnectNow (connection.ts) routes THAT case to "fresh-attach-reset"
  // instead of the ambient "grace-reconnect" path below — grace-reconnect opens
  // with {reconnect:true} and dispatches nothing, which is exactly the bug: the
  // reducer has no forward edge out of "error" for `relay-open`/`data` (see its
  // comment on the "data" case), so the socket came back healthy while the UI
  // stayed on the stale duplicate-error screen. The fresh-attach-reset branch is
  // the ONE sanctioned exit from "error" — see connection.ts's decideReconnectNow
  // doc for the full reasoning.
  //
  // A FOURTH case (card e5a062a3): the browser's own grace window is spent but
  // a pair is on hand. That used to fall through to connect({autoLaunch:true}),
  // minting a brand-new session beside one that was still running. Now it's
  // "reattach-same-session" → reattachSameSession() below: ask the server about
  // the SAME sid and either reattach it or show the existing ended panel.
  //
  // Reattach the SAME sid through the reattach route (card e5a062a3). The
  // server — not this tab's own timer — decides whether the session is still
  // live. Live → attachToExisting with fresh tokens, keeping what's on screen
  // (the relay replays nothing) and firing the resume-shaped relaunch only if
  // the bridge stays silent. Ended/expired/unknown → the existing ended panel
  // (reconnect-exhausted), which offers Resume when the folder is known. A
  // network/server failure → toast and fall back to the same-token grace
  // retry loop, so the tab keeps trying the live session instead of stalling.
  // Never mints.
  const reattachSameSession = useCallback(
    async (sessionId: string, browserToken: string) => {
      const gen = (connectGenRef.current = claimConnectGeneration(connectGenRef.current));
      clearReconnectTimer();
      reconnectDeadlineRef.current = 0;
      reconnectAttemptRef.current = 0;
      const retryWithRetainedToken = () => {
        reconnectDeadlineRef.current = Date.now() + RECONNECT_GRACE_MS;
        openBrowserLeg(sessionId, browserToken, { reconnect: true });
      };
      let res: Response;
      try {
        res = await fetch("/api/terminal/session/reattach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sid: sessionId }),
        });
      } catch (err) {
        recordSessionEvent(sessionId, "reattach.request-failed", { error: err instanceof Error ? err.message : String(err) });
        if (isConnectSuperseded(gen, connectGenRef.current)) return;
        logger.warn("Terminal reconnect: reattach request failed", {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
        toast.error("Couldn't reach VibeCodes to reconnect — still trying.");
        retryWithRetainedToken();
        return;
      }
      if (isConnectSuperseded(gen, connectGenRef.current)) return;
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
        recordSessionEvent(sessionId, "reattach.refused", { status: res.status, code: body?.code ?? null });
        if (isConnectSuperseded(gen, connectGenRef.current)) return;
        logger.warn("Terminal reconnect: reattach refused", {
          sessionId,
          status: res.status,
          code: body?.code,
          error: body?.error,
        });
        // 404 unknown / 409 ended-or-expired: the server says this session is
        // over — show the honest ended panel (Resume when the folder is known),
        // never a silent new session. The registry already knows it ended.
        if (res.status === 404 || res.status === 409) {
          teardownSocket();
          dispatch({ type: "reconnect-exhausted" });
          return;
        }
        toast.error(body?.error || "Couldn't reconnect — still trying.");
        retryWithRetainedToken();
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        sessionId: string;
        browserToken: string;
        bridgeToken?: string;
        helperToken?: string;
        cwd?: string | null;
        claudeSessionId?: string | null;
        sessionKey?: string;
        remoteControl?: boolean;
        effort?: string;
        agent?: "claude" | "codex" | "antigravity";
      } | null;
      if (isConnectSuperseded(gen, connectGenRef.current)) return;
      if (!data?.browserToken || data.sessionId !== sessionId) {
        logger.warn("Terminal reconnect: malformed reattach response", { sessionId });
        toast.error("Couldn't reconnect — still trying.");
        retryWithRetainedToken();
        return;
      }
      logger.info("Terminal reconnect: grace window spent, reattaching the same session", { sessionId });
      recordSessionEvent(sessionId, "reattach.ok", { hasBridgeToken: !!data.bridgeToken });
      // Keep what's already on screen: attachToExisting would otherwise clear
      // it (it restores `initialBuffer` in place of a plain clear).
      const term = termRef.current;
      const initialBuffer = term ? serializeScrollback(term, SCROLLBACK_TRANSFER_CAP_BYTES) : null;
      attachToExisting({
        sessionId: data.sessionId,
        browserToken: data.browserToken,
        bridgeToken: data.bridgeToken,
        helperToken: data.helperToken,
        initialBuffer,
        cwd: data.cwd,
        claudeSessionId: data.claudeSessionId,
        sessionKey: data.sessionKey,
        remoteControl: data.remoteControl === true,
        effort: data.effort,
        agent: data.agent,
      });
    },
    [attachToExisting, clearReconnectTimer, openBrowserLeg, teardownSocket],
  );

  const reconnectNow = useCallback(() => {
    const p = pairRef.current;
    const now = Date.now();
    const decision = decideReconnectNow(statusRef.current, !!p, now, reconnectDeadlineRef.current);
    recordSessionEvent(p?.sessionId, "reconnect-now.pressed", { decision, status: statusRef.current });

    if (decision === "reattach-same-session" && p) {
      void reattachSameSession(p.sessionId, p.browserToken);
      return;
    }

    if (decision === "full-connect" || !p) {
      // connect({autoLaunch:true}) arms expectsAutoAttachRef itself — no
      // separate wiring needed here (card cbe60db5's watchdog).
      void connect({ autoLaunch: true });
      return;
    }

    if (decision === "fresh-attach-reset") {
      // Claim a fresh connect generation, exactly as attachToExisting does, so a
      // newer connect()/reconnectNow() racing this one wins cleanly.
      const gen = (connectGenRef.current = claimConnectGeneration(connectGenRef.current));
      gettingBackInRef.current = true;
      // Tear down first (mirrors attachToExisting): nulls the old socket's
      // handlers so a lingering, already-dead socket can't fire a late event
      // into this fresh attempt, and clears the reconnect timer/bookkeeping.
      teardownSocket();
      reconnectDeadlineRef.current = 0;
      reconnectAttemptRef.current = 0;
      // Stuck-pairing watchdog (card cbe60db5): this branch never touches
      // launchPhase (it stays whatever it already was — typically "idle"),
      // and opens with reconnect:false's honest CONNECT_TIMEOUT_MS bounding
      // only the RELAY handshake, not the bridge showing back up once
      // relay-open lands us on "waiting-to-pair". Without arming here, a
      // bring-back/pop-out reattach whose peer never comes back hangs on
      // legacy-waiting forever, same as attachToExisting's case.
      expectsAutoAttachRef.current = true;
      redrawOnConnectedRef.current = true;
      // Two dispatches back-to-back, no await between them — the documented
      // two-dispatch pattern (see attachToExisting): React folds them through
      // the reducer in order against the queued state, so "session-created"'s
      // `state.status !== "connecting"` guard sees the "connect" transition
      // that just landed ahead of it.
      dispatch({ type: "connect" });
      dispatch({ type: "session-created", sessionId: p.sessionId });
      if (isConnectSuperseded(gen, connectGenRef.current)) return;
      // reconnect:false (the default) arms CONNECT_TIMEOUT_MS, so a dead relay
      // produces an honest connect-timeout error instead of hanging in
      // "connecting" forever — unlike grace-reconnect below, nothing else is
      // bounding this attempt.
      openBrowserLeg(p.sessionId, p.browserToken);
      return;
    }

    // decision === "grace-reconnect" — unchanged, prod-proven path. No
    // watchdog wiring needed (card cbe60db5): this reopens with
    // {reconnect:true} against a status that's "disconnected" (never
    // "connecting"), and the reducer's `relay-open` case only advances to
    // "waiting-to-pair" from "connecting" — so this path never reaches
    // legacy-waiting at all. It stays "disconnected" until either `data`
    // (→ connected) or the grace window's own existing exhaustion
    // (→ session-ended via reconnect-exhausted), both already bounded.
    clearReconnectTimer();
    if (reconnectDeadlineRef.current === 0) reconnectDeadlineRef.current = now + RECONNECT_GRACE_MS;
    openBrowserLeg(p.sessionId, p.browserToken, { reconnect: true });
  }, [openBrowserLeg, clearReconnectTimer, connect, teardownSocket, reattachSameSession]);

  const reattachLiveSession = useCallback(() => {
    const p = pairRef.current;
    recordSessionEvent(p?.sessionId, "reattach-live.pressed", { status: statusRef.current });
    if (p) void reattachSameSession(p.sessionId, p.browserToken);
  }, [reattachSameSession]);

  // Install-first entry gate. This is the ONE place a browser "open" is turned into
  // either a setup panel, a coming-soon panel, or an auto-connect — the deep link is
  // never fired for an unpaired browser here (criterion #2).
  const beginBrowserLaunch = useCallback(() => {
    requestExpand();
    const fresh = resolveTerminalPlatform(readPlatformSignals());
    setPlatform(fresh);
    const nowPaired = isBrowserPaired();
    setPaired(nowPaired);
    const entry = resolveFirstRunEntry({ supported: fresh.supported, paired: nowPaired });
    if (entry === "connecting") {
      // Paired browser deliberately reopening its session → auto-connect (fires the
      // deep link). "setup" / "coming-soon" just show the overlay; no link fires.
      void connect({ autoLaunch: true });
    }
  }, [connect, requestExpand]);

  // Card 63a60792 (in-app setup): a short install / sign-in session in this tab.
  const beginSetup = useCallback(
    (action: SetupAction, agent: "claude" | "codex" | "antigravity") => {
      // Counts only: never the installer's output, an address or a command.
      posthogRef.current?.capture("terminal_setup_clicked", { agent, action });
      requestExpand();
      void connect({ autoLaunch: true, agent, setup: action });
    },
    [connect, requestExpand],
  );

  // The "In the browser" menu item (board toolbar) fires the launch bus; the caller
  // forwards its payload here. The payload (the button's resolved compact prompt, as
  // head/tail parts) is remembered so this launch AND a later Retry carry the exact
  // prompt the user launched with; a payload-less event falls back to the
  // hook-built board-level prompt.
  const launchFromBus = useCallback(
    (payload: BrowserLaunchPayload | null) => {
      promptPartsRef.current = payload;
      // A new launch, not a restart: nothing carries over from the last session.
      sessionAgentRef.current = null;
      beginBrowserLaunch();
    },
    [beginBrowserLaunch],
  );

  // The conversation this tab itself can go back to, or null for none. No
  // `resumeId` means the last one in its folder (an old session with none on
  // record), as "Resume this conversation" does: only when getting back into a
  // session, never for a fresh tab.
  const conversationToGetBack = useCallback((): ReopenTarget | null => {
    if (gettingBackInRef.current) {
      return claudeSessionId || sessionCwd ? { resumeId: claudeSessionId, cwd: sessionCwd } : null;
    }
    // A session this tab started itself counts only once its program has shown
    // something: before that there is nothing to go back to, and asking for a
    // conversation would lose the starting task.
    const own = ownConversationRef.current;
    if (!own || ptyBytesSeenSidRef.current !== own.sid) return null;
    return { resumeId: own.id, cwd: sessionCwd };
  }, [claudeSessionId, sessionCwd]);

  // Card f33a3621: see `TerminalSessionActions.retryLaunch`. "Start again" on an
  // ended session stays `beginBrowserLaunch`: that one is meant to be fresh.
  const retryLaunch = useCallback(() => {
    const setup = setupActionRef.current;
    if (setup) {
      requestExpand();
      void connect({ autoLaunch: true, agent: setup.agent, setup: setup.action });
      return;
    }
    const back = conversationToGetBack();
    if (back) {
      promptPartsRef.current = {
        ...promptPartsRef.current,
        resume: back.resumeId ? undefined : true,
        resumeId: back.resumeId ?? undefined,
        cwd: back.cwd ?? undefined,
        agent: sessionAgentRef.current ?? "claude",
      };
    }
    beginBrowserLaunch();
  }, [beginBrowserLaunch, conversationToGetBack, connect, requestExpand]);

  const tryAgainReopens = useCallback((): ReopenTarget | null => {
    if (setupActionRef.current) return null;
    const back = conversationToGetBack();
    if (back) return back;
    // Otherwise Try again sends the last launch as it was, which may itself
    // have been bringing a conversation back.
    const sent = promptPartsRef.current;
    if (!sent?.resumeId && !sent?.resume) return null;
    return { resumeId: sent.resumeId ?? null, cwd: sent.cwd ?? null };
  }, [conversationToGetBack]);

  const endSession = useCallback(() => {
    dispatch({ type: "user-end" });
    clearHelperTimer();
    removeLaunchIframe();
    setLaunchPhase("idle");
    const sid = pairRef.current?.sessionId;
    const ws = wsRef.current;
    if (ws) {
      try {
        ws.close(1000, "user-end");
      } catch {
        /* already closing */
      }
    }
    teardownSocket();
    // Additive (C3): keep the registry truthful for "My sessions" — the socket
    // teardown above is unchanged/authoritative for the terminal itself; this
    // is fire-and-forget bookkeeping only, never awaited, never surfaced to
    // the user on failure (the relay end route is itself skew-safe/best-effort).
    if (sid) {
      void fetch("/api/terminal/session/end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sid }),
      }).catch(() => {});
    }
  }, [teardownSocket, clearHelperTimer, removeLaunchIframe]);

  // Clean up the socket + helper timer + probe iframe if the hook unmounts mid-flow.
  useEffect(() => () => teardownSocket(), [teardownSocket]);
  useEffect(() => () => clearHelperTimer(), [clearHelperTimer]);
  useEffect(() => () => removeLaunchIframe(), [removeLaunchIframe]);
  // A reattach relaunch still waiting on bridge evidence must not fire into a
  // dead hook (it would fork a bridge nobody is attached to).
  useEffect(
    () => () => {
      if (relaunchTimerRef.current) clearTimeout(relaunchTimerRef.current);
      relaunchTimerRef.current = null;
    },
    [],
  );

  // The carried payload is scoped to ONE launch intent: it survives Retry (same
  // intent, fresh session/token) but is dropped once the session ENDS (user End
  // or a relay idle/max close), so a stale task prompt can never ride a later
  // paired auto-connect — that launch rebuilds the board-level default instead.
  useEffect(() => {
    if (state.status === "session-ended") promptPartsRef.current = null;
  }, [state.status]);

  // Auto-connect a paired browser whenever the panel becomes visible while idle — so
  // a returning user who simply expands the dock also skips the setup wall
  // (criterion #6). Unpaired / unsupported browsers never satisfy this guard, so no
  // deep link fires for them.
  useEffect(() => {
    if (!enabled || !autoConnectWhenExpanded) return;
    if (
      expanded &&
      state.status === "idle" &&
      platform.supported &&
      paired &&
      launchPhase === "idle"
    ) {
      void connect({ autoLaunch: true });
    }
  }, [
    enabled,
    autoConnectWhenExpanded,
    expanded,
    state.status,
    platform.supported,
    paired,
    launchPhase,
    connect,
  ]);

  // See `refreshView`'s doc on TerminalSessionActions. Mirrors the expand-rAF
  // resize + expand-focus effects above (next paint, so the container has
  // already been un-hidden before fit()/focus() land) — just callable
  // directly rather than gated on `expanded`. Split view (task df7a0134,
  // design §9): a pane transitioning hidden→visible needs the SAME forced
  // refit bring-back already uses, but only the split's focused pane should
  // also grab the keyboard — `focus` defaults to `true` so every pre-existing
  // caller (pop-out bring-back) is unchanged; the dock passes `focus: false`
  // when forcing a refit on the UNFOCUSED pane.
  const refreshView = useCallback(
    (opts?: { focus?: boolean }) => {
      const focus = opts?.focus ?? true;
      window.requestAnimationFrame(() => {
        sendResize();
        if (focus) termRef.current?.focus();
      });
    },
    [sendResize],
  );

  // Card 688: the same send path as xterm's onData above, for a line typed by
  // a button. The text goes first, Enter a moment later so the agent's prompt
  // sees them as a paste followed by a keypress (the bridge waits the same
  // 150ms for the same reason).
  const typeLine = useCallback((text: string): boolean => {
    const send = (data: string): boolean => {
      if (statusRef.current !== "connected" || readOnlyRef.current) return false;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      const bytes = new TextEncoder().encode(data);
      const enc = e2eeEncRef.current;
      if (enc) {
        void enc.encrypt(bytes).then((frame) => {
          if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) ws.send(frame);
        });
        return true;
      }
      ws.send(bytes);
      return true;
    };
    if (!send(text)) return false;
    window.setTimeout(() => {
      send("\r");
    }, TYPE_LINE_ENTER_DELAY_MS);
    return true;
  }, []);

  // Card 1145: send ONE whole carry-on request frame (never through xterm, never
  // split). It goes the same way a typed key does: encrypted when the session has
  // a key. Returns false, and sends nothing, when the tab is not connected, is
  // read-only, or the Mac app is too old to understand it (it would type the
  // envelope into the terminal).
  const sendCarryOn = useCallback((req: CarryOnRequest): boolean => {
    if (!helperCanCarryOn(helperVersionRef.current)) return false;
    const frame = encodeCarryOnRequest(req);
    if (frame === null) return false;
    if (statusRef.current !== "connected" || readOnlyRef.current) return false;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    // A fresh request starts from nothing: forget the last report for this round.
    if (req.kind !== "cancel") {
      const key = `${req.stepId}@${req.at}`;
      setCarryOnStatus((prev) => {
        if (!(key in prev)) return prev;
        const { [key]: _dropped, ...rest } = prev;
        void _dropped;
        return rest;
      });
    }
    const bytes = new TextEncoder().encode(frame);
    const enc = e2eeEncRef.current;
    if (enc) {
      void enc.encrypt(bytes).then((out) => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) ws.send(out);
      });
      return true;
    }
    ws.send(bytes);
    return true;
  }, []);

  // Scrollback transfer (card 35cffc10, design §7). See TerminalSessionActions'
  // doc on both for the full contract — these are thin, stable-identity
  // wrappers around the pure scrollback-transfer.ts functions, reading
  // termRef fresh on every call (never a stale-closure risk, same pattern
  // as sendResize/refreshView above).
  const serializeNow = useCallback((): TransferredBuffer | null => {
    const term = termRef.current;
    if (!term) return null;
    return serializeScrollback(term, SCROLLBACK_TRANSFER_CAP_BYTES);
  }, []);

  const restoreBuffer = useCallback((buffer: TransferredBuffer) => {
    const term = termRef.current;
    if (!term) return;
    restoreScrollback(term, buffer);
  }, []);

  // Task 5c8969cc (Nick, 10 Oct 2026): decide the ended panel's Remote Control
  // early-exit line the moment the session ends; any other status clears it.
  useEffect(() => {
    if (state.status === "session-ended") {
      const r = rcLaunchRef.current;
      setRemoteControlEarlyExit(
        shouldShowRemoteControlEarlyExitHint({
          launchedWithRemoteControl: !!r && r.sessionId === pairRef.current?.sessionId,
          endedReason: state.endedReason,
          firstOutputAt: r?.firstOutputAt ?? null,
          endedAt: Date.now(),
        }),
      );
    } else {
      setRemoteControlEarlyExit(false);
    }
  }, [state.status, state.endedReason]);

  const copyBridgeCommand = useCallback(() => {
    // No bridge token to copy for an attached (not minted) session — see
    // PairInfo.bridgeToken's doc. The legacy-waiting panel that renders this
    // button isn't reachable from attachExisting anyway, but stay honest
    // rather than emit a command with a literal "undefined" in it.
    if (!pair || !pair.bridgeToken) return;
    const cmd = `RELAY_URL=${relayBaseUrl()} SESSION_ID=${pair.sessionId} BRIDGE_TOKEN=${pair.bridgeToken} node terminal/bridge/src/index.js --cmd bash`;
    navigator.clipboard
      .writeText(cmd)
      .then(() => toast.success("Bridge command copied"))
      .catch(() => toast.error("Couldn't copy the command"));
  }, [pair]);

  // "Sharing the folder" isn't true when the other session is on another Mac,
  // so ask the registry before saying it. Unanswered = say nothing yet.
  const checkCopySid =
    launchAsks?.copy && helperIsTooOldForAgentExtras(helperVersion) ? launchAsks.sid : null;
  useEffect(() => {
    if (!checkCopySid) return;
    let cancelled = false;
    void (async () => {
      let value = false;
      try {
        const res = await fetch("/api/terminal/session/list");
        if (!res.ok) throw new Error(`list answered ${res.status}`);
        const body = (await res.json()) as { sessions?: Parameters<typeof copyIsElsewhere>[0] };
        value = copyIsElsewhere(body.sessions ?? [], {
          sid: checkCopySid,
          ideaId,
          myMachines: getMachineIdentities(),
        });
      } catch (err) {
        // Can't tell: warn about the shared folder rather than stay quiet.
        logger.warn("Terminal copy notice: couldn't read the session list", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      if (!cancelled) setCopyElsewhere({ sid: checkCopySid, value });
    })();
    return () => {
      cancelled = true;
    };
  }, [checkCopySid, ideaId]);
  const leftOutNotices = useMemo(
    () =>
      launchAsks && launchAsks.sid === pair?.sessionId
        ? olderHelperNotices(launchAsks, helperVersion, {
            copyElsewhere: copyElsewhere?.sid === launchAsks.sid ? copyElsewhere.value : true,
          })
        : [],
    [launchAsks, pair?.sessionId, helperVersion, copyElsewhere],
  );

  // An older Mac app leaves auto mode out without saying so in its hello.
  const autoLeftOutByHelper =
    launchAsks !== null &&
    launchAsks.sid === pair?.sessionId &&
    launchAsks.auto &&
    launchAsks.agent !== "claude" &&
    helperIsTooOldForAgentExtras(helperVersion);

  return {
    state,
    launchPhase,
    peerDegraded,
    longWait,
    helperVersion,
    leftOutNotices,
    // Terminal P2 (E2EE) — Phase A "not encrypted yet" signal (design doc,
    // Nick's binding decision 1: NO persistent lock icon — this is true ONLY
    // while connected, this session has a key, and the bridge hasn't (yet,
    // or ever — an old helper) confirmed it can encrypt).
    notEncryptedYet: state.status === "connected" && sessionKeyBytesRef.current !== null && !bridgeE2ee,
    // Terminal P2 (E2EE) design §5 — the positive indicator with NO
    // persistent chip: this only feeds the Connected pill's tooltip (and,
    // later, the My-sessions row detail), never a header badge. True once
    // the bridge has actually confirmed it can encrypt for the CURRENT
    // attach — mirrors `notEncryptedYet`'s own connected+bridgeE2ee check,
    // just the positive case.
    e2eeActive: state.status === "connected" && bridgeE2ee,
    pair,
    cwd: sessionCwd,
    messagesReached: reachedCount && reachedCount.sid === pair?.sessionId ? reachedCount.n : 0,
    carryOnStatus,
    carryOnEpoch,
    canCarryOn: helperCanCarryOn(helperVersion) && !readOnly,
    claudeSessionId,
    readOnly,
    autoAccept: autoAccept && !autoLeftOutByHelper,
    // Task 5c8969cc — show the "stopped straight away" line on the ended panel.
    remoteControlEarlyExit,
    setupAction,
    sessionAgent,
    inputEnabled: isInputEnabled(state, readOnly),
    platform,
    paired,
    xtermReady,
    containerRef,
    pairingTimedOut,
    actions: {
      connect,
      beginSetup,
      beginBrowserLaunch,
      launchFromBus,
      retryLaunch,
      tryAgainReopens,
      stopWaiting,
      reconnectNow,
      reattachLiveSession,
      end: endSession,
      setReadOnly,
      setAutoAccept,
      copyBridgeCommand,
      refreshView,
      typeLine,
      sendCarryOn,
      serializeNow,
      restoreBuffer,
    },
  };
}
