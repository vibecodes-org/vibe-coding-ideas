// Session entry chooser (card cbe60db5, Option A) — PURE derivation of the
// chooser's three sections from the registry's raw rows, so the component
// itself never has to reason about dedupe/48h/null-cwd rules.
//
// The registry list route (GET /api/terminal/session/list) returns every one
// of the caller's rows that's either still ACTIVE or ENDED within the last
// 48h (extended for this card — see that route's doc) — this module turns
// that flat list into "Running now · this board", "Running now · other
// boards", and "Recent · ended in the last 48h", applying the design's rules
// (docs/design-terminal-session-entry-options.html §3), AS SUPERSEDED for
// Recent by Nick's rework 8b instruction below:
//   - Recent = ended ≤48h ago, max 10. Dedupe is per-conversation, not
//     strictly per-folder any more — see the EVERY RESUMABLE CONVERSATION
//     section below.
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
// EVERY RESUMABLE CONVERSATION (rework 8b, card cbe60db5 — Nick, explicit,
// 2026-08-12: "is there any way we can show MORE than one resume session?"
// → "yes, make that change."). The design doc's original binding spec (§3)
// said Recent is "max 5, one per project folder" — that one-per-folder rule
// existed only because the legacy Resume path (`claude --continue`) could
// reopen nothing more specific than "the folder's most recent conversation";
// showing several rows for one folder would all have resumed the SAME
// conversation, which is why they were collapsed. Rework 5 gave rows their
// own exact `claudeSessionId` (a real, distinct conversation to resume) —
// once a row can point at ITS OWN conversation, collapsing it into another
// row of the same folder hides genuine history instead of avoiding a
// duplicate. Nick's instruction above supersedes the one-per-folder spec for
// those rows; see this module's row-selection rules just below.
//
// Selection rules, applied AFTER the existing 48h/machine filtering above
// (unchanged) and the existing newest-ended-first sort:
//   1. Every row that carries a `claudeSessionId` is kept, no matter how many
//      other rows share its `cwd` — each one resumes its own exact
//      conversation, so none of them is a duplicate of another.
//   2. Rows WITHOUT a `claudeSessionId` but WITH a recorded `cwd` still can't
//      be told apart from one another by Resume (it falls back to "most
//      recent in this folder", the pre-rework-5 behaviour) — so they keep the
//      old one-per-folder collapse, keeping only the newest such row per
//      `cwd` PER AGENT (a Claude row never swallows a Codex row, card 69f2535f).
//   3. A folder that already has an ID-bearing row shown ALSO gets its single
//      newest ID-less row (per agent) shown (not suppressed) — that ID-less row is a
//      distinct, older-era conversation pointer (from before the bridge
//      announced ids, or a bridge too old to ever announce one) that the
//      ID-bearing rows cannot stand in for. This is the simplest honest rule:
//      "one ID-less pointer per folder, plus every distinct ID we have."
//   4. A row with NEITHER a `claudeSessionId` NOR a recorded `cwd` (null-cwd
//      fix above) has no folder to collapse it against another row by — it
//      is never deduped away, only ever capped by RECENT_MAX like everything
//      else.
//   5. The combined result is capped at RECENT_MAX PER AGENT (raised 5 → 10 for this
//      rework — more rows are now legitimately distinct, so the old cap would
//      truncate real history), newest-ended first.

import type { LaunchAgent } from "./agent-launch";

export const RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;
export const RECENT_MAX = 10;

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
  recent: ChooserRecentRow[];
  /**
   * Board-affiliation split of `recent` (card TODO: "clearly separate this
   * board's sessions from other boards' sessions"), ADDITIVE ONLY —
   * `recent` above is untouched and stays the combined, capped list every
   * existing consumer (`findTaskSessionMatch`, `chooserHeaderCounts`,
   * terminal-dock.tsx's `?resume=` lookup) keeps reading directly. These two
   * are a partition of that SAME already-capped/deduped/windowed list by
   * `ideaId === currentIdeaId`, in the same newest-ended-first order —
   * nothing about the 48h window, RECENT_MAX, dedupe or machine filtering
   * changes; this is purely a display split applied on top of the finished
   * `recent` array. See `partitionRecentByBoard` below.
   */
  recentHere: ChooserRecentRow[];
  /** The other half of `recentHere`'s split — see that field's doc. */
  recentElsewhere: ChooserRecentRow[];
}

/**
 * Pure partition of an already-finished `recent` list (post 48h-window,
 * post-cap, post-dedupe — see `ChooserSections.recentHere`'s doc) into
 * this-board vs. other-boards, preserving the incoming order (newest-ended
 * first). Exported standalone so it's independently testable against the
 * both-empty / one-empty / mixed / already-capped cases without re-deriving
 * a full registry-row fixture each time.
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

function withinRecentWindow(endedAt: string, nowMs: number): boolean {
  const t = Date.parse(endedAt);
  if (Number.isNaN(t)) return false;
  const age = nowMs - t;
  return age >= 0 && age <= RECENT_WINDOW_MS;
}

/**
 * Split the registry's raw rows into the chooser's three sections (design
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

  const recentCandidates = rows
    .filter((r): r is ChooserRegistryRow & { endedAt: string } => {
      if (r.status !== "ended") return false;
      if (r.claudeSessionId && liveConversationIds.has(r.claudeSessionId)) return false;
      // Null-cwd fix (bug 9fb9fced): no cwd check here any more — a row with
      // no recorded folder still belongs in Recent, just without Resume. See
      // this module's header comment.
      if (!r.endedAt) return false;
      if (!withinRecentWindow(r.endedAt, nowMs)) return false;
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

  // Rework 8b (see header comment): rows WITH a claudeSessionId are never
  // deduped against each other — each resumes its own exact conversation.
  // Rows WITHOUT one but WITH a recorded cwd still collapse to the single
  // newest per folder, since Resume can't tell them apart. A row with
  // NEITHER (null-cwd fix) has no folder to key a collapse on, so it's never
  // deduped away. `recentCandidates` is already sorted newest-ended-first, so
  // "first row seen per folder" is "newest per folder" for the id-less
  // collapse.
  // Keyed per agent (card 69f2535f): Codex never reports a conversation id, so
  // a cwd-only key let a newer id-less Claude row swallow every Codex row.
  const seenIdlessCwd = new Set<string>();
  const selected: (ChooserRegistryRow & { endedAt: string })[] = [];
  for (const r of recentCandidates) {
    if (r.claudeSessionId) {
      selected.push(r);
      continue;
    }
    const cwd = r.cwd ? r.cwd.trim() : null;
    if (!cwd) {
      selected.push(r); // no folder to dedupe against — always kept
      continue;
    }
    const idlessKey = `${rowAgent(r.agent)}\u0000${cwd}`;
    if (seenIdlessCwd.has(idlessKey)) continue; // one id-less row per project folder per agent
    seenIdlessCwd.add(idlessKey);
    selected.push(r);
  }

  // RECENT_MAX applies per agent (newest-ended first, order unchanged) so a
  // burst of one agent's sessions cannot push the other's out of the list.
  const keptPerAgent = new Map<LaunchAgent, number>();
  const capped = selected.filter((r) => {
    const a = rowAgent(r.agent);
    const n = keptPerAgent.get(a) ?? 0;
    if (n >= RECENT_MAX) return false;
    keptPerAgent.set(a, n + 1);
    return true;
  });

  const recent: ChooserRecentRow[] = capped.map((r) => ({
    sid: r.sid,
    ideaId: r.ideaId,
    ideaTitle: r.ideaTitle,
    taskId: r.taskId,
    taskTitle: r.taskTitle,
    cwd: r.cwd && r.cwd.trim() ? r.cwd.trim() : null, // blank/whitespace-only normalizes to null, same as the dedupe loop above
    machineLabel: r.machineLabel,
    claudeSessionId: r.claudeSessionId,
    createdAt: r.createdAt,
    endedAt: r.endedAt,
    displayName: r.displayName,
    autoName: r.autoName,
    agent: r.agent,
  }));

  const { recentHere, recentElsewhere } = partitionRecentByBoard(recent, currentIdeaId);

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
 * header bar. `recent` reports the FILTERED count (via `visibleRecentRows`,
 * same as terminal-session-chooser.tsx's own list/header), not
 * `sections.recent.length` — a no-folder row isn't worth counting in a pill
 * any more than it's worth a row in the list underneath it.
 */
export function chooserHeaderCounts(sections: ChooserSections): {
  here: number;
  elsewhere: number;
  recent: number;
} {
  return {
    here: sections.liveHere.length,
    elsewhere: sections.liveElsewhere.length,
    recent: visibleRecentRows(sections.recent).length,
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
 * UNLESS this EXACT task already has a live-or-recent (≤48h) session, in
 * which case a small task-scoped choice (reconnect/resume vs. start fresh)
 * replaces the full cross-board chooser. This is the single predicate that
 * decision keys on — it never looks at any OTHER task or board, unlike
 * `entryDecision`'s global "is there anything worth choosing between at
 * all" question that still governs board-level (no-taskId) launches.
 *
 * Priority mirrors `findLiveSessionForTask`: a live row here beats a live
 * row elsewhere beats a recent (ended, ≤48h) row — the most actionable
 * match for THIS task wins.
 */
export type TaskSessionMatch =
  | { kind: "live-here" | "live-elsewhere"; row: ChooserLiveRow }
  | { kind: "recent"; row: ChooserRecentRow };

export function findTaskSessionMatch(
  sections: ChooserSections,
  taskId: string | null | undefined,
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
  const recent = sections.recent.find((r) => r.taskId === taskId && r.cwd !== null);
  if (recent) return { kind: "recent", row: recent };
  return null;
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
