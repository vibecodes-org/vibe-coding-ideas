// Session entry chooser (card cbe60db5, Option A) — PURE derivation of the
// chooser's three sections from the registry's raw rows, so the component
// itself never has to reason about dedupe/window/null-cwd rules.
//
// The registry list route (GET /api/terminal/session/list) returns every one
// of the caller's rows that's either still ACTIVE or ENDED within the last
// 14 days (RECENT_WINDOW_MS — see that route's doc) — this module turns that
// flat list into "Running now" and "Recent", each split into this board and
// other boards, applying the design's rules
// (docs/design-terminal-session-entry-options.html §3), AS SUPERSEDED for
// Recent by the SELECTION RULES below:
//   - Recent = ended in the last 14 days, one row per conversation, max 10 per
//     board and agent.
//   - Live sessions split by whether they belong to the board currently open
//     (`currentIdeaId`) or another one.
//
// NULL-CWD ROWS (bug 9fb9fced, 2026-08-17 — SUPERSEDES the old F4 rule below):
// `cwd` is only recorded once the client's post-connect PATCH lands, which
// never fires at all when the launch had no known project path to begin
// with. F4 used to hide those rows from Recent COMPLETELY, not just their
// Resume button — so a session that force-closed before its cwd ever landed
// vanished from history outright, and a refresh landing in that gap read as
// "nothing to reconnect to" and silently launched a brand-new session (see
// entry-decision.ts's matching fix). A null-cwd row is now KEPT in
// `ChooserSections.recent` at THIS (data) layer — it still has a sid, an
// ended time, and often a machine label, and `entry-decision.ts` /
// `findTaskSessionMatch` below both need to see it to route correctly.
// `ChooserRecentRow.cwd` is `string | null` accordingly.
//
// DISPLAY-ONLY FILTERING, card cbe60db5 follow-up (2026-08-17 — Nick's field
// report: "Can't resume — no folder recorded" rows are dead entries with
// nothing to click and shouldn't be in the human-visible list at all): the
// general session chooser (terminal-session-chooser.tsx) now drops null-cwd
// rows from what it actually renders, via `visibleRecentRows` below — but
// that filter is applied AT THE COMPONENT, never here. This module's
// `recent` output is intentionally still the full, unfiltered set described
// in the paragraph above; see `visibleRecentRows`'s own doc comment for why.
//
// MACHINE IDENTITY (Nick's sign-off change 2 — "hide conversations that
// aren't on the machine that you're running vibecodes on"): Recent rows also
// get filtered against `storedMachineLabels` (this browser's own recorded set
// of every hostname it has ever been paired with — see machine-identity.ts).
// A row is hidden ONLY when we know at least one machine name for this
// browser AND the row HAS a machine label AND that label matches NONE of
// them — a row with no recorded machine label stays visible (honest
// omission, not assumed foreign), and when this browser has never recorded
// any identity at all, nothing is filtered (same honest-omission spirit as
// the null-cwd fix above: never a silently empty section over data we simply
// don't have an opinion on yet).
//
// Widened from a single stored label to a SET (2026-09, card 094927ee):
// Nick's one Mac reports two different `os.hostname()` values depending on
// network (`Nicks-MBP.home.local` vs `Nicks-MacBook-Pro.local` — genuinely
// different short names, not just a domain suffix, so normalising case/domain
// doesn't help). A single "latest name" got overwritten on every network
// switch and wiped the OTHER name's sessions out of Recent. localStorage is
// per-browser-install and never synced across physical machines, so "every
// name this browser has seen" is exactly "every name this one Mac has
// reported" — matching against the whole set preserves the original intent
// (hide a genuinely different Mac this browser has never connected from)
// while no longer punishing one Mac for having more than one network name.
// "Running now" sections are NEVER filtered by machine — a live session is
// unambiguously reachable regardless of which machine it's on. (By agent they
// follow the picker at display time only, card ff010f12: filterRowsByAgent.)
//
// SELECTION RULES for Recent, applied AFTER the window/machine/live filtering
// above and the newest-ended-first sort. History: the design allowed 5 rows,
// one per folder; rework 8b (2026-08-12) gave every row with a conversation id
// its own place and raised the cap to 10. Both counted across ALL boards, and a
// resumed conversation (a new registry row with the SAME conversation id) took
// a place each time, so a busy board pushed a quiet one's sessions out of its
// own list (card 93f562ae, 2026-12-29; Nick's three decisions are rules 1 and 4
// and the 14-day window):
//   1. ONE ROW PER CONVERSATION. Rows sharing a `claudeSessionId` all resume
//      the same thing, so only the newest-ended one is kept. A conversation
//      belongs to the program that first ran it (`conversationOwners`): a row
//      for the same id under another program is a failed attempt to open it
//      there, so it is never listed and never stands in for the real one. If the
//      newest has no recorded folder, the newest one that has is kept instead:
//      a folderless row is never displayed (`visibleRecentRows`), so keeping it
//      would hide the whole conversation. A kept row with no task or no name of
//      its own takes it from an older session of that conversation on the SAME
//      board, because resuming from the list does not always carry the task on
//      and both the label and `findTaskSessionMatch` need it.
//   2. Rows WITHOUT a `claudeSessionId` but WITH a recorded `cwd` can't be told
//      apart by Resume (it falls back to "most recent in this folder"), so only
//      the newest is kept per board, agent and folder. It is shown as well as
//      the folder's ID-bearing rows: it points at an older conversation they
//      can't stand in for.
//   3. A row with NEITHER an id NOR a folder has nothing to collapse on: never
//      deduped, only capped.
//   4. RECENT_MAX places PER BOARD AND AGENT, newest-ended first. Folderless
//      rows are counted apart, so a row nobody can see never uses up a place.
//   5. "Other boards" shows at most RECENT_MAX per agent IN TOTAL (what it
//      always showed): 10 for every board would bury the sessions people come
//      for. Every board's own list still has all its places.

import type { LaunchAgent } from "./agent-launch";

/** How long a finished session stays LISTED (and resumable from the list). */
export const RECENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** `RECENT_WINDOW_MS` in the words the section headings use. */
export const RECENT_WINDOW_LABEL = "14 days";
/** Places per board and agent (and per agent across the whole "other boards" section). */
export const RECENT_MAX = 10;
/**
 * How recently a session must have finished for a LAUNCH to stop and offer it
 * (entry-decision.ts and `findTaskSessionMatch`). Deliberately shorter than
 * `RECENT_WINDOW_MS`: listing older sessions must not make opening a terminal
 * or launching a card ask a question more often than it did (card 93f562ae).
 */
export const LAUNCH_ASK_WINDOW_MS = 48 * 60 * 60 * 1000;

/** True when `endedAt` is a real time no later than now and at most `windowMs` ago. */
export function endedWithin(endedAt: string | null, windowMs: number, nowMs: number): boolean {
  if (!endedAt) return false;
  const age = nowMs - Date.parse(endedAt); // NaN for a bad date: both comparisons are false
  return age >= 0 && age <= windowMs;
}

/** "Existing rows with no recorded agent read as Claude Code" (design §4c/FR-5) — the one place every row-agent reader should call through. */
export function rowAgent(agent: LaunchAgent | undefined): LaunchAgent {
  return (agent === "codex" || agent === "antigravity" ? agent : "claude");
}

/** One row as the (extended) list route returns it — active or recently-ended. */
export interface ChooserRegistryRow {
  sid: string;
  ideaId: string;
  ideaTitle: string | null;
  taskId: string | null;
  taskTitle: string | null;
  machineLabel: string | null;
  cwd: string | null;
  /**
   * Exact-conversation Resume (rework 5, card cbe60db5): the id of the claude
   * conversation this session's bridge spawned/resumed, once announced —
   * null before the bridge attaches, or forever for a bridge too old to
   * announce one. Only meaningful on an ENDED row (a live row is reconnected
   * to, never "resumed" — see `findLiveSessionForTask`/the live sections).
   */
  claudeSessionId: string | null;
  createdAt: string;
  status: "active" | "ended";
  endedAt: string | null;
  /** The user's own name for this session (card 3bf262ac) — highest-precedence input to `resolveSessionName`/`deriveTabLabel`. */
  displayName: string | null;
  /** The name the session gave itself (card e90cd22f). Optional so fixtures that predate it keep compiling. */
  autoName?: string | null;
  /**
   * Codex support (docs/codex-terminal-requirements.md FR-5, implementation
   * slice 2) — which agent this session ran (terminal_sessions.agent).
   * Design §4c: every row names its agent, "Claude Code" or "Codex".
   * Optional (rather than defaulted at this layer) so existing fixtures/
   * callers that predate this field keep compiling; every real reader
   * treats a missing value as "claude" (see `rowAgent` below) — the same
   * "existing rows with no recorded agent read as Claude Code" rule the
   * design calls for (migration 00170's NOT NULL DEFAULT 'claude' means a
   * real API response always sets this in practice).
   */
  agent?: LaunchAgent;
}

export interface ChooserLiveRow {
  sid: string;
  ideaId: string;
  ideaTitle: string | null;
  taskId: string | null;
  taskTitle: string | null;
  machineLabel: string | null;
  cwd: string | null;
  createdAt: string;
  /** Design badge: this row is the sid this browser TAB last attached, even past the instant-continue freshness window. */
  wasOpenInThisTab: boolean;
  /** The user's own name for this session (card 3bf262ac). */
  displayName: string | null;
  /** The name the session gave itself (card e90cd22f). */
  autoName?: string | null;
  /** See ChooserRegistryRow's doc — carried through unchanged. */
  agent?: LaunchAgent;
}

export interface ChooserRecentRow {
  sid: string;
  ideaId: string;
  ideaTitle: string | null;
  taskId: string | null;
  taskTitle: string | null;
  /** Null when the folder was never recorded (null-cwd fix above) — the row still appears, but the chooser UI must not offer Resume for it. */
  cwd: string | null;
  machineLabel: string | null;
  /** Exact-conversation Resume (rework 5) — see ChooserRegistryRow's doc. Null → the chooser falls back to the legacy `--continue` resume. */
  claudeSessionId: string | null;
  /** When it started: what an unnamed session is called by. */
  createdAt: string;
  endedAt: string;
  /** The user's own name for this session (card 3bf262ac) — renaming an ended row is exactly where Nick needs this most (the Recent/resume list). */
  displayName: string | null;
  /** The name the session gave itself (card e90cd22f). */
  autoName?: string | null;
  /** See ChooserRegistryRow's doc — carried through unchanged; Resume never shows the picker, it fires with the ROW's own agent (design §5). */
  agent?: LaunchAgent;
}

export interface ChooserSections {
  liveHere: ChooserLiveRow[];
  liveElsewhere: ChooserLiveRow[];
  /**
   * Every kept row of every board, newest-ended first. What `?resume=` and
   * task matching read: it still holds the other boards' rows that
   * `recentElsewhere` leaves out.
   */
  recent: ChooserRecentRow[];
  /** `recent`'s rows for the board that is open: up to RECENT_MAX per agent. */
  recentHere: ChooserRecentRow[];
  /** `recent`'s newest RECENT_MAX rows per agent from all other boards together (selection rule 5). */
  recentElsewhere: ChooserRecentRow[];
}

/**
 * Pure partition of a `recent` list into this board vs. other boards,
 * preserving the incoming order (newest-ended first).
 */
export function partitionRecentByBoard(
  recent: ChooserRecentRow[],
  currentIdeaId: string,
): { recentHere: ChooserRecentRow[]; recentElsewhere: ChooserRecentRow[] } {
  const recentHere: ChooserRecentRow[] = [];
  const recentElsewhere: ChooserRecentRow[] = [];
  for (const r of recent) {
    (r.ideaId === currentIdeaId ? recentHere : recentElsewhere).push(r);
  }
  return { recentHere, recentElsewhere };
}

type EndedRegistryRow = ChooserRegistryRow & { endedAt: string };

/** Keeps the first `max` rows of each `keyOf` group, order unchanged. */
function capPerKey<T>(rows: T[], keyOf: (row: T) => string, max: number): T[] {
  const kept = new Map<string, number>();
  return rows.filter((r) => {
    const key = keyOf(r);
    const n = kept.get(key) ?? 0;
    if (n >= max) return false;
    kept.set(key, n + 1);
    return true;
  });
}

/** Selection rule 1: the one row to list for a conversation, from its finished sessions newest-ended first. */
function conversationRow(sessions: EndedRegistryRow[]): EndedRegistryRow {
  const kept = sessions.find((r) => r.cwd?.trim()) ?? sessions[0];
  // Same board only: a task id must never travel to another board's row.
  const sameBoard = sessions.filter((r) => r.ideaId === kept.ideaId);
  const withTask = kept.taskId ? kept : sameBoard.find((r) => r.taskId);
  return {
    ...kept,
    taskId: withTask?.taskId ?? null,
    taskTitle: withTask?.taskTitle ?? kept.taskTitle,
    displayName: kept.displayName ?? sameBoard.find((r) => r.displayName)?.displayName ?? null,
  };
}

/**
 * Which program each conversation belongs to: the one that ran it first.
 * Programs can't open each other's conversations, so a later session recorded
 * under a different program only failed to (1 Jan 2027: Resume on an ended
 * Antigravity tab opened Claude Code with the Antigravity conversation's id).
 */
function conversationOwners(rows: readonly ChooserRegistryRow[]): Map<string, LaunchAgent> {
  const first = new Map<string, ChooserRegistryRow>();
  for (const r of rows) {
    if (!r.claudeSessionId) continue;
    const seen = first.get(r.claudeSessionId);
    if (!seen || Date.parse(r.createdAt) < Date.parse(seen.createdAt)) first.set(r.claudeSessionId, r);
  }
  return new Map([...first].map(([id, r]) => [id, rowAgent(r.agent)]));
}

/**
 * Split the registry's raw rows into the chooser's sections (design
 * §3). `tabSids` (optional — this tab's own remembered sid(s), see
 * session-snapshot.ts's `readTabSids`/`readLastTabSid`; a single string is
 * accepted for the legacy one-sid callers) badges each matching LIVE row
 * `wasOpenInThisTab`, independent of snapshot freshness — a stale snapshot
 * still deserves the "was open in this tab" hint even once instant-continue
 * itself no longer applies. Multi-terminal reload restore (Nick's field
 * report 2026-08-22): this used to be the single last-attached sid, which
 * left every OTHER session this same tab held reading as "open in another
 * tab". `storedMachineLabels` (this browser's own recorded SET of every
 * machine hostname it has ever been paired with, see machine-identity.ts's
 * `getMachineIdentities`) filters the Recent section per this module's
 * MACHINE IDENTITY header comment — omit/pass null (or an empty array) to
 * show every recent row unfiltered (the pre-this-card behaviour). A bare
 * string is also accepted, for callers that only ever have a single known
 * label.
 */
export function deriveChooserSections(
  rows: ChooserRegistryRow[],
  currentIdeaId: string,
  nowMs: number = Date.now(),
  tabSids: readonly string[] | string | null = null,
  storedMachineLabels: readonly string[] | string | null = null,
): ChooserSections {
  const knownMachineLabels = new Set(
    typeof storedMachineLabels === "string" ? [storedMachineLabels] : (storedMachineLabels ?? []),
  );
  const tabSidSet = new Set(typeof tabSids === "string" ? [tabSids] : (tabSids ?? []));
  const toLiveRow = (r: ChooserRegistryRow): ChooserLiveRow => ({
    sid: r.sid,
    ideaId: r.ideaId,
    ideaTitle: r.ideaTitle,
    taskId: r.taskId,
    taskTitle: r.taskTitle,
    machineLabel: r.machineLabel,
    cwd: r.cwd,
    createdAt: r.createdAt,
    wasOpenInThisTab: tabSidSet.has(r.sid),
    displayName: r.displayName,
    autoName: r.autoName,
    agent: r.agent,
  });

  const live = rows.filter((r) => r.status === "active");
  const liveHere = live.filter((r) => r.ideaId === currentIdeaId).map(toLiveRow);
  const liveElsewhere = live.filter((r) => r.ideaId !== currentIdeaId).map(toLiveRow);
  // Card 0301fe8e (Nick, 2026-08-25 — the SAME conversation resumed twice at
  // once, two `claude --resume <id>` processes fighting over one transcript):
  // once a Resume has spawned a live session on a conversation, that
  // conversation is reachable ONLY via the live row's Reconnect. The ended
  // row that described it must drop out of Recent, or a second click (or a
  // second tab) resumes it again. Keyed on `claudeSessionId` across EVERY
  // board — a live session is unambiguously reachable regardless of where
  // it was started (same reasoning as the never-filtered "Running now"
  // sections above).
  const liveConversationIds = new Set(
    live.map((r) => r.claudeSessionId).filter((id): id is string => !!id),
  );

  const owners = conversationOwners(rows);

  const recentCandidates = rows
    .filter((r): r is EndedRegistryRow => {
      if (r.status !== "ended") return false;
      if (r.claudeSessionId && liveConversationIds.has(r.claudeSessionId)) return false;
      if (r.claudeSessionId && owners.get(r.claudeSessionId) !== rowAgent(r.agent)) return false;
      // Null-cwd fix (bug 9fb9fced): no cwd check here any more — a row with
      // no recorded folder still belongs in Recent, just without Resume. See
      // this module's header comment.
      if (!endedWithin(r.endedAt, RECENT_WINDOW_MS, nowMs)) return false;
      // Machine identity: hide only when we know at least one machine name
      // for this browser AND the row has a label that matches NONE of them —
      // see this module's header comment (widened from single-label equality
      // to set membership for the two-hostnames-one-Mac fix).
      if (knownMachineLabels.size > 0 && r.machineLabel && !knownMachineLabels.has(r.machineLabel)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt)); // newest-ended first

  // Selection rules 1 to 3 (header comment). Rows arrive newest-ended first, so
  // a Map keyed on what Resume would reopen collects each group newest first.
  // Keyed per agent (card 69f2535f): a folder-only key let a newer id-less
  // Claude row swallow every Codex row. Codex sessions now report a conversation
  // id (card ea6519ad), but older rows and sessions that never had a turn don't.
  const groups = new Map<string, EndedRegistryRow[]>();
  for (const r of recentCandidates) {
    const agent = rowAgent(r.agent);
    const cwd = r.cwd?.trim();
    const key = r.claudeSessionId
      ? `id\0${agent}\0${r.claudeSessionId}`
      : cwd
        ? `folder\0${r.ideaId}\0${agent}\0${cwd}`
        : `sid\0${r.sid}`;
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  const selected = [...groups.values()]
    .map((group) => (group[0].claudeSessionId ? conversationRow(group) : group[0]))
    .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt)); // rule 1 may have kept an older row

  // Rule 4: places are per board and agent, so no other board can use them up.
  const capped = capPerKey(
    selected,
    (r) => `${r.ideaId}\0${rowAgent(r.agent)}\0${r.cwd?.trim() ? "folder" : "none"}`,
    RECENT_MAX,
  );

  const recent: ChooserRecentRow[] = capped.map((r) => ({
    sid: r.sid,
    ideaId: r.ideaId,
    ideaTitle: r.ideaTitle,
    taskId: r.taskId,
    taskTitle: r.taskTitle,
    cwd: r.cwd && r.cwd.trim() ? r.cwd.trim() : null, // blank/whitespace-only normalizes to null, same as the grouping above
    machineLabel: r.machineLabel,
    claudeSessionId: r.claudeSessionId,
    createdAt: r.createdAt,
    endedAt: r.endedAt,
    displayName: r.displayName,
    autoName: r.autoName,
    agent: r.agent,
  }));

  const { recentHere, recentElsewhere: allElsewhere } = partitionRecentByBoard(recent, currentIdeaId);
  // Rule 5: the other boards share one set of places per agent.
  const recentElsewhere = capPerKey(
    allElsewhere,
    (r) => `${rowAgent(r.agent)}\0${r.cwd ? "folder" : "none"}`,
    RECENT_MAX,
  );

  return { liveHere, liveElsewhere, recent, recentHere, recentElsewhere };
}

/**
 * Display-only filter for the session chooser's Recent list (Nick, field
 * report 2026-08-17: "Can't resume — no folder recorded" rows have nothing a
 * human can click and shouldn't be in the list at all).
 *
 * IMPORTANT — this must NEVER be applied to `ChooserSections.recent` itself,
 * only to what a display consumer maps over (or counts). `sections.recent`
 * stays exactly as `deriveChooserSections` produces it (including null-cwd
 * rows, per the NULL-CWD ROWS fix above) because two other things read it
 * directly and must keep seeing the full set:
 *   - `entry-decision.ts`'s `decideEntryBehaviour` — takes raw registry rows,
 *     not `ChooserSections`, so it's untouched by this helper either way, but
 *     the underlying data it depends on (a null-cwd row counting as "recent")
 *     is the same invariant this filter must not undermine at the source.
 *   - `findTaskSessionMatch` below — it reads `sections.recent` directly and
 *     applies its own equivalent no-folder skip inline (see the comment on
 *     that function), which must stay a decision made THERE, on the full set,
 *     rather than something it inherits from a display filter.
 *
 * Two callers apply this: `terminal-session-chooser.tsx` for its row list AND
 * its section show/hide check, and `chooserHeaderCounts` below for the header
 * pill's "N recent" count — so none of those three can drift out of sync.
 */
export function visibleRecentRows(recent: ChooserRecentRow[]): ChooserRecentRow[] {
  return recent.filter((r) => r.cwd !== null);
}

/**
 * Display-only filter for the chooser's Recent lists: keeps the rows of the
 * agent picked in the "Run it with" picker (a row with no recorded agent
 * counts as Claude Code). `agent` undefined returns the rows unchanged, which
 * is what a chooser without a picker shows. Like `visibleRecentRows`, never
 * apply this to `ChooserSections.recent`/`recentHere`/`recentElsewhere`
 * themselves: task matching, the ?resume= lookup and the header counts read
 * the full set.
 */
export function filterRowsByAgent<T extends { agent?: LaunchAgent }>(
  rows: T[],
  agent?: LaunchAgent,
): T[] {
  if (!agent) return rows;
  return rows.filter((r) => rowAgent(r.agent) === agent);
}

export function filterRecentByAgent(
  rows: ChooserRecentRow[],
  agent?: LaunchAgent,
): ChooserRecentRow[] {
  return filterRowsByAgent(rows, agent);
}

/** The picker's order; the picker imports this so the two can't drift. */
export const LAUNCH_AGENT_ORDER: LaunchAgent[] = ["claude", "codex", "antigravity"];

/**
 * Running sessions hidden by the picked agent, counted per other agent (here +
 * elsewhere together) in picker order. Empty when no agent is given or nothing
 * is hidden. Card ff010f12.
 */
export function hiddenLiveCountsByAgent(
  sections: Pick<ChooserSections, "liveHere" | "liveElsewhere">,
  agent?: LaunchAgent,
): Array<{ agent: LaunchAgent; count: number }> {
  if (!agent) return [];
  const counts = new Map<LaunchAgent, number>();
  for (const r of [...sections.liveHere, ...sections.liveElsewhere]) {
    const a = rowAgent(r.agent);
    if (a !== agent) counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  return LAUNCH_AGENT_ORDER.filter((a) => counts.has(a)).map((a) => ({ agent: a, count: counts.get(a)! }));
}

/**
 * Header pill counts ("2 running here · 1 on another board · 2 recent") — a
 * thin, testable view over the sections, consumed by terminal-dock.tsx's
 * header bar. `recent` counts what the two Recent sections can show (via
 * `visibleRecentRows`, same as terminal-session-chooser.tsx's own list), not
 * `sections.recent.length`: a no-folder row, or an other-board row past that
 * section's limit, isn't in the list underneath the pill.
 */
export function chooserHeaderCounts(sections: ChooserSections): {
  here: number;
  elsewhere: number;
  recent: number;
} {
  return {
    here: sections.liveHere.length,
    elsewhere: sections.liveElsewhere.length,
    recent: visibleRecentRows(sections.recentHere).length + visibleRecentRows(sections.recentElsewhere).length,
  };
}

/**
 * A task-scoped launch (task menu / task card) that already has a LIVE
 * session anywhere gets that row surfaced first with the "already running
 * for this task" dedupe badge (design: "made visible instead of automatic").
 * `here` rows take priority over `elsewhere` — reconnecting on THIS board is
 * the more direct action when both somehow exist.
 */
export function findLiveSessionForTask(
  sections: ChooserSections,
  taskId: string | null | undefined,
): ChooserLiveRow | null {
  if (!taskId) return null;
  return (
    sections.liveHere.find((r) => r.taskId === taskId) ??
    sections.liveElsewhere.find((r) => r.taskId === taskId) ??
    null
  );
}

/**
 * Card 0301fe8e — the live session (on ANY board) currently running the given
 * claude conversation, or null. Every Resume entry point in terminal-dock.tsx
 * asks this before minting: a hit means "reconnect to that session" (here, or
 * via `?reconnect=<sid>` on its own board), never a second `claude --resume`.
 * Takes the RAW registry rows rather than `ChooserSections` because only that
 * layer carries a live row's `claudeSessionId` (the chooser's live rows don't
 * need it for display). Ended rows never match — an ended session isn't
 * running anything — and a null/undefined id never matches anything.
 *
 * `excludeSid` (staleness fix, in-app terminal): `registryRows` is a snapshot
 * that only refreshes on mount / visibilitychange / online / failed reattach
 * / chooser fallback — a tab whose OWN session just ended can still see its
 * own sid in that snapshot with `status: "active"`, and without this
 * exclusion Resume would try to reattach a session to itself and get the
 * relay's "already ended" rejection instead of minting fresh. Callers pass
 * the tab's own last-known sid so a stale self-match is skipped in favor of
 * either a genuinely different live row or, failing that, a fresh mint.
 */
export function findLiveSessionForConversation(
  rows: readonly ChooserRegistryRow[],
  claudeSessionId: string | null | undefined,
  excludeSid?: string | null,
): ChooserRegistryRow | null {
  if (!claudeSessionId) return null;
  return (
    rows.find(
      (r) => r.status === "active" && r.claudeSessionId === claudeSessionId && r.sid !== excludeSid,
    ) ?? null
  );
}

/**
 * Task-launch-skip-chooser (Nick's explicit product decision, 2026-08-16):
 * clicking the per-task "Launch Claude Code" is unambiguous intent — it
 * should start a new session immediately, with NO chooser/interstitial,
 * UNLESS this EXACT task already has a live-or-recent (ended ≤48h ago) session, in
 * which case a small task-scoped choice (reconnect/resume vs. start fresh)
 * replaces the full cross-board chooser. This is the single predicate that
 * decision keys on — it never looks at any OTHER task or board, unlike
 * `entryDecision`'s global "is there anything worth choosing between at
 * all" question that still governs board-level (no-taskId) launches.
 *
 * Priority mirrors `findLiveSessionForTask`: a live row here beats a live
 * row elsewhere beats a recent (ended, ≤48h) row — the most actionable
 * match for THIS task wins. The 48h is `LAUNCH_ASK_WINDOW_MS`, not the 14 days
 * the list goes back: an older session of this task is listed, but doesn't
 * stop the launch.
 */
export type TaskSessionMatch =
  | { kind: "live-here" | "live-elsewhere"; row: ChooserLiveRow }
  | { kind: "recent"; row: ChooserRecentRow };

export function findTaskSessionMatch(
  sections: ChooserSections,
  taskId: string | null | undefined,
  nowMs: number = Date.now(),
): TaskSessionMatch | null {
  if (!taskId) return null;
  const here = sections.liveHere.find((r) => r.taskId === taskId);
  if (here) return { kind: "live-here", row: here };
  const elsewhere = sections.liveElsewhere.find((r) => r.taskId === taskId);
  if (elsewhere) return { kind: "live-elsewhere", row: elsewhere };
  // Card 79a0046c (Nick's field report, 2026-08-19): an ENDED session with no
  // recorded folder is not a match worth stopping for. Resume needs a folder
  // to reopen, so the dialog it would route to can only offer "start fresh
  // anyway" — a one-button interstitial in front of the exact thing that
  // happens without it. Card d6ebd6e8 kept these rows matchable to avoid
  // "silently minting a second session", but the matched session has already
  // ended: there is no parallel session to avoid, only a click to waste.
  // Live rows above are deliberately unaffected — reattaching to a running
  // session needs no folder, so those still route to the choice dialog.
  const recent = sections.recent.find(
    (r) => r.taskId === taskId && r.cwd !== null && endedWithin(r.endedAt, LAUNCH_ASK_WINDOW_MS, nowMs),
  );
  if (recent) return { kind: "recent", row: recent };
  return null;
}

/**
 * The Recent row a `?resume=<sid>` link means. The link can name an EARLIER
 * session of a conversation (an ended tab's own Resume button carries its own
 * sid), which rule 1 no longer lists; the row that stands for the same
 * conversation on the same board resumes exactly the same thing.
 */
export function findRecentRowToResume(
  sections: Pick<ChooserSections, "recent">,
  rows: readonly ChooserRegistryRow[],
  sid: string,
): ChooserRecentRow | null {
  const listed = sections.recent.find((r) => r.sid === sid);
  if (listed) return listed;
  const asked = rows.find((r) => r.sid === sid);
  if (!asked?.claudeSessionId) return null;
  return (
    sections.recent.find(
      (r) =>
        r.claudeSessionId === asked.claudeSessionId &&
        r.ideaId === asked.ideaId,
    ) ?? null
  );
}

/**
 * Card eaa55290 (Nick's field report, 2026-08-17 — two terminal tabs open on
 * the same board with no indication either existed): `liveHere` is every
 * ACTIVE session this user has on the CURRENT idea, which — because
 * `terminal_sessions` RLS is strictly owner-only (see the investigation step
 * on this card) — always means "this same person's tabs/windows", never a
 * collaborator. This is the "is another one of MY tabs already open here"
 * signal, i.e. `liveHere` minus whichever row(s) belong to the caller.
 *
 * A row counts as "ours" when either:
 *   - `wasOpenInThisTab` is set (this browser TAB's own `sessionStorage`-backed
 *     memory of EVERY session it has attached — see session-snapshot.ts's
 *     `readTabSids`, genuinely per-tab, unlike `localStorage`; before the
 *     multi-terminal reload-restore fix this was a single last-sid slot, so
 *     a 2nd own session read as "open in another tab" here), or
 *   - its `sid` is in `ownSessionIds` (the sessionIds this `TerminalDock`
 *     instance currently has mounted, via its own `summaries` state) — this
 *     second check covers the brief window right after a fresh mint,
 *     before that sessionStorage write has landed.
 *
 * Returns the remaining rows — an empty array means nothing to warn about
 * (0 or 1 live session here, and that one is ours).
 */
export function liveSessionsElsewhereOnThisBoard(
  sections: ChooserSections,
  ownSessionIds: ReadonlySet<string> = new Set(),
): ChooserLiveRow[] {
  return sections.liveHere.filter((r) => !r.wasOpenInThisTab && !ownSessionIds.has(r.sid));
}
