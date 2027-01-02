// In-app terminal — pure connection logic (SLICE 3, browser leg).
//
// The browser-side terminal dock attaches to the opaque Cloudflare relay as the
// `browser` leg and mirrors the bridge's PTY. This module holds the LOAD-BEARING,
// side-effect-free pieces so they can be unit-tested in isolation:
//
//   - the connection STATE MACHINE (reducer over a small event set),
//   - the relay close-code → state MAPPING (incl. the owner-mismatch / bad-token
//     cases from relay codes 4005 / 4006 / 4001),
//   - the relay attach URL builder + the resize control-frame framing (which must
//     match the bridge's framing in terminal/bridge/src/framing.js),
//   - the feature flag + relay base-url readers.
//
// xterm DOM rendering lives in the component; everything here is testable without
// a DOM, a socket, or React.

import { compareHelperVersions, parseHelperVersion, shouldShowHelperUpdateNudge } from "./helper-version";

/** How long we wait for the relay handshake before declaring an error (≈30s). */
export const CONNECT_TIMEOUT_MS = 30_000;

/**
 * Reconnect grace window (ms). THE ONE SHARED NUMBER — equal to the relay grace
 * (terminal/relay/src/pairing.js → RECONNECT_GRACE_MS) and the bridge budget
 * (terminal/bridge/src/index.js → BRIDGE_RECONNECT_MS). This window is the SOLE
 * bound on reattach: a transient drop REATTACHES to the same sid with the ORIGINAL
 * browser token, no re-mint — the relay waives token expiry for a same-owner
 * reattach to a live session (fix/terminal-expired-reattach), so even a session
 * older than the 300s token TTL reconnects. Beyond the window the session ends
 * honestly and the UX falls back to a clean fresh launch.
 */
export const RECONNECT_GRACE_MS = 90_000;

/**
 * Card f4be2981 (sessions survive sleep). A helper at or above this version keeps
 * its agent alive for as long as the Mac is away and tells the relay to hold the
 * session with no 90s limit (`hold=1`). With such a helper the browser never gives
 * up on its own either; older helpers keep the 90s window above.
 */
export const LONG_HOLD_MIN_HELPER = "0.3.34";

export function supportsLongHold(helperVersion: string | null | undefined): boolean {
  const have = parseHelperVersion(helperVersion);
  const need = parseHelperVersion(LONG_HOLD_MIN_HELPER);
  if (!have || !need) return false;
  return compareHelperVersions(have, need) >= 0;
}

/** Reconnect backoff: 1s doubling, capped at 8s (old helpers) or 30s (long-hold). */
export function reconnectBackoffMs(attempt: number, longHold: boolean, rand: () => number = Math.random): number {
  const cap = longHold ? 30_000 : 8_000;
  return Math.min(1000 * 2 ** attempt, cap) + Math.floor(rand() * 250);
}

/** How long the Mac may be missing (browser link up) before the bar says "Still waiting for your Mac". */
export const LONG_WAIT_NOTICE_MS = 180_000;

export function shouldShowLongWait(args: {
  waitingSince: number | null;
  now: number;
  visible: boolean;
  online: boolean;
  browserLinkUp: boolean;
}): boolean {
  const { waitingSince, now, visible, online, browserLinkUp } = args;
  if (waitingSince === null || !visible || !online || !browserLinkUp) return false;
  return now - waitingSince > LONG_WAIT_NOTICE_MS;
}

/** A timer tick this much later than expected means the computer slept. */
export const CLOCK_JUMP_MS = 20_000;

/**
 * Bug (regression backfill, board card TBD): the minimum real time that must
 * have elapsed since a disconnect began before a refused reconnect (BAD_TOKEN)
 * is read as "this ended honestly while you were away" rather than a genuine
 * error. The wire gives no way to tell the two apart directly — the relay
 * sends the exact same generic reason for a legitimately expired grace window
 * and for a live rejection right now (see mapCloseCode's BAD_TOKEN case) — so
 * elapsed time is the best available signal: a real away-for-a-while gap
 * (asleep, network down for a while) is measured in tens of seconds to
 * minutes; a live bug or transient hiccup gets refused on the FIRST or second
 * attempt, within a couple of seconds of the drop. Comfortably below
 * RECONNECT_GRACE_MS so a genuine grace-expiry case still gets the calm
 * copy well before the window itself runs out.
 */
export const BAD_TOKEN_CALM_THRESHOLD_MS = 20_000;

/** Default dev relay (overridable via NEXT_PUBLIC_TERMINAL_RELAY_URL). */
export const DEFAULT_RELAY_URL = "ws://127.0.0.1:8787";

// Relay close codes (application-private range). These MUST stay in sync with
// terminal/relay/src/pairing.js → CLOSE. Duplicated (not imported) because the
// relay module is plain .mjs outside the app's TS build graph; the test pins the
// values so a drift is caught.
export const RELAY_CLOSE = Object.freeze({
  DUP_BROWSER: 4001,
  DUP_BRIDGE: 4002,
  PEER_GONE: 4004,
  OWNER_MISMATCH: 4005,
  BAD_TOKEN: 4006,
});

// Terminal P2 (E2EE) — these two are CLIENT-initiated closes (the browser leg
// closes its own socket with one of these codes; see use-terminal-session.ts's
// `wsRef.current?.close(...)` calls), not relay-issued, but they flow through
// the exact same `closed` event → `mapCloseCode` path as every other close, so
// they get their own reserved codes here rather than a parallel mechanism.
export const E2EE_CLOSE = Object.freeze({
  /** Phase B fail-closed (FR-5): TERMINAL_E2EE_REQUIRED is on and negotiation never completed within the grace window. */
  REQUIRED_NEGOTIATION_FAILED: 4011,
  /** Mid-session AEAD verification failure (FR-5): terminate before any unverified bytes are written. */
  VERIFY_FAILED: 4010,
});

export type TerminalStatus =
  | "idle"
  | "connecting"
  | "waiting-to-pair"
  | "connected"
  | "disconnected"
  | "session-ended"
  | "error";

export type TerminalErrorKind =
  | "owner-mismatch"
  | "bad-token"
  | "duplicate"
  | "connect-timeout"
  | "relay-unreachable"
  | "session-mint-failed"
  | "cap-reached"
  // Card f33a3621: too many started in the last few minutes. The tab waits
  // and asks again by itself (see `retryAt`).
  | "rate-limited"
  | "unknown"
  // Terminal P2 (E2EE) — see E2EE_CLOSE above. "e2ee-required" drives the
  // design's §3 fail-closed panel/dialog; "e2ee-verify-failed" drives §4's
  // calm "Secure link interrupted" overlay — deliberately its own kind, never
  // folded into the generic "unknown"/"relay-unreachable" buckets, so the
  // dock can render its distinct, non-alarming copy instead of a plain error.
  | "e2ee-required"
  | "e2ee-verify-failed";

export type EndedReason =
  | "user"
  | "remote"
  | "idle"
  | "max-duration"
  | "reconnect-failed"
  // Card 6b2cb8ac: a bridge that stops on purpose closes 1000 with a reason
  // token (terminal/shared/control-frames.mjs → BRIDGE END REASONS). These
  // are the ones the page tells apart. Every one except `helper-closed`
  // means the agent never really started, so there is nothing to resume.
  | "agent-stopped-early"
  | "agent-not-installed"
  | "folder-missing"
  | "folder-unavailable"
  | "folder-not-allowed"
  | "folder-lookup-failed"
  | "clone-failed"
  | "clone-no-access"
  | "git-missing"
  // Card 63a60792 (in-app setup): how a short install / sign-in session ended.
  // `setup-install-failed` and `setup-signin-failed` carry the exit code as detail.
  | "setup-installed"
  | "setup-install-failed"
  | "setup-signed-in"
  | "setup-signin-failed"
  | "helper-closed"
  // Card 4cd8270f: the agent ran, then something on the Mac killed it
  // (`pty-exit:signal-<n>`) or it quit with a non-zero code
  // (`pty-exit:code-<n>`). The conversation did run, so Resume stays.
  // `agent-force-stopped` is signals 9 (SIGKILL) and 15 (SIGTERM) only; any
  // other signal (a hang-up, a crash) is `agent-stopped-suddenly`.
  | "agent-force-stopped"
  | "agent-stopped-suddenly"
  | "agent-stopped-with-error";

export interface TerminalConnectionState {
  status: TerminalStatus;
  sessionId: string | null;
  errorKind: TerminalErrorKind | null;
  endedReason: EndedReason | null;
  /** The WebSocket close code that produced the current state (when applicable). */
  closeCode: number | null;
  /**
   * The WebSocket close REASON that produced the current state (when
   * applicable) — travels alongside `closeCode` everywhere it's set/cleared.
   * Card cbe60db5 rework 6: the relay reuses close code 4001 for TWO distinct
   * causes (terminal/relay/src/pairing.js → CLOSE.DUP_BROWSER vs
   * CLOSE.PREEMPTED) that only differ by this string — see
   * `isSameOwnerPreemptedClose` below for why the embedded dock needs it.
   */
  closeReason: string | null;
  /**
   * The per-user session cap the mint route reported alongside a
   * `cap_exceeded` refusal (its 409 body's `cap`). Lets the cap-reached pane
   * show the server's real limit rather than the client's configured default,
   * which can lag a changed TERMINAL_SESSION_CAP. Null except while
   * `errorKind === "cap-reached"` with a numeric cap in the refusal body.
   */
  refusalCap: number | null;
  /**
   * Card f33a3621: the server's own reason for refusing to start a session, so
   * the pane says what is really wrong. Null when the request never got an
   * answer, which is the one case where the connection is the likely cause.
   */
  refusalMessage?: string | null;
  /** When a `rate-limited` tab will ask again by itself (ms epoch). Null once it has stopped trying. */
  retryAt?: number | null;
  /**
   * Card 6b2cb8ac: extra detail for `endedReason` — the agent's exit code for
   * `agent-stopped-early` (from the bridge's `agent-stopped-early:<code>`
   * token), or `"old-helper"` when an old helper's bare `pty-exit` arrived
   * before any output (see the reducer's old-helper rule). Card 4cd8270f: the
   * signal number for `agent-force-stopped` / `agent-stopped-suddenly`, the exit code for
   * `agent-stopped-with-error`. Null otherwise.
   */
  endedDetail: string | null;
}

export type TerminalEvent =
  | { type: "connect" }
  | { type: "session-created"; sessionId: string }
  | {
      type: "session-mint-failed";
      refusal?: "cap" | "rate-limit";
      cap?: number;
      message?: string;
      retryAt?: number | null;
    }
  | { type: "auto-retry-stopped" }
  | { type: "relay-open" }
  | { type: "data" }
  | { type: "user-end" }
  | { type: "connect-timeout" }
  | { type: "reconnect-exhausted" }
  | { type: "link-silent" }
  | {
      type: "closed";
      code: number;
      reason?: string;
      sinceDisconnectMs?: number;
      /**
       * Card 6b2cb8ac old-helper rule inputs: whether ANY PTY bytes reached
       * this tab on this session, and the bridge's announced helper version.
       * Omitted (undefined) → the rule never fires.
       */
      ptyBytesSeen?: boolean;
      helperVersion?: string | null;
    }
  | { type: "reset" };

export const initialConnectionState: TerminalConnectionState = {
  status: "idle",
  sessionId: null,
  errorKind: null,
  endedReason: null,
  closeCode: null,
  closeReason: null,
  refusalCap: null,
  refusalMessage: null,
  retryAt: null,
  endedDetail: null,
};

/** A status that means "we are mid-handshake, no bridge stream yet". */
function isHandshaking(status: TerminalStatus): boolean {
  return status === "connecting" || status === "waiting-to-pair";
}

/**
 * Map a relay/WebSocket close into the resulting connection state. Pure so the
 * close-code policy is unit-tested independently of the socket.
 *
 * `priorStatus` disambiguates the generic/abnormal codes: an abnormal close while
 * still handshaking means "we never reached your machine" (error), whereas the
 * same code after a live stream means "the link dropped" (recoverable disconnect).
 *
 * `sinceDisconnectMs` disambiguates BAD_TOKEN specifically — see that case's
 * own doc. Defaults to 0 (never enough to earn the calm reading) so every
 * existing call site that doesn't thread it through keeps today's behavior.
 */
export function mapCloseCode(
  code: number,
  reason: string | undefined,
  priorStatus: TerminalStatus,
  sinceDisconnectMs = 0,
): Pick<TerminalConnectionState, "status" | "errorKind" | "endedReason"> & { endedDetail?: string | null } {
  switch (code) {
    case RELAY_CLOSE.OWNER_MISMATCH:
      return { status: "error", errorKind: "owner-mismatch", endedReason: null };
    case RELAY_CLOSE.BAD_TOKEN:
      // A grace-window reattach reuses the ORIGINAL token, no re-mint (see
      // RECONNECT_GRACE_MS's doc above) — while still handshaking, `priorStatus`
      // stays "disconnected" for the whole reattach loop (use-terminal-session.ts's
      // scheduleReconnect / reconnectNow's grace-reconnect branch never dispatch
      // "connect", by design, so isHandshaking(priorStatus) is false here). If the
      // relay has already torn the session down by the time that reattach lands
      // (e.g. a Mac sleep's grace window expired — ghost-sessions fix A), the SAME
      // 4006 fires for an honest "this ended while you were away", not a genuine
      // bad/tampered token.
      //
      // Bug fix (regression backfill): the wire gives NO way to tell "you were
      // away for a while" apart from "something is wrong right now" — the relay
      // sends the identical generic reason either way. The original version of
      // this fix treated every refused reconnect (any BAD_TOKEN once no longer
      // handshaking) as the calm case, which misreported a live freeze/drop as
      // an honest clean ending and hid the fact that something was actually
      // broken. Elapsed real time since the disconnect began is the best
      // available signal: a genuine away-for-a-while gap is tens of seconds to
      // minutes; a live bug or transient hiccup gets refused within the first
      // one or two (fast, sub-10s) reconnect attempts. Only a refusal AT OR
      // PAST that threshold — and only once past the initial handshake — gets
      // the calm ended copy, reusing "reconnect-failed"'s existing "We
      // couldn't reattach in time…" messaging; anything sooner still surfaces
      // as a real, actionable error.
      if (!isHandshaking(priorStatus) && sinceDisconnectMs >= BAD_TOKEN_CALM_THRESHOLD_MS) {
        return { status: "session-ended", errorKind: null, endedReason: "reconnect-failed" };
      }
      return { status: "error", errorKind: "bad-token", endedReason: null };
    case RELAY_CLOSE.DUP_BROWSER:
    case RELAY_CLOSE.DUP_BRIDGE:
      return { status: "error", errorKind: "duplicate", endedReason: null };
    case RELAY_CLOSE.PEER_GONE:
      // The bridge leg went away. Could be a clean exit or a drop — the relay
      // can't tell us which, so treat it as a (recoverable) disconnect.
      return { status: "disconnected", errorKind: null, endedReason: null };
    case E2EE_CLOSE.REQUIRED_NEGOTIATION_FAILED:
      return { status: "error", errorKind: "e2ee-required", endedReason: null };
    case E2EE_CLOSE.VERIFY_FAILED:
      return { status: "error", errorKind: "e2ee-verify-failed", endedReason: null };
    case 1000:
      // Normal closure — a clean session end. Parse the reason for the calm
      // idle / max-duration copy when the bridge supplied it.
      return { status: "session-ended", errorKind: null, ...parseEndedReason(reason) };
    default:
      // 1005 (no status), 1006 (abnormal) and anything unexpected.
      if (isHandshaking(priorStatus)) {
        return { status: "error", errorKind: "relay-unreachable", endedReason: null };
      }
      return { status: "disconnected", errorKind: null, endedReason: null };
  }
}

/**
 * Best-effort reason classification from a close-frame reason string.
 *
 * LOCK-STEP: the relay ends idle / max-duration sessions with code 1000 and a
 * reason built by terminal/relay/src/pairing.js → idleCloseReason / maxCloseReason
 * (shared by the Cloudflare DO and the Node stand-in). Those strings always contain
 * the substring "idle" / "max" respectively, which is exactly what this matches.
 * Keep the builders and this classifier in step — connection.test.ts pins the
 * default strings.
 */
/** Bridge end tokens (card 6b2cb8ac) the page maps to their own EndedReason. */
const BRIDGE_END_REASONS: ReadonlySet<string> = new Set([
  "agent-stopped-early",
  "agent-not-installed",
  "folder-missing",
  "folder-unavailable",
  "folder-not-allowed",
  "folder-lookup-failed",
  "clone-failed",
  "clone-no-access",
  "git-missing",
  "setup-installed",
  "setup-install-failed",
  "setup-signed-in",
  "setup-signin-failed",
]);

/** Bridge end tokens that mean the helper itself went away under a running agent. */
const HELPER_CLOSED_REASONS: ReadonlySet<string> = new Set(["sigterm", "sigint", "helper-gone"]);

/**
 * Classify a 1000 close reason. Bridge tokens first (exact, or the part before
 * ":" — `agent-stopped-early:1` carries the exit code as detail), then the
 * relay's idle / max-duration lifecycle reasons, else a plain remote end.
 */
export function parseEndedReason(reason: string | undefined): {
  endedReason: EndedReason;
  endedDetail: string | null;
} {
  const raw = (reason ?? "").trim();
  const colon = raw.indexOf(":");
  const token = (colon >= 0 ? raw.slice(0, colon) : raw).toLowerCase();
  const detail = colon >= 0 ? raw.slice(colon + 1).trim() || null : null;
  if (BRIDGE_END_REASONS.has(token)) {
    return {
      endedReason: token as EndedReason,
      endedDetail:
        token === "agent-stopped-early" || token === "setup-install-failed" || token === "setup-signin-failed"
          ? detail
          : null,
    };
  }
  if (HELPER_CLOSED_REASONS.has(token)) return { endedReason: "helper-closed", endedDetail: null };
  // Card 4cd8270f: `pty-exit:signal-9` / `pty-exit:code-1` — how the agent
  // ended (terminal/shared/control-frames.mjs → ptyExitReason). Detail is
  // the number. A bare `pty-exit` (clean quit) still falls through to "remote".
  if (token === "pty-exit" && detail) {
    const m = /^(signal|code)-(\d{1,3})$/.exec(detail);
    if (m) {
      const n = Number(m[2]);
      const endedReason: EndedReason =
        m[1] === "code" ? "agent-stopped-with-error" : n === 9 || n === 15 ? "agent-force-stopped" : "agent-stopped-suddenly";
      return { endedReason, endedDetail: String(n) };
    }
  }
  const r = raw.toLowerCase();
  if (r.includes("idle")) return { endedReason: "idle", endedDetail: null };
  if (r.includes("max")) return { endedReason: "max-duration", endedDetail: null };
  return { endedReason: "remote", endedDetail: null };
}

/** The first helper whose bridge reports why an agent stopped (card 6b2cb8ac). */
export const FIRST_HELPER_WITH_END_REASONS = "0.3.25";

function isOlderThanEndReasonHelper(version: string | null | undefined): boolean {
  // Missing or malformed → assume an old helper (same as the update nudge).
  return shouldShowHelperUpdateNudge(version, FIRST_HELPER_WITH_END_REASONS);
}


// ── same-owner takeover vs. genuine attach-rejection (card cbe60db5, rework 6) ─
//
// Nick's field test item 4: the tab a same-owner reconnect TOOK OVER showed the
// generic "This session is already open elsewhere" error — alarming, and wrong:
// that tab didn't fail to attach, it was deliberately (and successfully) handed
// off. mapCloseCode above deliberately leaves BOTH cases as errorKind "duplicate"
// (the underlying mechanism/status is unchanged — same as the popped-out window's
// `isPreemptedClose` in popout-channel.ts, which also never touches `status`) —
// only the embedded dock's PRESENTATION needs to tell them apart.
//
// Close code 4001 alone can't do that: the relay reuses DUP_BROWSER's code for
// BOTH a plain "someone else already has this" rejection AND a same-owner
// preemption (terminal/relay/src/pairing.js → CLOSE.DUP_BROWSER vs
// CLOSE.PREEMPTED) — they only differ by the close REASON string. The popped-out
// window doesn't need this finer check: within that narrow context (it only ever
// attaches to an already-live session it was handed) every 4001 IS a preemption.
// The embedded dock can genuinely race a STRANGER's attach attempt, so it needs
// the sharper signal.

/**
 * The relay's same-owner PREEMPTION reason string — the stale leg's 4001 close
 * when a newer same-owner attach (a reconnect / take-over from another tab)
 * replaces it. Duplicated (not imported) for the same reason RELAY_CLOSE is:
 * that module is plain .mjs outside the app's TS build graph; the relay's own
 * pairing.test.js pins the code, and connection.test.ts pins this string.
 */
export const PREEMPTED_CLOSE_REASON = "preempted";

/**
 * True when a close was the relay's same-owner preemption signal — this leg
 * was live (or attaching) and a newer same-owner attach just replaced it —
 * rather than a genuine "another leg already holds this session" rejection.
 * Any OTHER reason (including undefined/empty — an older relay that predates
 * this distinction, or a truly sub-less rejection) is treated as the honest
 * error, never guessed into a takeover: this only trusts the relay's own
 * close-frame reason, never the rendered error copy.
 */
export function isSameOwnerPreemptedClose(closeCode: number | null, closeReason: string | null): boolean {
  return closeCode === RELAY_CLOSE.DUP_BROWSER && closeReason === PREEMPTED_CLOSE_REASON;
}

/**
 * The connection state machine. Pure: `(state, event) => state`. Drives the dock's
 * six visible states; the component owns the side effects (fetch, socket, timers)
 * and feeds their outcomes back in as events.
 */
export function terminalReducer(
  state: TerminalConnectionState,
  event: TerminalEvent,
): TerminalConnectionState {
  switch (event.type) {
    case "connect":
      // Fresh attempt — clear any prior error/ended metadata.
      return {
        status: "connecting",
        sessionId: null,
        errorKind: null,
        endedReason: null,
        closeCode: null,
        closeReason: null,
        refusalCap: null,
        refusalMessage: null,
        retryAt: null,
        endedDetail: null,
      };

    case "session-created":
      // Only meaningful while we're opening a session; ignore stray late arrivals.
      if (state.status !== "connecting") return state;
      return { ...state, sessionId: event.sessionId };

    case "session-mint-failed":
      // Fix C (ghost-sessions): a mint refused for the per-user session cap
      // (`code: "cap_exceeded"` — see reportMintFailure/isCapRefusalMessage
      // in use-terminal-session.ts) gets its own errorKind so the PERSISTENT
      // pane can say what actually happened ("you're at your limit") instead
      // of the generic "check your connection" copy, which was flatly wrong
      // for a refusal that has nothing to do with connectivity. Every other
      // mint failure keeps the pre-existing generic errorKind.
      return {
        ...state,
        status: "error",
        errorKind:
          event.refusal === "cap"
            ? "cap-reached"
            : event.refusal === "rate-limit"
              ? "rate-limited"
              : "session-mint-failed",
        closeCode: null,
        closeReason: null,
        // Card 695c2c54: keep the server's own cap number alongside the
        // refusal so the pane can't disagree with the route that refused it.
        refusalCap: event.refusal === "cap" && typeof event.cap === "number" ? event.cap : null,
        refusalMessage: event.message ?? null,
        retryAt: event.refusal === "rate-limit" ? (event.retryAt ?? null) : null,
      };

    case "auto-retry-stopped":
      return state.errorKind === "rate-limited" ? { ...state, retryAt: null } : state;

    case "relay-open":
      // Relay reached; the bridge may not have attached yet → waiting-to-pair.
      if (state.status !== "connecting") return state;
      return { ...state, status: "waiting-to-pair", errorKind: null, endedReason: null };

    case "data":
      // First (or any) bytes from the bridge prove it's attached and streaming.
      if (state.status === "connected") return state;
      if (state.status === "waiting-to-pair" || state.status === "disconnected" || state.status === "connecting") {
        return { ...state, status: "connected", errorKind: null, endedReason: null, endedDetail: null, closeCode: null, closeReason: null };
      }
      // Deliberately NOT "error" here (fix/terminal-bringback-state-reset): a
      // genuine error (duplicate-preemption, owner-mismatch, connect-timeout, …)
      // has no LIVE socket to deliver bytes on — the relay already closed it, or
      // we never reached one — so a `data` event arriving while the reducer still
      // reads "error" can only be a STALE socket's late message. Reviving that to
      // "connected" would show a live terminal over a session this tab actually
      // lost. The one sanctioned exit from "error" is the explicit
      // connect → session-created reset `reconnectNow()` dispatches at the call
      // site (see decideReconnectNow below + use-terminal-session.ts) BEFORE it
      // reopens the socket — by the time real bytes can arrive, status is already
      // "connecting", not "error". Keep this guard strict.
      return state;

    case "user-end":
      return { ...state, status: "session-ended", endedReason: "user", endedDetail: null, errorKind: null };

    case "connect-timeout":
      // Only the connect clock — irrelevant once a stream is live.
      if (!isHandshaking(state.status)) return state;
      return { ...state, status: "error", errorKind: "connect-timeout", closeCode: null, closeReason: null };

    case "reconnect-exhausted":
      // The grace window / token validity elapsed while disconnected and no reattach
      // landed → an HONEST end (not an error). The saved work on the machine is safe;
      // the overlay offers a clean fresh launch. A user-end already terminal → keep it.
      if (state.status === "session-ended") return state;
      return { ...state, status: "session-ended", endedReason: "reconnect-failed", endedDetail: null, errorKind: null };

    case "link-silent":
      // The heartbeat watchdog declared the link DEAD: nothing inbound (PTY bytes
      // or hb-acks) for the whole silence threshold while the socket still LOOKS
      // open — silent link death (wifi off / network switch; macOS never RSTs).
      // Same recoverable outcome as a visible drop → disconnected, so the existing
      // grace-window reattach machinery takes over. Only meaningful from a live
      // stream; every other state already has an honest story (the watchdog only
      // runs while connected anyway — this guard is defence-in-depth).
      if (state.status !== "connected") return state;
      return { ...state, status: "disconnected", errorKind: null, endedReason: null };

    case "closed": {
      // A user-initiated end already produced the terminal state; the socket's own
      // close event must not clobber it back to a generic disconnect.
      if (state.status === "session-ended") {
        return { ...state, closeCode: event.code, closeReason: event.reason ?? null };
      }
      const mapped = mapCloseCode(event.code, event.reason, state.status, event.sinceDisconnectMs ?? 0);
      let endedReason = mapped.endedReason;
      let endedDetail = mapped.endedDetail ?? null;
      // Old-helper rule (card 6b2cb8ac): a helper older than 0.3.25 reports a
      // bare "pty-exit" even when the agent died before showing anything (the
      // Mac mini's 20ms deaths). No output ever reached this tab on this
      // session → treat it as "stopped straight away", with the Update button.
      if (
        event.code === 1000 &&
        endedReason === "remote" &&
        (event.reason ?? "").trim() === "pty-exit" &&
        event.ptyBytesSeen === false &&
        isOlderThanEndReasonHelper(event.helperVersion)
      ) {
        endedReason = "agent-stopped-early";
        endedDetail = "old-helper";
      }
      return { ...state, ...mapped, endedReason, endedDetail, closeCode: event.code, closeReason: event.reason ?? null };
    }

    case "reset":
      return { ...initialConnectionState };

    default:
      return state;
  }
}

/** Whether keystroke input should be sent (connected + not read-only). */
export function isInputEnabled(state: TerminalConnectionState, readOnly: boolean): boolean {
  return state.status === "connected" && !readOnly;
}

/**
 * Build the relay `browser`-leg attach URL. Mirrors the bridge's URL shape
 * (`/?session=<sid>&role=<leg>&token=<jwt>`) — see terminal/bridge/src/index.js.
 */
export function buildRelayUrl(baseUrl: string, sessionId: string, browserToken: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return (
    `${base}/?session=${encodeURIComponent(sessionId)}` +
    `&role=browser&token=${encodeURIComponent(browserToken)}`
  );
}

/**
 * Encode a resize control frame. Sent as a TEXT WebSocket frame; the bridge
 * distinguishes TEXT (control) from BINARY (data) and applies pty.resize. Must
 * match terminal/bridge/src/framing.js → encodeResize / parseControlMessage.
 * Returns null for non-sane dimensions (so the caller skips the send).
 */
export function encodeResizeMessage(cols: number, rows: number): string | null {
  if (!isValidDim(cols) || !isValidDim(rows)) return null;
  return JSON.stringify({ type: "resize", cols, rows });
}

/** A terminal dimension must be a positive, finite, sane integer. Exported so
 * callers building a resize-shaped payload elsewhere (e.g. the launch
 * deep-link's cols/rows, card cbe60db5 Bug B) validate with the SAME rule
 * rather than a hand-rolled duplicate. */
export function isValidDim(n: number): boolean {
  return Number.isInteger(n) && n > 0 && n <= 1000;
}

/**
 * The outcome of a resize attempt (fix/terminal-dock-launch-defects,
 * fix/terminal-dock-cold-launch-resize):
 *
 *   - "send"  — dims changed AND the frame can actually REACH the PTY → send now,
 *     advance the dedupe key.
 *   - "defer" — dims changed but the frame can't reach the PTY yet → the dedupe key
 *     must NOT advance. Advancing it here was the original bug: a launch-time
 *     resize computed the real dims, stamped the key, and the frame was lost — the
 *     PTY was then stuck at the relay's 80×24 default forever, because a later
 *     same-size send() from the SAME key would be (wrongly) treated as a no-op
 *     dedupe.
 *   - "skip"  — unchanged since the last SUCCESSFUL send → no-op. This preserves the
 *     existing live-socket dedupe (ResizeObserver churn while the socket is open and
 *     dims haven't actually changed must stay a no-op).
 *
 * "Reachable" is NOT the same as "socket OPEN": the relay drops browser→bridge
 * frames (with no buffering) whenever no bridge/peer is attached yet
 * (terminal/relay/src/index.js). On a cold autolaunch the browser's wss handshake
 * (~100-300ms) beats the helper→bridge attach (can take seconds), so the socket is
 * OPEN well before the bridge is attached — a resize sent in that window is
 * silently dropped by the relay even though `ws.readyState === OPEN`. The caller
 * must gate on the runtime "peer attached and forwarding" signal (connection status
 * === "connected", which flips on the first inbound PTY byte) rather than socket
 * OPEN alone.
 */
export type ResizeDecision =
  | { action: "send"; nextLastKey: string }
  | { action: "defer" }
  | { action: "skip" };

/**
 * Decide what to do with a computed resize `key` (`"${cols}x${rows}"`) given the
 * last key a resize was SUCCESSFULLY sent for and whether the frame can currently
 * REACH the PTY (socket OPEN *and* the bridge/peer is attached — see the
 * `ResizeDecision` doc comment above for why OPEN alone isn't enough). Pure so the
 * dedupe/defer policy is unit-tested without a socket.
 */
export function decideResize(key: string, lastKey: string, isReachable: boolean): ResizeDecision {
  if (key === lastKey) return { action: "skip" };
  if (!isReachable) return { action: "defer" };
  return { action: "send", nextLastKey: key };
}

/**
 * Redraw nudge after a reattach (card e5a062a3, cause B). The relay never
 * replays history and the bridge's resize handler only resizes the PTY, so a
 * same-size resize on reaching "connected" changes nothing: no SIGWINCH, no
 * repaint, and an idle agent leaves the reattached tab blank until it next
 * prints. Briefly narrowing by one column and then restoring the real width
 * is two genuine size changes, so the agent redraws its screen. Web-side only
 * (the bridge is untouched, no helper release). `null` when the width is too
 * small to narrow or the dims aren't sane, so the caller falls back to a
 * plain resize.
 */
export interface RedrawNudgePlan {
  squeeze: { cols: number; rows: number };
  restore: { cols: number; rows: number };
}

export function planRedrawNudge(cols: number, rows: number): RedrawNudgePlan | null {
  if (!isValidDim(cols) || !isValidDim(rows) || cols < 2) return null;
  return { squeeze: { cols: cols - 1, rows }, restore: { cols, rows } };
}

/** Gap between the squeeze and restore resizes, so the agent sees two distinct sizes. */
export const REDRAW_NUDGE_GAP_MS = 80;

/**
 * Single-flight generation guard for `connect()` (fix/terminal-connect-single-flight,
 * PR #88). Each `connect()` attempt claims the next generation via
 * `claimConnectGeneration`; after any `await` (the session mint) it re-checks with
 * `isConnectSuperseded` whether a LATER attempt has since claimed, and if so aborts
 * BEFORE firing a second deep link / opening a second socket. Without this, two
 * truly-concurrent attempts each mint a session + open a bridge → the relay's
 * single-attach tears both down (the "connect fires twice" bug). Pure so the guard
 * contract is unit-tested without a DOM/socket.
 */
export function claimConnectGeneration(current: number): number {
  return current + 1;
}

/** True if `claimed` is no longer the current generation — a newer attempt superseded it. */
export function isConnectSuperseded(claimed: number, current: number): boolean {
  return claimed !== current;
}

/**
 * Decide what `reconnectNow()` should do, pure so the call-site policy is
 * unit-tested without a socket/timer (fix/terminal-bringback-state-reset).
 *
 *   - "full-connect" — no retained pair at all (nothing was ever minted in this
 *     tab) → mint a fresh session via connect({autoLaunch:true}); there is no
 *     session to reattach. The ONLY decision that mints.
 *   - "grace-reconnect" — the AMBIENT case: a transient drop (status
 *     "disconnected", already being handled by the grace-window scheduler) or a
 *     healthy pair that's never dropped (deadline still 0) → reopen the SAME sid
 *     with the retained token via {reconnect:true} (skips CONNECT_TIMEOUT_MS —
 *     the grace window bounds these retries instead) and dispatch NOTHING, since
 *     the reducer is already in a state `relay-open`/`data` can drive forward.
 *     UNCHANGED, prod-proven behaviour.
 *   - "fresh-attach-reset" — status is "error" with a pair still on hand: the
 *     bring-back-from-pop-out case, where the dock's OWN leg was preempted
 *     (relay close 4001 → errorKind "duplicate") while the pop-out placeholder
 *     masked it. `terminalReducer`'s "error" state has no forward edge for
 *     `relay-open`/`data` (see the "data" case above), so silently reopening
 *     the socket — what "grace-reconnect" does — leaves the UI stuck on the
 *     stale error screen over a healthy link. The caller must dispatch an
 *     explicit connect → session-created reset (mirroring attachToExisting)
 *     BEFORE reopening, and open with {reconnect:false} so a dead relay
 *     produces an honest connect-timeout instead of hanging in "connecting"
 *     forever.
 *
 *   - "reattach-same-session" — a pair is on hand but this browser's own grace
 *     window is spent (card e5a062a3). That timer is only the browser's view:
 *     a socket that opened but never closed, a sleeping Mac or a throttled tab
 *     all let it lapse while the session is still running on the machine. This
 *     used to return "full-connect" and mint a brand-new session next to the
 *     live one. The caller now asks the reattach route about the SAME sid: live
 *     → reattach it with fresh tokens; genuinely ended → the existing ended /
 *     Resume panel. Never a silent mint.
 *
 * `status` is checked BEFORE the grace-window deadline math: an error status
 * can coexist with a spent-or-never-set deadline (a pop-out preemption never
 * routes through scheduleReconnect, so reconnectDeadlineRef never gets set at
 * all) — checking the deadline first would misroute this case into
 * "grace-reconnect".
 */
export type ReconnectNowDecision =
  | "full-connect"
  | "grace-reconnect"
  | "fresh-attach-reset"
  | "reattach-same-session";

export function decideReconnectNow(
  status: TerminalStatus,
  hasPair: boolean,
  now: number,
  reconnectDeadline: number,
): ReconnectNowDecision {
  if (!hasPair) return "full-connect";
  if (status === "error") return "fresh-attach-reset";
  const withinGraceWindow = reconnectDeadline === 0 || now < reconnectDeadline;
  return withinGraceWindow ? "grace-reconnect" : "reattach-same-session";
}

/** Relay base URL (public env), defaulting to the local dev relay. */
export function relayBaseUrl(): string {
  return process.env.NEXT_PUBLIC_TERMINAL_RELAY_URL || DEFAULT_RELAY_URL;
}

// ── grace-window control frames (browser leg) ─────────────────────────────────
//
// The relay sends the SURVIVING leg TEXT control frames while it HOLDS a session
// open for the reconnect grace window. These detectors mirror the shared
// definitions in terminal/shared/control-frames.mjs (encodePeerDegradedFrame /
// encodePeerReattachedFrame). Duplicated (not imported) for the same reason
// RELAY_CLOSE is: that module is plain .mjs outside the app's TS build graph — the
// drift is pinned by connection.test.ts, which imports the real encoders and checks
// these detectors agree byte-for-byte.

// 200 (not the original 64, bumped from 160 for the `conv` field) is sized to
// fit the bridge-version frame's worst case — `v` (semver) plus a full
// 80-char `host` (sanitizeMachineLabel's own cap) plus a 36-char `conv` UUID
// (exact-conversation Resume, rework 5) plus JSON overhead (176 bytes
// measured, terminal/shared/control-frames.mjs) — while staying a trivially
// bounded size for every other (much shorter) control frame that shares this
// same gate. Kept in lockstep with the .mjs's own isControlFrame.
function isControlFrame(text: string, tag: string): boolean {
  if (text.length === 0 || text.length > 200) return false;
  try {
    const msg = JSON.parse(text) as unknown;
    return !!msg && typeof msg === "object" && (msg as { t?: unknown }).t === tag;
  } catch {
    return false;
  }
}

/** The relay is HOLDING this session: our peer dropped and may re-attach — keep the stream. */
export function isPeerDegradedFrame(text: string): boolean {
  return isControlFrame(text, "peer-degraded");
}

/** The pair is whole again inside the window — resume. */
export function isPeerReattachedFrame(text: string): boolean {
  return isControlFrame(text, "peer-reattached");
}

// ── app-level heartbeat + silent-link watchdog (fix/terminal-dock-heartbeat) ──
//
// macOS never RSTs a socket when the network silently dies (wifi off / network
// switch), and the dock only left "connected" on SOCKET events — so a silent link
// death froze the pill on "Connected" forever. The protocol-level pings the bridge
// relies on are invisible to browser JS, so the dock probes at the APP level:
// while connected it sends `{"t":"hb"}` every HEARTBEAT_INTERVAL_MS and the relay
// echoes `{"t":"hb-ack"}` to the probing leg only (hibernation-safe auto-response;
// never forwarded, never extends the relay's idle clock). The watchdog declares
// the link dead when NOTHING inbound — PTY bytes or acks — has arrived for
// LINK_SILENT_AFTER_MS, but ONLY once ARMED by the socket's first ack: an OLD
// relay never acks, so the watchdog stays disarmed there and pre-watchdog
// behaviour is unchanged (version-skew gate).
//
// The frame is duplicated (not imported) from terminal/shared/control-frames.mjs
// for the same reason RELAY_CLOSE is — that module is plain .mjs outside the app's
// TS build graph. connection.test.ts pins both directions byte-for-byte against
// the real .mjs encoders, so any drift fails there.

/** Cadence of the dock's `{"t":"hb"}` probe while connected. */
export const HEARTBEAT_INTERVAL_MS = 15_000;

/**
 * Silence threshold: nothing inbound for LONGER than this (strictly) → the link is
 * declared dead. Three heartbeat intervals — one lost ack is never a false alarm.
 */
export const LINK_SILENT_AFTER_MS = 45_000;

/**
 * Watchdog poll cadence. Each check computes WALL-CLOCK elapsed, so a hidden tab's
 * timer clamping can only DELAY detection, never fake recency; the dock also
 * re-checks immediately on visibilitychange→visible and online/offline.
 */
export const LINK_SILENT_CHECK_MS = 5_000;

/** The exact TEXT frame the dock sends as its liveness probe (mirrors encodeHeartbeatFrame in the .mjs). */
export function encodeHeartbeatFrame(): string {
  return JSON.stringify({ t: "hb" });
}

/** The relay's heartbeat echo — proof the link is alive. NEVER content: not written to the xterm, not logged. */
export function isHeartbeatAckFrame(text: string): boolean {
  return isControlFrame(text, "hb-ack");
}

/**
 * The watchdog verdict, pure so the boundary is unit-tested: dead only when ARMED
 * (this socket has acked at least once) AND the silence STRICTLY exceeds the
 * threshold. Unarmed → never (old-relay skew gate).
 */
export function shouldDeclareLinkSilent(lastInboundAt: number, now: number, armed: boolean): boolean {
  return armed && now - lastInboundAt > LINK_SILENT_AFTER_MS;
}

/**
 * Probe-before-declare (1–2 Sep 2026 incident): a HIDDEN tab's `setInterval`s are
 * throttled by Chrome/Brave to roughly once a minute, so the 15 s heartbeat can
 * legitimately go unsent for longer than LINK_SILENT_AFTER_MS while the socket is
 * perfectly healthy. Declaring the link dead the instant the tab is visible again
 * (or on the first throttled tick) closed good sockets and forced a needless
 * reattach on every tab switch. Instead: when silence crosses the threshold, send
 * one heartbeat and give its ack this long to arrive; only then declare.
 */
export const LINK_SILENT_PROBE_MS = 5_000;

/**
 * Second half of the watchdog verdict, pure: the probe was sent at `probeSentAt`;
 * declare the link dead only if NOTHING inbound has arrived since the probe
 * (any inbound frame — an ack or PTY bytes — proves the link) and the probe
 * window has fully elapsed.
 */
export function shouldDeclareAfterProbe(lastInboundAt: number, probeSentAt: number, now: number): boolean {
  return lastInboundAt < probeSentAt && now - probeSentAt >= LINK_SILENT_PROBE_MS;
}

/**
 * Reattach-without-relaunch (1–2 Sep 2026 incident): a reattach used to fire the
 * resume deep link unconditionally, so the local helper forked a SECOND bridge
 * for a session whose bridge was still live — the relay preempted the original
 * and its claude was killed and resumed on every hard refresh / Reconnect. The
 * browser now attaches first and waits this long for proof the bridge is live
 * (the relay replays the bridge-version announcement and broadcasts
 * peer-reattached the moment the pair is whole; PTY bytes count too). Only if
 * nothing arrives does the relaunch fire. Bridge tokens live 5 minutes, so the
 * wait costs nothing.
 */
export const RELAUNCH_IF_BRIDGE_SILENT_MS = 3_000;

// ── helper-version announcement (release-gate rework 2a) ──────────────────────
//
// The relay forwards the BRIDGE's own announced version to the BROWSER leg as a
// `{"t":"bridge-version","v":"x.y.z"}` TEXT control frame — attach-ordering
// independent (sent whenever the relay learns a version, whichever leg shows up
// second) — see terminal/relay/src/index.js §5b and terminal/shared/control-frames.mjs.
// Duplicated (not imported) for the same reason RELAY_CLOSE/isPeerDegradedFrame
// are: that module is plain .mjs outside the app's TS build graph; connection.test.ts
// pins both directions byte-for-byte against the real .mjs encoder. The
// comparison/gating POLICY over the extracted version string lives in
// src/lib/terminal/helper-version.ts, deliberately decoupled from this framing.

/** The relay is telling us which helper version the bridge announced. */
export function isBridgeVersionFrame(text: string): boolean {
  return isControlFrame(text, "bridge-version");
}

/** Extract the announced version from a bridge-version control frame, or null
 *  for anything malformed/hostile (a non-string `v`, bad JSON, wrong tag). */
export function parseBridgeVersionFrame(text: string): string | null {
  if (!isControlFrame(text, "bridge-version")) return null;
  try {
    const msg = JSON.parse(text) as { v?: unknown };
    return typeof msg.v === "string" ? msg.v : null;
  } catch {
    return null;
  }
}

// ── machine identity (Nick's sign-off change 2) ───────────────────────────────
//
// The SAME bridge-version frame gains an optional `host` field carrying the
// bridge's machine identity (terminal/shared/control-frames.mjs's
// MACHINE IDENTITY header comment has the full picture). Extracted here rather
// than folded into parseBridgeVersionFrame so a frame carrying only ONE of the
// two fields still yields a clean result for whichever one it's missing,
// instead of the caller having to re-parse the JSON itself.

/** Extract the announced HOST from a bridge-version control frame, or null for
 *  anything absent/malformed (a non-string `host`, bad JSON, wrong tag) — an
 *  OLD bridge never sends `host` at all, which parses identically to "unknown"
 *  here (the same graceful-degrade shape as a missing `v`). */
export function parseBridgeVersionHost(text: string): string | null {
  if (!isControlFrame(text, "bridge-version")) return null;
  try {
    const msg = JSON.parse(text) as { host?: unknown };
    return typeof msg.host === "string" ? msg.host : null;
  } catch {
    return null;
  }
}

// ── exact-conversation resume (rework 5, card cbe60db5) ───────────────────────
//
// The SAME bridge-version frame gains an optional `conv` field carrying the id
// of the claude conversation the bridge just spawned/resumed (terminal/shared/
// control-frames.mjs's EXACT-CONVERSATION RESUME header comment has the full
// picture). Extracted here rather than folded into parseBridgeVersionFrame for
// the same reason parseBridgeVersionHost is separate: a frame carrying only
// SOME of the three fields still yields a clean result for whichever ones are
// present.

/** Strict UUID shape — mirrors control-frames.mjs's `sanitizeConversationId`.
 *  Duplicated (not imported) for the same reason RELAY_CLOSE/isControlFrame
 *  are: that module is plain .mjs outside the app's TS build graph. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Extract + validate the claude conversation id from a bridge-version control
 *  frame, or null for anything absent/malformed/hostile (a non-string/non-UUID
 *  `conv`, bad JSON, wrong tag) — an OLD bridge never sends `conv` at all,
 *  which parses identically to "unknown" here. */
export function parseBridgeVersionConv(text: string): string | null {
  if (!isControlFrame(text, "bridge-version")) return null;
  try {
    const msg = JSON.parse(text) as { conv?: unknown };
    if (typeof msg.conv !== "string") return null;
    const trimmed = msg.conv.trim();
    return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
  } catch {
    return null;
  }
}

// ── options the Mac's program can't do (card ea6519ad) ───────────────────────
//
// The same frame's `dropped` list names what the bridge left out of the launch
// because the installed Codex or Antigravity is too old for it, so the page
// doesn't show a badge for something the session hasn't got.

export type LeftOutOption = "auto" | "remote-control" | "model";
const LEFT_OUT_OPTIONS: readonly LeftOutOption[] = ["auto", "remote-control", "model"];

/** The options a bridge-version frame says were left out; empty when it says
 *  nothing (every option applied, or an older bridge) or is malformed. */
export function parseBridgeVersionDropped(text: string): LeftOutOption[] {
  if (!isControlFrame(text, "bridge-version")) return [];
  try {
    const msg = JSON.parse(text) as { dropped?: unknown };
    if (!Array.isArray(msg.dropped)) return [];
    return LEFT_OUT_OPTIONS.filter((option) => (msg.dropped as unknown[]).includes(option));
  } catch {
    return [];
  }
}

// ── E2EE capability negotiation (Terminal P2, FR-5) ───────────────────────────
//
// The SAME bridge-version frame gains an optional `e2ee` boolean — the bridge
// announces it once it's collected a session key (terminal/bridge/src/index.js;
// terminal/shared/control-frames.mjs's encodeBridgeVersionFrame). Extracted
// here for the same reason host/conv are separate accessors.

/** Extract the bridge's announced E2EE capability, or `false` for anything
 *  absent/malformed (a non-`true` `e2ee`, bad JSON, wrong tag) — never trust
 *  a missing/garbled field as capable by default. */
export function parseBridgeVersionE2ee(text: string): boolean {
  if (!isControlFrame(text, "bridge-version")) return false;
  try {
    const msg = JSON.parse(text) as { e2ee?: unknown };
    return msg.e2ee === true;
  } catch {
    return false;
  }
}

// ── msg-count frame (card 8d85be83) ──────────────────────────────────────────
//
// `{"t":"msg-count","n":3}` — a running count of messages from other sessions
// that have reached this session, sent by the bridge (no message text).
// Mirrors terminal/shared/control-frames.mjs → parseMsgCountFrame: a whole
// number from 0 to 1,000,000.

const MAX_MSG_COUNT = 1_000_000;

export function isMsgCountFrame(text: string): boolean {
  if (text.length === 0 || text.length > 64) return false;
  try {
    const msg = JSON.parse(text) as unknown;
    return !!msg && typeof msg === "object" && (msg as { t?: unknown }).t === "msg-count";
  } catch {
    return false;
  }
}

export function parseMsgCountFrame(text: string): number | null {
  if (!isMsgCountFrame(text)) return null;
  try {
    const n = (JSON.parse(text) as { n?: unknown }).n;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_MSG_COUNT) return null;
    return n;
  } catch {
    return null;
  }
}

// ── session-named frame (card e90cd22f) ──────────────────────────────────────
//
// `{"t":"session-named"}`: bridge → browser TEXT frame, sent when the session
// has just given itself a name. It says only that there is something new to
// read; the name itself never travels in it. Mirrors
// terminal/shared/control-frames.mjs.

export function isSessionNamedFrame(text: string): boolean {
  if (text.length === 0 || text.length > 64) return false;
  try {
    const msg = JSON.parse(text) as unknown;
    return !!msg && typeof msg === "object" && (msg as { t?: unknown }).t === "session-named";
  } catch {
    return false;
  }
}

// ── bridge-cwd frame (card 6b2cb8ac) ─────────────────────────────────────────
//
// `{"t":"bridge-cwd","cwd":"/abs/path"}` — sent by a 0.3.25+ bridge once it has
// resolved the project folder on the Mac (its saved folder, an existing
// checkout, a fresh download or a new folder). Mirrors
// terminal/shared/control-frames.mjs → parseBridgeCwdFrame: its own length
// gate (a folder can be longer than isControlFrame's 200 chars), absolute
// POSIX only, at most 1024 characters, no control characters.

const MAX_BRIDGE_CWD_LENGTH = 1024;

export function isBridgeCwdFrame(text: string): boolean {
  if (text.length === 0 || text.length > MAX_BRIDGE_CWD_LENGTH + 64) return false;
  try {
    const msg = JSON.parse(text) as unknown;
    return !!msg && typeof msg === "object" && (msg as { t?: unknown }).t === "bridge-cwd";
  } catch {
    return false;
  }
}

export function parseBridgeCwdFrame(text: string): string | null {
  if (!isBridgeCwdFrame(text)) return null;
  try {
    const cwd = (JSON.parse(text) as { cwd?: unknown }).cwd;
    if (typeof cwd !== "string" || !cwd.startsWith("/") || cwd.length > MAX_BRIDGE_CWD_LENGTH) return null;
    if (/[\u0000-\u001f\u007f]/.test(cwd)) return null;
    return cwd;
  } catch {
    return null;
  }
}

