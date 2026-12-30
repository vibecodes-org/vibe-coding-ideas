import { describe, it, expect } from "vitest";
import {
  tabStatusMeta,
  isLiveTabStatus,
  openTabsBySid,
  deriveTabLabel,
  syncEntriesFromRegistry,
  findPristineSlot,
  findReclaimableEndedSlot,
  findReclaimableEndedSlotByKey,
  decideTaskLaunch,
  summarizeSessionStatuses,
  shouldAnnounceAttention,
  formatAttentionAnnouncement,
  resolveTabBoardIdentity,
  initialSeen,
  parseStoredSeen,
  hasUnseenMessage,
  summaryUnchanged,
  tabWidthClass,
  formatMessageChip,
  freezeWhileArmed,
  formatMessageAnnouncement,
  type DedupeCandidate,
  type PristineCandidate,
  type ReclaimCandidate,
} from "./terminal-tabs";
import type { TerminalStatus } from "@/lib/terminal/connection";

describe("tabStatusMeta", () => {
  it("gives connected a quiet ok glyph with no attention flag", () => {
    const meta = tabStatusMeta("connected");
    expect(meta).toEqual({ glyph: "●", tone: "ok", ariaText: "connected", needsAttention: false });
  });

  it.each<[TerminalStatus, boolean]>([
    ["connecting", false],
    ["waiting-to-pair", false],
    ["connected", false],
    ["disconnected", true],
    ["session-ended", true],
    ["error", true],
  ])("needsAttention(%s) === %s", (status, expected) => {
    expect(tabStatusMeta(status).needsAttention).toBe(expected);
  });

  it("gives 'popped-out' its own violet glyph, tone, and aria text, distinct from every real status", () => {
    const popped = tabStatusMeta("popped-out");
    expect(popped).toEqual({ glyph: "⧉", tone: "popped", ariaText: "popped out", needsAttention: false });
    const realGlyphs = new Set(
      (["idle", "connecting", "waiting-to-pair", "connected", "disconnected", "session-ended", "error"] as const).map(
        (s) => tabStatusMeta(s).glyph,
      ),
    );
    expect(realGlyphs.has(popped.glyph)).toBe(false);
  });

  it("'popped-out' is never an attention state — it's a deliberate user choice, not a problem", () => {
    expect(tabStatusMeta("popped-out").needsAttention).toBe(false);
  });

  it("gives every status a distinct glyph shape (never colour alone)", () => {
    const statuses: TerminalStatus[] = [
      "idle",
      "connecting",
      "waiting-to-pair",
      "connected",
      "disconnected",
      "session-ended",
      "error",
    ];
    const glyphs = new Set(statuses.map((s) => tabStatusMeta(s).glyph));
    // connecting / waiting-to-pair intentionally share a glyph (both are
    // "still handshaking"); every other status gets its own shape.
    expect(glyphs.size).toBe(statuses.length - 1);
  });
});

describe("isLiveTabStatus", () => {
  it("treats session-ended and error as not-live", () => {
    expect(isLiveTabStatus("session-ended")).toBe(false);
    expect(isLiveTabStatus("error")).toBe(false);
  });

  it("treats every other status as live", () => {
    const live: TerminalStatus[] = ["idle", "connecting", "waiting-to-pair", "connected", "disconnected"];
    for (const s of live) expect(isLiveTabStatus(s)).toBe(true);
  });
});

describe("openTabsBySid (card 1184)", () => {
  const tab = (key: string, sessionId: string | null, status: TerminalStatus, poppedOut = false) => ({
    key,
    sessionId,
    status,
    poppedOut,
  });

  it("counts a tab that is attached or attaching", () => {
    for (const status of ["connecting", "waiting-to-pair", "connected"] as const) {
      expect(openTabsBySid([tab("t1", "sid-1", status)]).get("sid-1")).toBe("t1");
    }
  });

  it("does not count a tab that only still carries the id: dropped, taken over, ended or idle", () => {
    for (const status of ["disconnected", "error", "session-ended", "idle"] as const) {
      expect(openTabsBySid([tab("t1", "sid-1", status)]).size).toBe(0);
    }
  });

  it("counts a popped-out tab whatever status it reports", () => {
    expect(openTabsBySid([tab("t1", "sid-1", "error", true)]).get("sid-1")).toBe("t1");
  });

  it("ignores a tab with no session yet", () => {
    expect(openTabsBySid([tab("t1", null, "connecting")]).size).toBe(0);
  });

  it("picks the tab that holds the session over a leftover one, in either order", () => {
    const leftover = tab("old", "sid-1", "error");
    const holding = tab("new", "sid-1", "connected");
    expect(openTabsBySid([leftover, holding]).get("sid-1")).toBe("new");
    expect(openTabsBySid([holding, leftover]).get("sid-1")).toBe("new");
  });
});

describe("deriveTabLabel (B3)", () => {
  // The time as this machine writes it, so the test holds in any locale.
  const at = new Date();
  at.setHours(14, 32, 0, 0);
  const time = at.toLocaleTimeString(undefined, { timeStyle: "short" });
  const startedAt = at.getTime();

  it("uses the task title when the launch was task-scoped", () => {
    expect(deriveTabLabel({ taskTitle: "Add pagination to the recipe list", startedAt })).toBe(
      "Add pagination to the recipe list",
    );
  });

  it("trims a task title that has stray whitespace", () => {
    expect(deriveTabLabel({ taskTitle: "  Fix login  ", startedAt })).toBe("Fix login");
  });

  it("an unnamed tab reads as when it started, never a piece of its id (e90cd22f)", () => {
    for (const taskTitle of [undefined, null, "   "]) {
      expect(deriveTabLabel({ taskTitle, startedAt })).toBe(`Session · ${time}`);
    }
  });

  it("a tab that has not launched anything yet is just 'Session'", () => {
    expect(deriveTabLabel({})).toBe("Session");
  });

  it("the session's own name outranks its card title", () => {
    expect(deriveTabLabel({ autoName: "List sharing", taskTitle: "Fix login", startedAt })).toBe("List sharing");
  });

  // ── card 3bf262ac: the user's own name outranks everything ────────────────
  it("uses the user's own display name over everything else", () => {
    expect(
      deriveTabLabel({
        displayName: "Auth spike — keep alive",
        autoName: "List sharing",
        taskTitle: "Fix login redirect loop",
        startedAt,
      }),
    ).toBe("Auth spike — keep alive");
  });

  it("treats a whitespace-only display name as unset", () => {
    expect(deriveTabLabel({ displayName: "   ", taskTitle: "Fix login redirect loop", startedAt })).toBe(
      "Fix login redirect loop",
    );
  });

  // ── task b70bcbeb: board-switch UX fix ──────────────────────────────────
  it("says 'Board not recorded' when boardKnown is false", () => {
    expect(deriveTabLabel({ startedAt, boardKnown: false })).toBe(`Board not recorded · ${time}`);
  });

  it("any real name still outranks the boardKnown-false fallback", () => {
    expect(deriveTabLabel({ displayName: "Auth spike", boardKnown: false })).toBe("Auth spike");
    expect(deriveTabLabel({ autoName: "List sharing", boardKnown: false })).toBe("List sharing");
    expect(deriveTabLabel({ taskTitle: "Fix login", boardKnown: false })).toBe("Fix login");
  });
});

describe("syncEntriesFromRegistry (e90cd22f)", () => {
  type Entry = { key: string; sid: string | null; autoName?: string; startedAt?: number | string; displayName?: string };
  const entry = (key: string, sid: string | null, over: Partial<Entry> = {}): Entry => ({ key, sid, startedAt: "t0", ...over });
  const row = (sid: string, autoName: string | null = null, createdAt = "t0") => ({ sid, autoName, createdAt });
  const sidOf = (e: Entry) => e.sid;

  it("copies a new name onto the tab holding that session, and no other", () => {
    const entries = [entry("a", "s1"), entry("b", "s2")];
    const next = syncEntriesFromRegistry(entries, [row("s1"), row("s2", "List sharing")], sidOf);
    expect(next.map((e) => e.autoName)).toEqual([undefined, "List sharing"]);
    expect(next[0]).toBe(entries[0]);
  });

  it("never touches the typed name, so it keeps winning", () => {
    const [next] = syncEntriesFromRegistry([entry("a", "s1", { displayName: "Holiday menu" })], [row("s1", "List sharing")], sidOf);
    expect(next.displayName).toBe("Holiday menu");
    expect(deriveTabLabel(next)).toBe("Holiday menu");
  });

  it("takes the recorded start time, so the tab and the lists read the same", () => {
    const [next] = syncEntriesFromRegistry([entry("a", "s1", { startedAt: 5 })], [row("s1", null, "t1")], sidOf);
    expect(next.startedAt).toBe("t1");
  });

  it("gives back the same list when there is nothing to change (no needless redraw)", () => {
    const entries = [entry("a", "s1", { autoName: "List sharing" }), entry("b", null), entry("c", "gone", { autoName: "Kept" })];
    expect(syncEntriesFromRegistry(entries, [row("s1", " List sharing ")], sidOf)).toBe(entries);
  });
});

describe("resolveTabBoardIdentity (task b70bcbeb — board-switch UX fix)", () => {
  const CURRENT_IDEA_ID = "board-a";
  const CURRENT_IDEA_TITLE = "Board A";

  it("reads the entry's OWN board — not the currently-viewed board — for a launched, same-board entry", () => {
    const identity = resolveTabBoardIdentity(
      { ideaId: "board-a", ideaTitle: "Board A", launchSeq: 1 },
      CURRENT_IDEA_ID,
      CURRENT_IDEA_TITLE,
    );
    expect(identity).toEqual({ ideaTitle: "Board A", boardKnown: true, isOtherBoard: false });
  });

  it("flags isOtherBoard once a launched entry's own board differs from the one being viewed — even though the dock's own ideaTitle prop has since changed to 'Board B'", () => {
    const identity = resolveTabBoardIdentity(
      { ideaId: "board-a", ideaTitle: "Board A", launchSeq: 1 },
      "board-b",
      "Board B",
    );
    expect(identity).toEqual({ ideaTitle: "Board A", boardKnown: true, isOtherBoard: true });
  });

  it("flags isOtherBoard for a reconnect-origin entry (launchSeq 0, attach set) too", () => {
    const identity = resolveTabBoardIdentity(
      { ideaId: "board-a", ideaTitle: "Board A", launchSeq: 0, attach: { sessionId: "s1" } },
      "board-b",
      "Board B",
    );
    expect(identity.isOtherBoard).toBe(true);
  });

  it("never flags a legacy entry with no recorded ideaId — no false alarms (design item 5)", () => {
    const identity = resolveTabBoardIdentity({ launchSeq: 1 }, CURRENT_IDEA_ID, CURRENT_IDEA_TITLE);
    expect(identity).toEqual({ ideaTitle: null, boardKnown: false, isOtherBoard: false });
  });

  it("a genuinely pristine (never-launched) slot follows whichever board is currently being viewed — design item 6", () => {
    const identity = resolveTabBoardIdentity({ launchSeq: 0 }, CURRENT_IDEA_ID, CURRENT_IDEA_TITLE);
    expect(identity).toEqual({ ideaTitle: "Board A", boardKnown: true, isOtherBoard: false });
  });

  it("a pristine slot keeps following the view even if it happens to carry a stale ideaId (defensive — shouldn't normally happen)", () => {
    const identity = resolveTabBoardIdentity(
      { ideaId: "board-a", ideaTitle: "Board A", launchSeq: 0 },
      "board-b",
      "Board B",
    );
    expect(identity).toEqual({ ideaTitle: "Board B", boardKnown: true, isOtherBoard: false });
  });
});

describe("findPristineSlot (first-launch reuse)", () => {
  it("reuses the sole entry when it has never been launched", () => {
    const sessions: PristineCandidate[] = [{ key: "s1", launchSeq: 0 }];
    expect(findPristineSlot(sessions)).toBe("s1");
  });

  it("returns null once the sole entry has been launched at least once", () => {
    const sessions: PristineCandidate[] = [{ key: "s1", launchSeq: 1 }];
    expect(findPristineSlot(sessions)).toBeNull();
  });

  it("returns null with zero entries", () => {
    expect(findPristineSlot([])).toBeNull();
  });

  it("returns null once a second tab exists, even if one is still pristine", () => {
    const sessions: PristineCandidate[] = [
      { key: "s1", launchSeq: 0 },
      { key: "s2", launchSeq: 1 },
    ];
    expect(findPristineSlot(sessions)).toBeNull();
  });

  it("never reuses a chooser-attach entry, even at launchSeq 0 (card cbe60db5)", () => {
    const sessions: PristineCandidate[] = [{ key: "s1", launchSeq: 0, hasAttach: true }];
    expect(findPristineSlot(sessions)).toBeNull();
  });

  it("never reuses a sole entry that auto-connected without a launch bump (bug report 2026-08-24)", () => {
    // Paired auto-connect calls `connect()` directly, without ever bumping
    // `launchSeq` off 0 — so `launchSeq === 0` alone can't prove the slot is
    // free once the tab is actually live.
    const sessions: PristineCandidate[] = [{ key: "s1", launchSeq: 0, status: "connected" }];
    expect(findPristineSlot(sessions)).toBeNull();
  });

  it("still reuses the sole entry at launchSeq 0 while genuinely idle", () => {
    const sessions: PristineCandidate[] = [{ key: "s1", launchSeq: 0, status: "idle" }];
    expect(findPristineSlot(sessions)).toBe("s1");
  });

  it("treats a missing status as free, for callers that don't track it", () => {
    const sessions: PristineCandidate[] = [{ key: "s1", launchSeq: 0 }];
    expect(findPristineSlot(sessions)).toBe("s1");
  });
});

describe("findReclaimableEndedSlot (ended-tab reclaim, card df29b85e)", () => {
  it("reclaims the tab whose sessionId matches the resume target, when it's ended", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlot(candidates, "sid-1")).toBe("s1");
  });

  it("refuses a matching tab that's still live", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "connected", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlot(candidates, "sid-1")).toBeNull();
  });

  it("refuses a matching tab that's popped out, even though its last-known status reads session-ended", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: true },
    ];
    expect(findReclaimableEndedSlot(candidates, "sid-1")).toBeNull();
  });

  it("falls through to append when the target sid matches no local tab", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-2", poppedOut: false },
    ];
    expect(findReclaimableEndedSlot(candidates, "sid-1")).toBeNull();
  });

  it("never reclaims arbitrarily when no target sid is given — always append", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlot(candidates, undefined)).toBeNull();
    expect(findReclaimableEndedSlot(candidates, null)).toBeNull();
  });

  it("refuses a matching tab whose status is error, not session-ended (only a genuinely-ended tab is reclaimable)", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "error", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlot(candidates, "sid-1")).toBeNull();
  });

  it("picks the matching tab out of several others", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "connected", sessionId: "sid-other", poppedOut: false },
      { key: "s2", status: "session-ended", sessionId: "sid-1", poppedOut: false },
      { key: "s3", status: "session-ended", sessionId: "sid-3", poppedOut: false },
    ];
    expect(findReclaimableEndedSlot(candidates, "sid-1")).toBe("s2");
  });
});

describe("findReclaimableEndedSlotByKey (Start New Session from an ended tab's browse link)", () => {
  it("reclaims the ended tab matching the target key", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlotByKey(candidates, "s1")).toBe("s1");
  });

  it("refuses a matching key that's still live", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "connected", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlotByKey(candidates, "s1")).toBeNull();
  });

  it("refuses a matching key that's popped out", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: true },
    ];
    expect(findReclaimableEndedSlotByKey(candidates, "s1")).toBeNull();
  });

  it("falls through to append when the target key matches no local tab", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlotByKey(candidates, "s2")).toBeNull();
  });

  it("never reclaims arbitrarily when no target key is given — always append", () => {
    const candidates: ReclaimCandidate[] = [
      { key: "s1", status: "session-ended", sessionId: "sid-1", poppedOut: false },
    ];
    expect(findReclaimableEndedSlotByKey(candidates, undefined)).toBeNull();
    expect(findReclaimableEndedSlotByKey(candidates, null)).toBeNull();
  });
});

describe("decideTaskLaunch (B10)", () => {
  it("always opens a new tab for a board-level launch (no task identity)", () => {
    const sessions: DedupeCandidate[] = [{ key: "s1", taskId: "task-1", status: "connected" }];
    expect(decideTaskLaunch(sessions, undefined)).toEqual({ action: "open" });
  });

  it("focuses the existing tab when the same task already has a LIVE tab", () => {
    const sessions: DedupeCandidate[] = [
      { key: "s1", taskId: "task-1", status: "connected" },
      { key: "s2", taskId: "task-2", status: "connected" },
    ];
    expect(decideTaskLaunch(sessions, "task-1")).toEqual({ action: "focus", key: "s1" });
  });

  it("opens a new tab when no existing tab matches the task id", () => {
    const sessions: DedupeCandidate[] = [{ key: "s1", taskId: "task-2", status: "connected" }];
    expect(decideTaskLaunch(sessions, "task-1")).toEqual({ action: "open" });
  });

  it("does NOT dedupe against an ended or errored tab for the same task", () => {
    const sessions: DedupeCandidate[] = [
      { key: "s1", taskId: "task-1", status: "session-ended" },
      { key: "s2", taskId: "task-1", status: "error" },
    ];
    expect(decideTaskLaunch(sessions, "task-1")).toEqual({ action: "open" });
  });

  it("matches on a mid-handshake tab too (connecting/waiting still count as live)", () => {
    const sessions: DedupeCandidate[] = [{ key: "s1", taskId: "task-1", status: "connecting" }];
    expect(decideTaskLaunch(sessions, "task-1")).toEqual({ action: "focus", key: "s1" });
  });

  it("never matches on cwd/prompt equivalence — only a real taskId is keyed on", () => {
    // Two board-level (taskId undefined) sessions must never collide with each
    // other or with a later task-scoped launch just because they'd resolve the
    // same cwd/prompt.
    const sessions: DedupeCandidate[] = [{ key: "s1", taskId: undefined, status: "connected" }];
    expect(decideTaskLaunch(sessions, "task-1")).toEqual({ action: "open" });
  });
});

describe("summarizeSessionStatuses (B5)", () => {
  it("collapses an all-healthy set to a single connected chip", () => {
    expect(summarizeSessionStatuses(["connected", "connected", "connected"])).toEqual([
      { tone: "ok", glyph: "●", count: 3, label: "3 connected" },
    ]);
  });

  it("orders chips worst-first: error, then reconnecting, then connected", () => {
    const chips = summarizeSessionStatuses(["connected", "connected", "disconnected", "error"]);
    expect(chips.map((c) => c.label)).toEqual(["1 needs attention", "1 reconnecting", "2 connected"]);
  });

  it("omits categories with zero members", () => {
    const chips = summarizeSessionStatuses(["connected", "disconnected"]);
    expect(chips).toHaveLength(2);
    expect(chips.some((c) => c.label.includes("needs attention"))).toBe(false);
  });

  it("merges connecting and waiting-to-pair into one 'connecting' chip", () => {
    const chips = summarizeSessionStatuses(["connecting", "waiting-to-pair"]);
    expect(chips).toEqual([{ tone: "info", glyph: "◌", count: 2, label: "2 connecting" }]);
  });

  it("returns an empty array for no sessions", () => {
    expect(summarizeSessionStatuses([])).toEqual([]);
  });

  it("gives a popped-out session its own calm chip, never lumped into 'needs attention'", () => {
    // A popped-out session's UNDERLYING socket is usually sitting in an
    // "error"/duplicate state at this exact moment (the 4001 preemption) —
    // the caller substitutes "popped-out" for it precisely so this summary
    // never misreads a deliberate pop-out as something wrong.
    const chips = summarizeSessionStatuses(["connected", "popped-out"]);
    expect(chips).toEqual([
      { tone: "popped", glyph: "⧉", count: 1, label: "1 popped out" },
      { tone: "ok", glyph: "●", count: 1, label: "1 connected" },
    ]);
  });
});

describe("shouldAnnounceAttention (a11y)", () => {
  it("does not announce the active tab's own state changes", () => {
    expect(shouldAnnounceAttention("connected", "disconnected", true)).toBe(false);
  });

  it("does not announce a first report from a just-mounted tab", () => {
    expect(shouldAnnounceAttention(undefined, "connecting", false)).toBe(false);
  });

  it("does not announce a no-op re-render (status unchanged)", () => {
    expect(shouldAnnounceAttention("connected", "connected", false)).toBe(false);
  });

  it("announces a background tab entering a needs-attention state", () => {
    expect(shouldAnnounceAttention("connected", "disconnected", false)).toBe(true);
    expect(shouldAnnounceAttention("connected", "error", false)).toBe(true);
    expect(shouldAnnounceAttention("connected", "session-ended", false)).toBe(true);
  });

  it("does not announce a background tab entering a quiet state", () => {
    expect(shouldAnnounceAttention("connecting", "connected", false)).toBe(false);
  });
});

describe("formatAttentionAnnouncement", () => {
  it("formats a quoted label + status word", () => {
    expect(formatAttentionAnnouncement("Fix login", "disconnected")).toBe(
      'Terminal "Fix login": reconnecting'
    );
  });
});

describe("message label helpers (card 8d85be83)", () => {
  it("initialSeen: stored wins; no record means the first sighting counts as seen", () => {
    expect(initialSeen(2, 5)).toBe(2);
    expect(initialSeen(null, 5)).toBe(5);
    expect(initialSeen(undefined, 0)).toBe(0);
    expect(initialSeen(Number.NaN, 4)).toBe(4);
  });

  it("parseStoredSeen: whole numbers only", () => {
    expect(parseStoredSeen("3")).toBe(3);
    expect(parseStoredSeen("0")).toBe(0);
    expect(parseStoredSeen(null)).toBeNull();
    expect(parseStoredSeen("-1")).toBeNull();
    expect(parseStoredSeen("1.5")).toBeNull();
    expect(parseStoredSeen("abc")).toBeNull();
  });

  it("hasUnseenMessage: never on a viewed tab, only when ahead of the seen count", () => {
    expect(hasUnseenMessage(3, 2, false)).toBe(true);
    expect(hasUnseenMessage(3, 3, false)).toBe(false);
    expect(hasUnseenMessage(0, 0, false)).toBe(false);
    expect(hasUnseenMessage(9, 2, true)).toBe(false);
  });

  it("summaryUnchanged: a new message count is a change (live label bug), identical is not", () => {
    const base = { status: "connected", sessionId: "s1", readOnly: false, messagesReached: 0 };
    expect(summaryUnchanged(undefined, base)).toBe(false);
    expect(summaryUnchanged(base, { ...base })).toBe(true);
    expect(summaryUnchanged(base, { ...base, messagesReached: 1 })).toBe(false);
    expect(summaryUnchanged(base, { ...base, peerDegraded: true })).toBe(false);
    expect(summaryUnchanged(base, { ...base, autoAccept: true })).toBe(false);
  });

  it("tabWidthClass: 0 pills unchanged, 1 pill is the other-board width, 2 pills wider", () => {
    expect(tabWidthClass(0)).toBe("min-w-[110px] max-w-[190px]");
    expect(tabWidthClass(1)).toBe("min-w-[190px] max-w-[270px]");
    expect(tabWidthClass(2)).toBe("min-w-[270px] max-w-[350px]");
  });

  it("formatMessageChip and formatMessageAnnouncement", () => {
    expect(formatMessageChip(1)).toBe("1 tab has a message");
    expect(formatMessageChip(3)).toBe("3 tabs have a message");
    expect(formatMessageAnnouncement("Fix login")).toBe('Terminal "Fix login": new message');
  });

  it("freezeWhileArmed: holds the previous value while a confirm or rename is open", () => {
    expect(freezeWhileArmed("a", "b", true)).toBe("a");
    expect(freezeWhileArmed("a", "b", false)).toBe("b");
  });
});
