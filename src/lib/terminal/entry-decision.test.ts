import { describe, it, expect } from "vitest";
import { decideEntryBehaviour, hasSessionChoice, type EntryRegistryRow } from "./entry-decision";
import { SNAPSHOT_FRESHNESS_MS } from "./session-snapshot";
import { LAUNCH_ASK_WINDOW_MS } from "./chooser-data";

const NOW = Date.parse("2026-07-20T12:00:00.000Z");

function row(overrides: Partial<EntryRegistryRow> & { sid: string }): EntryRegistryRow {
  return { status: "active", cwd: null, endedAt: null, ...overrides };
}

describe("decideEntryBehaviour", () => {
  it("empty-launch when there is nothing live or recent anywhere", () => {
    expect(decideEntryBehaviour([], [], NOW)).toEqual({ kind: "empty-launch" });
  });

  it("chooser when a live session exists, with no snapshot", () => {
    const rows = [row({ sid: "live-1", status: "active" })];
    expect(decideEntryBehaviour(rows, [], NOW)).toEqual({ kind: "chooser" });
  });

  it("chooser when only a recent (≤48h, recorded-folder) ended session exists", () => {
    const rows = [row({ sid: "ended-1", status: "ended", cwd: "~/projects/a", endedAt: new Date(NOW - 60_000).toISOString() })];
    expect(decideEntryBehaviour(rows, [], NOW)).toEqual({ kind: "chooser" });
  });

  // Bug 9fb9fced (2026-08-17): this used to assert "empty-launch" — a
  // null-cwd ended row was treated as neither live nor recent, so the dock
  // silently minted a brand-new session instead of showing the chooser (or
  // the session-ended screen) for a session that had, in fact, just ended.
  // `cwd` is no longer part of `isRecentEnded`'s predicate; see
  // chooser-data.ts's matching fix for how the row renders once "chooser" is
  // reached (visible, but with Resume unavailable).
  //
  // Card cbe60db5 follow-up (2026-08-17): terminal-session-chooser.tsx now
  // additionally hides no-folder rows from its human-visible Recent list
  // (via chooser-data.ts's `visibleRecentRows` — a display-only filter, see
  // its doc comment). This function is intentionally untouched by that
  // change — it never imports `visibleRecentRows` or `ChooserSections`, only
  // raw registry rows — so this test doubles as the regression guard that
  // the 9fb9fced fix above still holds: a no-folder-only recent set must
  // still route to "chooser", never silently fall through to
  // "empty-launch" and mint a brand-new session.
  it("chooser (not empty-launch) when the only ended row has no recorded folder", () => {
    const rows = [row({ sid: "ended-1", status: "ended", cwd: null, endedAt: new Date(NOW - 60_000).toISOString() })];
    expect(decideEntryBehaviour(rows, [], NOW)).toEqual({ kind: "chooser" });
  });

  it("empty-launch when a null-cwd ended row is past the 48h window (the 48h rule itself is untouched by the null-cwd fix)", () => {
    const rows = [
      row({
        sid: "ended-1",
        status: "ended",
        cwd: null,
        endedAt: new Date(NOW - LAUNCH_ASK_WINDOW_MS - 1000).toISOString(),
      }),
    ];
    expect(decideEntryBehaviour(rows, [], NOW)).toEqual({ kind: "empty-launch" });
  });

  it("empty-launch when the only ended row is past the 48h window", () => {
    const rows = [
      row({
        sid: "ended-1",
        status: "ended",
        cwd: "~/projects/a",
        endedAt: new Date(NOW - LAUNCH_ASK_WINDOW_MS - 1000).toISOString(),
      }),
    ];
    expect(decideEntryBehaviour(rows, [], NOW)).toEqual({ kind: "empty-launch" });
  });

  // Card 93f562ae: the list went from 48h to 14 days; opening a terminal must
  // not start asking about sessions it used to pass over.
  it("empty-launch when every ended session is 3 to 13 days old, although the list shows them", () => {
    const rows = [3, 7, 13].map((days) =>
      row({
        sid: `ended-${days}`,
        status: "ended",
        cwd: "~/projects/a",
        endedAt: new Date(NOW - days * 24 * 60 * 60_000).toISOString(),
      }),
    );
    expect(decideEntryBehaviour(rows, [], NOW)).toEqual({ kind: "empty-launch" });
    expect(hasSessionChoice(rows, new Set(), NOW)).toBe(false);
  });

  it("instant-continue when a fresh snapshot's sid is a live, owned row", () => {
    const rows = [row({ sid: "live-1", status: "active" })];
    const snapshotInfo = { sid: "live-1", savedAt: NOW - 5000 };
    expect(decideEntryBehaviour(rows, [snapshotInfo], NOW)).toEqual({ kind: "instant-continue", sids: ["live-1"] });
  });

  // Multi-terminal reload restore (Nick's field report 2026-08-22): a tab
  // holding several live sessions must get ALL of them back, not just the
  // last-attached one.
  it("instant-continue returns every fresh-snapshotted live sid, in attach order", () => {
    const rows = [row({ sid: "live-1" }), row({ sid: "live-2" }), row({ sid: "live-3" })];
    const infos = [
      { sid: "live-1", savedAt: NOW - 5000 },
      { sid: "live-2", savedAt: NOW - 10_000 },
      { sid: "live-3", savedAt: NOW - 3000 },
    ];
    expect(decideEntryBehaviour(rows, infos, NOW)).toEqual({
      kind: "instant-continue",
      sids: ["live-1", "live-2", "live-3"],
    });
  });

  it("instant-continue skips a stale or no-longer-live sid but still restores the rest", () => {
    const rows = [
      row({ sid: "live-1" }),
      row({ sid: "ended-1", status: "ended", endedAt: new Date(NOW - 60_000).toISOString() }),
      row({ sid: "live-2" }),
    ];
    const infos = [
      { sid: "live-1", savedAt: NOW - SNAPSHOT_FRESHNESS_MS - 1 }, // stale
      { sid: "ended-1", savedAt: NOW - 5000 }, // fresh but ended
      { sid: "live-2", savedAt: NOW - 5000 }, // restorable
    ];
    expect(decideEntryBehaviour(rows, infos, NOW)).toEqual({ kind: "instant-continue", sids: ["live-2"] });
  });

  it("falls back to chooser when the snapshot is stale, even if the row is live", () => {
    const rows = [row({ sid: "live-1", status: "active" })];
    const snapshotInfo = { sid: "live-1", savedAt: NOW - SNAPSHOT_FRESHNESS_MS - 1 };
    expect(decideEntryBehaviour(rows, [snapshotInfo], NOW)).toEqual({ kind: "chooser" });
  });

  it("falls back to chooser when the fresh snapshot's sid is not a live row (ended/foreign/gone)", () => {
    const rows = [row({ sid: "live-1", status: "active" })];
    const snapshotInfo = { sid: "some-other-sid", savedAt: NOW - 5000 };
    expect(decideEntryBehaviour(rows, [snapshotInfo], NOW)).toEqual({ kind: "chooser" });
  });

  it("falls back to chooser when the fresh snapshot's sid row exists but has since ended", () => {
    const rows = [row({ sid: "live-1", status: "ended", cwd: "~/projects/a", endedAt: new Date(NOW - 60_000).toISOString() })];
    const snapshotInfo = { sid: "live-1", savedAt: NOW - 5000 };
    expect(decideEntryBehaviour(rows, [snapshotInfo], NOW)).toEqual({ kind: "chooser" });
  });

  it("empty-launch when there is a snapshot but no rows at all", () => {
    const snapshotInfo = { sid: "live-1", savedAt: NOW - 5000 };
    expect(decideEntryBehaviour([], [snapshotInfo], NOW)).toEqual({ kind: "empty-launch" });
  });
});

describe("hasSessionChoice (card fb854f9e)", () => {
  const none = new Set<string>();
  const ended = (sid: string, agoMs: number) =>
    row({ sid, status: "ended", endedAt: new Date(NOW - agoMs).toISOString() });

  it("false for an empty list", () => {
    expect(hasSessionChoice([], none, NOW)).toBe(false);
  });
  it("false when the only active session is already open here", () => {
    expect(hasSessionChoice([row({ sid: "a" })], new Set(["a"]), NOW)).toBe(false);
  });
  it("true for an active session that is not open here", () => {
    expect(hasSessionChoice([row({ sid: "a" })], new Set(["b"]), NOW)).toBe(true);
  });
  it("true for a session that ended within 48h", () => {
    expect(hasSessionChoice([ended("e", 60_000)], none, NOW)).toBe(true);
  });
  it("false for a session that ended more than 48h ago", () => {
    expect(hasSessionChoice([ended("e", LAUNCH_ASK_WINDOW_MS + 1000)], none, NOW)).toBe(false);
  });
  it("true when an open-here session has recently ended (resumable)", () => {
    expect(hasSessionChoice([ended("a", 60_000)], new Set(["a"]), NOW)).toBe(true);
  });
});
