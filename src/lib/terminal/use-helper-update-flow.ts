"use client";

// In-app terminal — the effectful half of the "stand-down-first" update flow
// (card cc74a067, design §3 flows A/D). `helper-update-flow.ts` owns the pure
// phase reducer + copy; this hook owns the actual network calls at each
// transition (end any live sessions, send the `quiesce` command, poll
// `/api/terminal/helper/status` until the helper disconnects or
// QUIESCE_TIMEOUT_MS elapses, then download) so every "Update now" button
// drives the EXACT same sequence instead of one re-implementing (or
// skipping) it.
//
// Extracted from `terminal-my-sessions-panel.tsx` (the only safe
// implementation) so `terminal-session-chooser.tsx`'s "Update now" — which
// used to be a bare `<a href>` straight to the download, no quiesce at all —
// can share it too. Nick's binding instruction: "both buttons need to stop
// the old version first."
//
// Either outcome of quiescing (settled or timed out) starts the download
// regardless (design: the whole point is drag-to-Applications always
// succeeds because nothing is running by then) — see the "ready" /
// "quiesce-timeout" effect below.

import { useCallback, useEffect, useState } from "react";
import {
  INITIAL_UPDATE_FLOW_STATE,
  QUIESCE_TIMEOUT_MS,
  isUpdateFlowSettled,
  updateFlowReducer,
  type UpdateFlowPhase,
  type UpdateFlowState,
} from "./helper-update-flow";
import { helperDownloadUrlFor, readArchitectureHint, readPlatformSignals, resolveTerminalPlatform } from "./platform";
import type { HelperStatus } from "./helper-row";
import { thisMacMachineNames, thisMacStatusQuery } from "./machine-identity";

/** How long to wait for a helper to quit after a close order that went out
 *  only through the sessions (its own control link being down), before the
 *  "taking a moment to close" notice. */
const LINK_DOWN_CLOSE_WAIT_MS = 3000;

export interface UseHelperUpdateFlowOptions {
  /** The caller's current live-session count (across all of the user's
   *  ideas) — read whenever "Update now" is clicked, to decide confirm-first
   *  vs straight-to-quiescing (see `updateFlowReducer`'s `update-clicked`),
   *  and again once quiescing starts, to decide whether there's anything to
   *  end first. */
  sessionCount: number;
  /** Fires once, right as quiescing begins (before ending sessions / sending
   *  the quiesce command). The My sessions panel uses this to mark the
   *  resulting disconnect as deliberate so it isn't mis-recorded as an
   *  "idle-quit" (see helper-relaunch-signal.ts) — optional, since callers
   *  without that bookkeeping (the chooser) have nothing to do here. */
  onQuiesceStart?: () => void;
  /** Fires once quiescing has settled (or timed out), right before the
   *  download navigation — callers use this to refresh their own
   *  session-list / helper-status view so it reflects the now-quiesced
   *  helper. */
  onSettled?: () => void;
}

export interface UseHelperUpdateFlowResult {
  phase: UpdateFlowPhase;
  /** Only meaningful while `phase === "confirming"` — the live-session count
   *  that will end if the user confirms. */
  confirmSessionCount: number;
  /** "Update now" was clicked. */
  start: () => void;
  /** The inline confirm's "End sessions & update". */
  confirm: () => void;
  /** The inline confirm's "Not now". */
  cancel: () => void;
  /** Clears a lingering "ready"/"quiesce-timeout" notice — a no-op from any
   *  other phase. For callers whose own state (and this hook's) outlives a
   *  single open/close cycle of the surface that shows it (the My sessions
   *  panel's popover), so a stale notice doesn't linger forever once
   *  reopened. */
  resetIfSettled: () => void;
}

/**
 * Drives the shared quiesce-then-download flow described above. Both
 * `TerminalMySessionsPanel` and `TerminalSessionChooser` call this from
 * their "Update now" button so the old helper is always stood down before
 * the new DMG downloads.
 */
export function useHelperUpdateFlow({
  sessionCount,
  onQuiesceStart,
  onSettled,
}: UseHelperUpdateFlowOptions): UseHelperUpdateFlowResult {
  const [state, setState] = useState<UpdateFlowState>(INITIAL_UPDATE_FLOW_STATE);

  const start = useCallback(() => {
    // Card 6b2cb8ac: a browser that knows no Mac name never ends anything
    // (it can't tell which sessions are on this Mac), so there is nothing to
    // confirm — straight to the download.
    const count = thisMacMachineNames().length > 0 ? sessionCount : 0;
    setState((s) => updateFlowReducer(s, { type: "update-clicked", sessionCount: count }));
  }, [sessionCount]);
  const confirm = useCallback(() => {
    setState((s) => updateFlowReducer(s, { type: "confirmed" }));
  }, []);
  const cancel = useCallback(() => {
    setState((s) => updateFlowReducer(s, { type: "cancelled" }));
  }, []);
  const resetIfSettled = useCallback(() => {
    setState((s) => (isUpdateFlowSettled(s.phase) ? INITIAL_UPDATE_FLOW_STATE : s));
  }, []);

  // Drive the "quiescing" phase: end any live sessions first (only reached
  // via "confirming" when sessions existed), send the quiesce command, then
  // poll helper status until it reports not-connected or QUIESCE_TIMEOUT_MS
  // elapses (design §3 flow A's fallback notice) — the download starts
  // regardless (§3 flow A caption), just with a different notice.
  useEffect(() => {
    if (state.phase !== "quiescing") return;
    let cancelled = false;
    onQuiesceStart?.();
    const hadSessions = sessionCount > 0;
    // Card 6b2cb8ac: only THIS Mac. The relay now keeps one helper link per
    // Mac; `machines` targets this one, and the end call ends only this
    // Mac's sessions. With no known name (a browser that has never launched a
    // session) nothing is ended or closed: the download starts at once, with
    // the honest "couldn't reach the helper to close it" notice.
    const machines = thisMacMachineNames();
    (async () => {
      if (machines.length === 0) {
        if (!cancelled) setState((s) => updateFlowReducer(s, { type: "quiesce-undelivered" }));
        return;
      }
      // Card 943aeb0f: the end call also carries "close the helper after this"
      // (the relay hands it to each session's bridge, which tells its helper).
      // That route works when the helper's own control link is down, so a
      // session taking the order counts as delivered below.
      let closeOrderedViaSessions = false;
      if (hadSessions) {
        try {
          const endRes = await fetch("/api/terminal/session/end", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ all: true, machines, closeHelper: true }),
          });
          const endBody = (await endRes.json().catch(() => null)) as { helperCloseOrdered?: unknown } | null;
          closeOrderedViaSessions = endBody?.helperCloseOrdered === true;
        } catch {
          /* best effort — the quiesce command below still proceeds */
        }
      }
      // `delivered:false` is the relay's honest "no live helper connection to
      // hand this to" (src/app/api/terminal/helper/command/route.ts). It is
      // NOT the same as the helper having quit: the helper's control
      // connection can be down while the process is very much alive (Nick,
      // 6 Sep 2026, card 3280f13c — prod log showed exactly this, the flow
      // then reported "the helper has closed", and Finder refused the drag as
      // "in use"). Polling status would only compound it — `connected:false`
      // is the same absent connection — so stop here and say so.
      let delivered: boolean | undefined;
      try {
        const res = await fetch("/api/terminal/helper/command", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cmd: "quiesce", machines }),
        });
        if (res.ok) {
          const body = (await res.json().catch(() => null)) as { delivered?: unknown } | null;
          if (typeof body?.delivered === "boolean") delivered = body.delivered;
        }
      } catch {
        /* best effort — the poll below still resolves via timeout */
      }
      if (cancelled) return;
      if (delivered === false && !closeOrderedViaSessions) {
        setState((s) => updateFlowReducer(s, { type: "quiesce-undelivered" }));
        return;
      }
      // Card 943aeb0f (rework): the control link is down AND the close order
      // went out through the sessions. Status reads that same down link, so
      // "not connected" proves nothing (an installed helper that ignores the
      // new order keeps running — the card 3280f13c false "closed"). Give the
      // helper a moment to quit, then show the existing "taking a moment to
      // close" notice; never "ready" from this poll.
      if (delivered !== true && closeOrderedViaSessions) {
        await new Promise((r) => setTimeout(r, LINK_DOWN_CLOSE_WAIT_MS));
        if (cancelled) return;
        setState((s) => updateFlowReducer(s, { type: "quiesce-timed-out" }));
        return;
      }

      const deadline = Date.now() + QUIESCE_TIMEOUT_MS;
      while (!cancelled) {
        let settled = false;
        try {
          const res = await fetch(`/api/terminal/helper/status${thisMacStatusQuery(machines)}`);
          if (res.ok) {
            const status = (await res.json()) as HelperStatus;
            settled = status.connected === false;
          }
        } catch {
          /* transient — keep polling until the deadline */
        }
        if (cancelled) return;
        if (settled) {
          setState((s) => updateFlowReducer(s, { type: "quiesce-settled" }));
          return;
        }
        if (Date.now() >= deadline) {
          setState((s) => updateFlowReducer(s, { type: "quiesce-timed-out" }));
          return;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, sessionCount]);

  // Every outcome of quiescing starts the download (design: the whole point
  // is drag-to-Applications always succeeds because nothing is running by
  // now — and when we couldn't make that true, the notice says what to do)
  // and lets the caller refresh whatever it shows for the helper.
  useEffect(() => {
    if (!isUpdateFlowSettled(state.phase)) return;
    // Card 51d424f7: a Windows PC gets the Windows installer (ARM when the
    // browser says so); the Mac download is unchanged and immediate.
    const platform = resolveTerminalPlatform(readPlatformSignals());
    if (platform.os === "windows") {
      void readArchitectureHint().then((arch) => window.location.assign(helperDownloadUrlFor(platform, arch)));
    } else {
      window.location.assign(helperDownloadUrlFor(platform));
    }
    onSettled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  return {
    phase: state.phase,
    confirmSessionCount: state.phase === "confirming" ? state.sessionCount : 0,
    start,
    confirm,
    cancel,
    resetIfSettled,
  };
}
