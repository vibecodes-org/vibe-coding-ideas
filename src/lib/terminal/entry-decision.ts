// Session entry chooser + reload-reattach (card cbe60db5) — the top-level
// PURE decision every terminal entry point (dock chevron, board toolbar "In
// the browser", a task-launch bus event) routes through before it's allowed
// to mint or attach anything (design's Common Foundations F1 + the instant-
// continue variant).
//
// Exactly one of three outcomes, in this priority order:
//   1. instant-continue — a fresh (<60s) snapshot for a sid that IS a live,
//      owned session in the registry → reattach it immediately, no click.
//   2. chooser           — any other live session, or any recent (≤48h)
//      ended session exists → render the chooser, mint nothing until a
//      click.
//   3. empty-launch      — nothing live, or ended in the last 48h, anywhere → today's
//      unchanged open→launch behaviour (F1: "there is nothing to choose
//      between, and this is explicitly fine").
//
// Bug 9fb9fced (2026-08-17): `isRecentEnded` used to also require a recorded
// `cwd`, mirroring chooser-data.ts's old F4 filter. A session whose cwd was
// never recorded (the PATCH that saves it only fires when the launch already
// had a known project path) then read as neither live nor recent — this
// function returned `empty-launch`, and the dock silently minted a brand-new
// session instead of showing the chooser/ended screen for a session that had
// in fact just ended. `cwd` is no longer part of this predicate; a recently-
// ended row with no recorded folder still routes to `chooser` (it just can't
// offer Resume there — see chooser-data.ts's matching fix).

import { LAUNCH_ASK_WINDOW_MS, endedWithin } from "./chooser-data";
import { isSnapshotFresh } from "./session-snapshot";

/** The minimal per-row shape this decision needs — a subset of ChooserRegistryRow. */
export interface EntryRegistryRow {
  sid: string;
  status: "active" | "ended";
  cwd: string | null;
  endedAt: string | null;
}

export interface EntrySnapshotInfo {
  sid: string;
  savedAt: number;
}

export type EntryDecision =
  | { kind: "instant-continue"; sids: string[] }
  | { kind: "chooser" }
  | { kind: "empty-launch" };

// 48h on purpose, although the list itself goes back 14 days (card 93f562ae):
// showing older sessions must not make opening a terminal stop to ask more often.
function isRecentEnded(row: EntryRegistryRow, nowMs: number): boolean {
  return row.status === "ended" && endedWithin(row.endedAt, LAUNCH_ASK_WINDOW_MS, nowMs);
}

/**
 * `rows` — every one of the caller's registry rows (active + recently-ended,
 * exactly what the extended list route returns: ended rows go back 14 days, and
 * only those within `LAUNCH_ASK_WINDOW_MS` count here). `snapshotInfos` — this tab's own
 * `vc:term:snap:<sid>` metadata for EVERY sid the tab holds (see
 * session-snapshot.ts's `readTabSids`), in attach order; empty when nothing
 * was ever saved in this tab.
 *
 * Multi-terminal reload restore (Nick's field report 2026-08-22): this used
 * to take a single snapshot info (the one `vc:term:last-sid`), so a tab with
 * two live terminals only ever got one back after a refresh. Instant-continue
 * now returns every sid that is BOTH fresh-snapshotted in this tab AND still
 * an active, owned row in the registry — each is reattached exactly the way
 * the single one was.
 */
export function decideEntryBehaviour(
  rows: EntryRegistryRow[],
  snapshotInfos: readonly EntrySnapshotInfo[],
  nowMs: number = Date.now(),
): EntryDecision {
  const continueSids = snapshotInfos
    .filter(
      (info) =>
        isSnapshotFresh(info.savedAt, nowMs) &&
        rows.some((r) => r.sid === info.sid && r.status === "active"),
    )
    .map((info) => info.sid);
  if (continueSids.length > 0) return { kind: "instant-continue", sids: continueSids };

  const hasLive = rows.some((r) => r.status === "active");
  const hasRecent = rows.some((r) => isRecentEnded(r, nowMs));
  if (hasLive || hasRecent) return { kind: "chooser" };

  return { kind: "empty-launch" };
}

/**
 * Card fb854f9e: "+" / "In the browser" ask this at CLICK time (not the
 * page-load decision, which goes stale after an instant-continue load).
 * True when there is anything to choose between: any recent (≤48h) ended
 * row, or any active row whose sid isn't already open as a tab in this
 * dock. A session already open here is not a choice. Mints directly only
 * when this is false.
 */
export function hasSessionChoice(
  rows: readonly EntryRegistryRow[],
  openSids: ReadonlySet<string>,
  nowMs: number = Date.now(),
): boolean {
  return rows.some((r) =>
    r.status === "active" ? !openSids.has(r.sid) : isRecentEnded(r, nowMs),
  );
}
