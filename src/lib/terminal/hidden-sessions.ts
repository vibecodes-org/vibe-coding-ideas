// Card 1142 — pure helpers behind the limit screen's session list and the
// board's "N more running here, not in this window" note. No React here.

import type { ChooserRegistryRow } from "./chooser-data";
import { resolveSessionName } from "./resolve-session-name";

export interface HiddenSessionRow extends ChooserRegistryRow {
  /** This session already has a tab in this browser window. */
  openHere: boolean;
}

export interface HiddenSessionGroup {
  ideaId: string;
  ideaTitle: string | null;
  isCurrent: boolean;
  rows: HiddenSessionRow[];
}

export interface GroupedActiveSessions {
  groups: HiddenSessionGroup[];
  /** Active sessions with no tab in this window. */
  notOpenHereCount: number;
  activeCount: number;
}

const ts = (iso: string): number => {
  const n = Date.parse(iso);
  return Number.isNaN(n) ? 0 : n;
};

/**
 * Groups the user's active sessions by board: the current board first, the
 * others by their newest session; rows newest first. Ended rows are ignored.
 */
export function groupActiveSessionsByBoard(
  rows: readonly ChooserRegistryRow[],
  opts: { currentIdeaId: string; openSids: ReadonlySet<string> },
): GroupedActiveSessions {
  const active = rows.filter((r) => r.status === "active");
  const byBoard = new Map<string, HiddenSessionGroup>();
  for (const r of [...active].sort((a, b) => ts(b.createdAt) - ts(a.createdAt))) {
    let group = byBoard.get(r.ideaId);
    if (!group) {
      group = { ideaId: r.ideaId, ideaTitle: r.ideaTitle, isCurrent: r.ideaId === opts.currentIdeaId, rows: [] };
      byBoard.set(r.ideaId, group);
    }
    if (!group.ideaTitle && r.ideaTitle) group.ideaTitle = r.ideaTitle;
    group.rows.push({ ...r, openHere: opts.openSids.has(r.sid) });
  }
  // Map keeps first-seen order and rows were visited newest first, so the
  // groups are already ordered by their newest session; only pull "this board" up.
  const groups = [...byBoard.values()].sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
  return {
    groups,
    notOpenHereCount: active.filter((r) => !opts.openSids.has(r.sid)).length,
    activeCount: active.length,
  };
}

/** What this session is called, by the same rule as its tab. */
export function hiddenSessionLabel(
  row: Pick<ChooserRegistryRow, "displayName" | "autoName" | "taskTitle" | "createdAt">,
): string {
  return resolveSessionName({
    displayName: row.displayName,
    autoName: row.autoName,
    taskTitle: row.taskTitle,
    startedAt: row.createdAt,
  });
}

// ── copy ────────────────────────────────────────────────────────────────────

export function capNotOpenHereLine(k: number): string {
  return k === 1 ? "1 of them isn't open in this window." : `${k} of them aren't open in this window.`;
}
export const CAP_ROOM_NOW_LINE = "There's room now. Press Try again to start your new terminal.";
export const SESSION_TAKEOVER_LINE =
  "Reconnecting takes over if a session is open in another window or browser — that view stops receiving output.";
export const HIDDEN_HERE_LIST_TITLE = "Running on this board, not in this window";
export function hiddenHereLong(n: number): string {
  return `${n} more running here, not in this window`;
}
export function hiddenHereShort(n: number): string {
  return `${n} more here`;
}
