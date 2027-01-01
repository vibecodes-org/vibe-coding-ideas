import { describe, it, expect } from "vitest";
import {
  RECENT_WINDOW_MS,
  RECENT_MAX,
  RECENT_WINDOW_LABEL,
  LAUNCH_ASK_WINDOW_MS,
  deriveChooserSections,
  chooserHeaderCounts,
  findLiveSessionForTask,
  findTaskSessionMatch,
  findRecentRowToResume,
  findLiveSessionForConversation,
  liveSessionsElsewhereOnThisBoard,
  visibleRecentRows,
  partitionRecentByBoard,
  rowAgent,
  filterRecentByAgent,
  filterRowsByAgent,
  type ChooserSections,
  hiddenLiveCountsByAgent,
  type ChooserRegistryRow,
  type ChooserRecentRow,
} from "./chooser-data";

const NOW = Date.parse("2026-07-20T12:00:00.000Z");
const IDEA_A = "idea-a";
const IDEA_B = "idea-b";

function row(overrides: Partial<ChooserRegistryRow> & { sid: string }): ChooserRegistryRow {
  return {
    ideaId: IDEA_A,
    ideaTitle: "VibeCodes",
    taskId: null,
    taskTitle: null,
    machineLabel: null,
    cwd: null,
    claudeSessionId: null,
    createdAt: new Date(NOW - 60_000).toISOString(),
    status: "active",
    endedAt: null,
    displayName: null,
    agent: "claude",
    ...overrides,
  };
}

describe("deriveChooserSections", () => {
  it("carries the automatic name and the start time onto running and finished rows (card e90cd22f)", () => {
    const createdAt = new Date(NOW - 120_000).toISOString();
    const named = { autoName: "List sharing", createdAt };
    const sections = deriveChooserSections(
      [
        row({ sid: "live", ...named }),
        row({ sid: "done", cwd: "/p", status: "ended", endedAt: new Date(NOW - 60_000).toISOString(), ...named }),
      ],
      IDEA_A,
      NOW,
    );
    expect(sections.liveHere).toMatchObject([{ sid: "live", ...named }]);
    expect(sections.recent).toMatchObject([{ sid: "done", ...named }]);
  });

  it("splits live rows into here vs. elsewhere by the current idea id", () => {
    const rows = [
      row({ sid: "live-here", ideaId: IDEA_A, status: "active" }),
      row({ sid: "live-elsewhere", ideaId: IDEA_B, status: "active" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.liveHere.map((r) => r.sid)).toEqual(["live-here"]);
    expect(sections.liveElsewhere.map((r) => r.sid)).toEqual(["live-elsewhere"]);
  });

  // Cross-board resume fix (bug 62e57071): unlike liveHere/liveElsewhere just
  // above, Recent is DELIBERATELY never filtered by `currentIdeaId` — a row
  // from another board must still be OFFERED here so the user can reach it
  // at all (terminal-dock.tsx's handleChooserResume/handleTaskChoiceReconnect
  // are what enforce board-correctness, by navigating to the row's own board
  // before minting, rather than this module silently hiding the row). Pinned
  // explicitly so a future "tidy up Recent to match the live sections"
  // change doesn't quietly reintroduce that filter without an actual
  // decision to do so.
  it("still offers a Recent row from a DIFFERENT board — Recent is deliberately never idea-scoped", () => {
    const rows = [
      row({
        sid: "ended-elsewhere",
        ideaId: IDEA_B,
        status: "ended",
        cwd: "~/projects/other-board",
        endedAt: new Date(NOW - 60_000).toISOString(),
      }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent.map((r) => r.sid)).toEqual(["ended-elsewhere"]);
    expect(recent[0].ideaId).toBe(IDEA_B);
  });

  it("includes a recently-ended row (with a recorded cwd) in Recent", () => {
    const rows = [
      row({
        sid: "ended-1",
        status: "ended",
        cwd: "~/projects/recipe-saver",
        endedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
      }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.recent).toHaveLength(1);
    expect(sections.recent[0].sid).toBe("ended-1");
    expect(sections.recent[0].cwd).toBe("~/projects/recipe-saver");
  });

  // Bug 9fb9fced (2026-08-17): this used to assert the row was hidden from
  // Recent entirely (the old F4 rule). Confirmed against live production
  // data — a session whose cwd never got recorded (the client's post-connect
  // PATCH only fires when the launch already had a known project path)
  // vanished from Recent COMPLETELY once it ended, not just its Resume
  // button, so a refresh right after found nothing live/recent anywhere and
  // silently launched a brand-new session. The row must now still appear —
  // with `cwd: null` — so the CALLER (the chooser UI) can render everything
  // it knows (sid, ended time, machine) and omit only the Resume action.
  it("keeps an ended row with no recorded folder in Recent, with cwd: null", () => {
    const rows = [
      row({ sid: "no-cwd", status: "ended", cwd: null, endedAt: new Date(NOW - 60_000).toISOString() }),
      row({ sid: "blank-cwd", status: "ended", cwd: "   ", endedAt: new Date(NOW - 30_000).toISOString() }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent.map((r) => r.sid)).toEqual(["blank-cwd", "no-cwd"]); // newest-ended first
    expect(recent.every((r) => r.cwd === null)).toBe(true);
  });

  it("never dedupes null-cwd rows against each other — there's no folder to collapse on", () => {
    const rows = [
      row({ sid: "no-cwd-a", status: "ended", cwd: null, endedAt: new Date(NOW - 3 * 60_000).toISOString() }),
      row({ sid: "no-cwd-b", status: "ended", cwd: null, endedAt: new Date(NOW - 2 * 60_000).toISOString() }),
      row({ sid: "no-cwd-c", status: "ended", cwd: null, endedAt: new Date(NOW - 1 * 60_000).toISOString() }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent.map((r) => r.sid);
    // All three kept (newest-ended first) — contrast with the recorded-cwd
    // dedupe test below, where two rows sharing a folder collapse to one.
    expect(recent).toEqual(["no-cwd-c", "no-cwd-b", "no-cwd-a"]);
  });

  it("excludes an ended row past the 14-day window, includes one just inside it", () => {
    const rows = [
      row({
        sid: "just-inside",
        status: "ended",
        cwd: "~/projects/a",
        endedAt: new Date(NOW - RECENT_WINDOW_MS + 1000).toISOString(),
      }),
      row({
        sid: "just-outside",
        status: "ended",
        cwd: "~/projects/b",
        endedAt: new Date(NOW - RECENT_WINDOW_MS - 1000).toISOString(),
      }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent.map((r) => r.sid);
    expect(recent).toContain("just-inside");
    expect(recent).not.toContain("just-outside");
  });

  it("dedupes recent rows one-per-cwd, keeping the most recently ended", () => {
    const rows = [
      row({
        sid: "older",
        status: "ended",
        cwd: "~/projects/dupe",
        endedAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
      }),
      row({
        sid: "newer",
        status: "ended",
        cwd: "~/projects/dupe",
        endedAt: new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
      }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent).toHaveLength(1);
    expect(recent[0].sid).toBe("newer");
  });

  // Root-cause hardening (rework 5, card cbe60db5 — Nick's field test: a
  // Recent row was labelled "ended 8h 54m ago" when a newer conversation for
  // the same folder had ended minutes earlier). The dedupe above already
  // sorts by `endedAt` DESC before keeping one row per folder — these two
  // tests lock that in against regressions the task explicitly called out:
  // wrong INPUT ORDERING, and reading the wrong timestamp field.
  it("keeps the newest-ended row per folder regardless of the INPUT array's order (not first-seen)", () => {
    // The newer row is listed FIRST here — a naive "keep first-seen" dedupe
    // would already pass by accident. Flip the order so only a real
    // endedAt-based sort (not input order) can produce the right answer.
    const rows = [
      row({
        sid: "newer",
        status: "ended",
        cwd: "~/projects/dupe",
        endedAt: new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
      }),
      row({
        sid: "older",
        status: "ended",
        cwd: "~/projects/dupe",
        endedAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
      }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent).toHaveLength(1);
    expect(recent[0].sid).toBe("newer");
  });

  it("orders Recent by endedAt across DIFFERENT folders too, not by createdAt or input order", () => {
    // Each row's createdAt/input-position is the OPPOSITE of its endedAt
    // recency, so only a correct endedAt-desc sort produces b, a, c.
    const rows = [
      row({
        sid: "a",
        status: "ended",
        cwd: "~/projects/a",
        createdAt: new Date(NOW - 10 * 60 * 60 * 1000).toISOString(),
        endedAt: new Date(NOW - 5 * 60 * 1000).toISOString(), // 5m ago — 2nd newest
      }),
      row({
        sid: "b",
        status: "ended",
        cwd: "~/projects/b",
        createdAt: new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
        endedAt: new Date(NOW - 1 * 60 * 1000).toISOString(), // 1m ago — newest
      }),
      row({
        sid: "c",
        status: "ended",
        cwd: "~/projects/c",
        createdAt: new Date(NOW - 20 * 60 * 60 * 1000).toISOString(),
        endedAt: new Date(NOW - 30 * 60 * 1000).toISOString(), // 30m ago — oldest
      }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent.map((r) => r.sid)).toEqual(["b", "a", "c"]);
  });

  it("Recent rows carry endedAt from the `ended_at` field, never createdAt — a stale label never masks a truly-recent end", () => {
    const staleCreatedAt = new Date(NOW - 30 * 60 * 60 * 1000).toISOString(); // 30h ago
    const freshEndedAt = new Date(NOW - 5 * 60 * 1000).toISOString(); // 5m ago
    const rows = [
      row({ sid: "x", status: "ended", cwd: "~/projects/x", createdAt: staleCreatedAt, endedAt: freshEndedAt }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent[0].endedAt).toBe(freshEndedAt);
    expect(recent[0].endedAt).not.toBe(staleCreatedAt);
  });

  it("carries claudeSessionId through to the Recent row (exact-conversation Resume, rework 5)", () => {
    const rows = [
      row({
        sid: "tracked",
        status: "ended",
        cwd: "~/projects/tracked",
        endedAt: new Date(NOW - 60_000).toISOString(),
        claudeSessionId: "99999999-8888-7777-6666-555555555555",
      }),
      row({ sid: "untracked", status: "ended", cwd: "~/projects/untracked", endedAt: new Date(NOW - 60_000).toISOString() }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent.find((r) => r.sid === "tracked")?.claudeSessionId).toBe("99999999-8888-7777-6666-555555555555");
    expect(recent.find((r) => r.sid === "untracked")?.claudeSessionId).toBeNull();
  });

  it("caps Recent at RECENT_MAX (now 10), newest first", () => {
    const rows = Array.from({ length: RECENT_MAX + 3 }, (_, i) =>
      row({
        sid: `ended-${i}`,
        status: "ended",
        cwd: `~/projects/proj-${i}`,
        endedAt: new Date(NOW - i * 60_000).toISOString(),
      }),
    );
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
    expect(recent).toHaveLength(RECENT_MAX);
    expect(recent[0].sid).toBe("ended-0"); // newest (smallest offset) first
  });

  // Rework 8b (card cbe60db5) — Nick's explicit, superseding instruction:
  // "is there any way we can show MORE than one resume session?" → "yes,
  // make that change." Every ID-bearing ended session gets its own row; only
  // ID-less rows (which Resume genuinely can't tell apart) still collapse
  // one-per-folder. See chooser-data.ts's header comment for the full rule.
  describe("every resumable conversation (rework 8b — no dedupe for ID-bearing rows)", () => {
    it("shows every ID-bearing row for the SAME folder — none collapsed", () => {
      const rows = [
        row({
          sid: "convo-1",
          status: "ended",
          cwd: "~/projects/multi",
          endedAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: "11111111-1111-1111-1111-111111111111",
        }),
        row({
          sid: "convo-2",
          status: "ended",
          cwd: "~/projects/multi",
          endedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: "22222222-2222-2222-2222-222222222222",
        }),
        row({
          sid: "convo-3",
          status: "ended",
          cwd: "~/projects/multi",
          endedAt: new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: "33333333-3333-3333-3333-333333333333",
        }),
      ];
      const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
      // Newest-ended first; all three distinct conversations kept.
      expect(recent.map((r) => r.sid)).toEqual(["convo-3", "convo-2", "convo-1"]);
    });

    it("still collapses ID-LESS rows to the single newest per folder", () => {
      const rows = [
        row({
          sid: "idless-older",
          status: "ended",
          cwd: "~/projects/legacy",
          endedAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: null,
        }),
        row({
          sid: "idless-newer",
          status: "ended",
          cwd: "~/projects/legacy",
          endedAt: new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: null,
        }),
      ];
      const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
      expect(recent.map((r) => r.sid)).toEqual(["idless-newer"]);
    });

    it("mixed folder: shows every ID-bearing row PLUS the single newest ID-less row for that same folder", () => {
      const rows = [
        row({
          sid: "id-a",
          status: "ended",
          cwd: "~/projects/mixed",
          endedAt: new Date(NOW - 4 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        }),
        row({
          sid: "id-b",
          status: "ended",
          cwd: "~/projects/mixed",
          endedAt: new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        }),
        row({
          sid: "idless-old-1",
          status: "ended",
          cwd: "~/projects/mixed",
          endedAt: new Date(NOW - 5 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: null,
        }),
        row({
          sid: "idless-old-2",
          status: "ended",
          cwd: "~/projects/mixed",
          endedAt: new Date(NOW - 6 * 60 * 60 * 1000).toISOString(),
          claudeSessionId: null,
        }),
      ];
      const recent = deriveChooserSections(rows, IDEA_A, NOW).recent;
      // Both id-bearing rows shown, plus only the newest of the two id-less
      // rows ("idless-old-1", 5h ago beats "idless-old-2", 6h ago).
      expect(recent.map((r) => r.sid)).toEqual(["id-b", "id-a", "idless-old-1"]);
    });

    it("caps the combined id-bearing + id-less selection at RECENT_MAX, newest first", () => {
      const idBearing = Array.from({ length: RECENT_MAX }, (_, i) =>
        row({
          sid: `id-${i}`,
          status: "ended",
          cwd: "~/projects/flood",
          endedAt: new Date(NOW - i * 60_000).toISOString(),
          claudeSessionId: `${i}0000000-0000-0000-0000-000000000000`,
        }),
      );
      // An older row (would-be 11th) that must be truncated by the cap.
      const overflow = row({
        sid: "id-overflow",
        status: "ended",
        cwd: "~/projects/flood",
        endedAt: new Date(NOW - RECENT_MAX * 60_000).toISOString(),
        claudeSessionId: "99999999-0000-0000-0000-000000000000",
      });
      const recent = deriveChooserSections([...idBearing, overflow], IDEA_A, NOW).recent;
      expect(recent).toHaveLength(RECENT_MAX);
      expect(recent.map((r) => r.sid)).not.toContain("id-overflow");
      expect(recent[0].sid).toBe("id-0"); // newest (smallest offset) first
    });
  });

  it("badges the row matching lastTabSid as wasOpenInThisTab, regardless of freshness", () => {
    const rows = [row({ sid: "live-here", ideaId: IDEA_A, status: "active" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "live-here");
    expect(sections.liveHere[0].wasOpenInThisTab).toBe(true);
  });

  it("does not badge rows that don't match lastTabSid", () => {
    const rows = [row({ sid: "live-here", ideaId: IDEA_A, status: "active" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "some-other-sid");
    expect(sections.liveHere[0].wasOpenInThisTab).toBe(false);
  });

  // Multi-terminal reload restore (Nick's field report 2026-08-22): the tab
  // remembers EVERY sid it holds, and each matching live row gets the badge —
  // previously only the single last-attached sid could, so a 2nd own session
  // read as "open in another tab".
  it("badges every row in a tabSids array, and only those", () => {
    const rows = [
      row({ sid: "own-1", ideaId: IDEA_A, status: "active" }),
      row({ sid: "own-2", ideaId: IDEA_A, status: "active" }),
      row({ sid: "foreign", ideaId: IDEA_A, status: "active" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, ["own-1", "own-2"]);
    expect(sections.liveHere.map((r) => [r.sid, r.wasOpenInThisTab])).toEqual([
      ["own-1", true],
      ["own-2", true],
      ["foreign", false],
    ]);
  });

  // Machine identity (Nick's sign-off change 2): Recent-section filtering
  // against this browser's own recorded machine identity.
  describe("machine identity filtering (Recent section only)", () => {
    function endedRow(overrides: Partial<ChooserRegistryRow> & { sid: string }): ChooserRegistryRow {
      return row({
        status: "ended",
        cwd: `~/projects/${overrides.sid}`,
        endedAt: new Date(NOW - 60_000).toISOString(),
        ...overrides,
      });
    }

    it("shows a Recent row whose machineLabel matches the stored identity", () => {
      const rows = [endedRow({ sid: "match", machineLabel: "Nicks-MacBook-Pro" })];
      const recent = deriveChooserSections(rows, IDEA_A, NOW, null, "Nicks-MacBook-Pro").recent;
      expect(recent.map((r) => r.sid)).toEqual(["match"]);
    });

    it("hides a Recent row whose machineLabel differs from the stored identity", () => {
      const rows = [endedRow({ sid: "mismatch", machineLabel: "Nicks-Mac-Studio" })];
      const recent = deriveChooserSections(rows, IDEA_A, NOW, null, "Nicks-MacBook-Pro").recent;
      expect(recent).toEqual([]);
    });

    it("shows a Recent row with a null machineLabel even when an identity is stored", () => {
      const rows = [endedRow({ sid: "no-label", machineLabel: null })];
      const recent = deriveChooserSections(rows, IDEA_A, NOW, null, "Nicks-MacBook-Pro").recent;
      expect(recent.map((r) => r.sid)).toEqual(["no-label"]);
    });

    it("shows every Recent row when no identity is stored, regardless of machineLabel", () => {
      const rows = [
        endedRow({ sid: "labeled", machineLabel: "Nicks-Mac-Studio" }),
        endedRow({ sid: "unlabeled", machineLabel: null }),
      ];
      const recent = deriveChooserSections(rows, IDEA_A, NOW, null, null).recent;
      expect(recent.map((r) => r.sid).sort()).toEqual(["labeled", "unlabeled"]);
    });

    it("never filters live sections, even on a machine mismatch", () => {
      const rows = [row({ sid: "live-mismatch", ideaId: IDEA_A, status: "active", machineLabel: "Nicks-Mac-Studio" })];
      const sections = deriveChooserSections(rows, IDEA_A, NOW, null, "Nicks-MacBook-Pro");
      expect(sections.liveHere.map((r) => r.sid)).toEqual(["live-mismatch"]);
    });

    // Two-hostnames-one-Mac fix (card 094927ee): the browser now remembers
    // EVERY machine name it has been paired with, not just the latest one, so
    // a row matches if its label is ANY of them.
    describe("matches ANY known machine name (multi-name set)", () => {
      it("shows a Recent row whose label is the SECOND name in the known set — the core regression", () => {
        // Nick's Mac reports "Nicks-MBP.home.local" on one network and
        // "Nicks-MacBook-Pro.local" on another. A session that ended while on
        // the SECOND name must still show once this browser has recorded
        // BOTH names, even though only the second is "most recent".
        const rows = [endedRow({ sid: "second-name", machineLabel: "Nicks-MBP.home.local" })];
        const recent = deriveChooserSections(
          rows,
          IDEA_A,
          NOW,
          null,
          ["Nicks-MBP.home.local", "Nicks-MacBook-Pro.local"],
        ).recent;
        expect(recent.map((r) => r.sid)).toEqual(["second-name"]);
      });

      it("still hides a row from a genuinely unknown machine label", () => {
        const rows = [endedRow({ sid: "foreign-mac", machineLabel: "Some-Other-Mac.local" })];
        const recent = deriveChooserSections(
          rows,
          IDEA_A,
          NOW,
          null,
          ["Nicks-MBP.home.local", "Nicks-MacBook-Pro.local"],
        ).recent;
        expect(recent).toEqual([]);
      });

      it("filters nothing when the known-name set is empty", () => {
        const rows = [endedRow({ sid: "any-label", machineLabel: "Nicks-Mac-Studio" })];
        const recent = deriveChooserSections(rows, IDEA_A, NOW, null, []).recent;
        expect(recent.map((r) => r.sid)).toEqual(["any-label"]);
      });

      it("still shows a row with a null machineLabel against a multi-name known set", () => {
        const rows = [endedRow({ sid: "no-label", machineLabel: null })];
        const recent = deriveChooserSections(
          rows,
          IDEA_A,
          NOW,
          null,
          ["Nicks-MBP.home.local", "Nicks-MacBook-Pro.local"],
        ).recent;
        expect(recent.map((r) => r.sid)).toEqual(["no-label"]);
      });
    });
  });
});

describe("chooserHeaderCounts", () => {
  it("counts each section", () => {
    const sections = deriveChooserSections(
      [
        row({ sid: "a", ideaId: IDEA_A, status: "active" }),
        row({ sid: "b", ideaId: IDEA_B, status: "active" }),
        row({ sid: "c", status: "ended", cwd: "~/x", endedAt: new Date(NOW - 60_000).toISOString() }),
      ],
      IDEA_A,
      NOW,
    );
    expect(chooserHeaderCounts(sections)).toEqual({ here: 1, elsewhere: 1, recent: 1 });
  });

  // Card cbe60db5 follow-up: the "N recent" header pill (terminal-dock.tsx)
  // must agree with the chooser's own filtered Recent list — a no-folder row
  // isn't worth counting here any more than it's worth a row in the list.
  it("does not count a no-cwd Recent row — the pill matches the filtered (visible) list, not the raw one", () => {
    const sections = deriveChooserSections(
      [row({ sid: "no-cwd", status: "ended", cwd: null, endedAt: new Date(NOW - 60_000).toISOString() })],
      IDEA_A,
      NOW,
    );
    expect(sections.recent).toHaveLength(1); // raw data layer still has it (bug 9fb9fced's fix)
    expect(chooserHeaderCounts(sections).recent).toBe(0); // the pill does not
  });

  it("counts a mix of no-cwd and cwd-bearing Recent rows correctly (only the latter)", () => {
    const sections = deriveChooserSections(
      [
        row({ sid: "no-cwd", status: "ended", cwd: null, endedAt: new Date(NOW - 60_000).toISOString() }),
        row({ sid: "with-cwd", status: "ended", cwd: "~/projects/a", endedAt: new Date(NOW - 30_000).toISOString() }),
      ],
      IDEA_A,
      NOW,
    );
    expect(sections.recent).toHaveLength(2);
    expect(chooserHeaderCounts(sections).recent).toBe(1);
  });
});

describe("findLiveSessionForTask", () => {
  it("returns null for a board-level launch (no taskId)", () => {
    const sections = deriveChooserSections([], IDEA_A, NOW);
    expect(findLiveSessionForTask(sections, undefined)).toBeNull();
    expect(findLiveSessionForTask(sections, null)).toBeNull();
  });

  it("finds a live 'here' row over an 'elsewhere' one for the same task", () => {
    const rows = [
      row({ sid: "here", ideaId: IDEA_A, status: "active", taskId: "task-1" }),
      row({ sid: "elsewhere", ideaId: IDEA_B, status: "active", taskId: "task-1" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(findLiveSessionForTask(sections, "task-1")?.sid).toBe("here");
  });

  it("falls back to an elsewhere row when there is no here match", () => {
    const rows = [row({ sid: "elsewhere", ideaId: IDEA_B, status: "active", taskId: "task-1" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(findLiveSessionForTask(sections, "task-1")?.sid).toBe("elsewhere");
  });

  it("returns null when no live row matches the task", () => {
    const rows = [row({ sid: "other-task", ideaId: IDEA_A, status: "active", taskId: "task-2" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(findLiveSessionForTask(sections, "task-1")).toBeNull();
  });
});

// Task-launch-skip-chooser (Nick's explicit product decision, 2026-08-16):
// `findTaskSessionMatch` is the ONE predicate the per-task launch keys on —
// unlike `findLiveSessionForTask` (live rows only, used for the full
// chooser's "already running for this task" badge), this also considers the
// Recent (ended, ≤48h) section, since a task launch must dedupe against a
// recently-ended session for that exact task too, never just a live one.
describe("findTaskSessionMatch", () => {
  function endedRow(overrides: Partial<ChooserRegistryRow> & { sid: string }): ChooserRegistryRow {
    return row({
      status: "ended",
      cwd: `~/projects/${overrides.sid}`,
      endedAt: new Date(NOW - 60_000).toISOString(),
      ...overrides,
    });
  }

  it("returns null for a board-level launch (no taskId)", () => {
    const sections = deriveChooserSections([], IDEA_A, NOW);
    expect(findTaskSessionMatch(sections, undefined, NOW)).toBeNull();
    expect(findTaskSessionMatch(sections, null, NOW)).toBeNull();
  });

  it("returns null when nothing anywhere matches the task — the auto-start case", () => {
    const rows = [
      row({ sid: "unrelated-live", ideaId: IDEA_B, status: "active", taskId: "task-OTHER" }),
      endedRow({ sid: "unrelated-recent", taskId: "task-OTHER" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(findTaskSessionMatch(sections, "task-1", NOW)).toBeNull();
  });

  it("matches a live 'here' row for the exact task, over an 'elsewhere' or recent one", () => {
    const rows = [
      row({ sid: "here", ideaId: IDEA_A, status: "active", taskId: "task-1" }),
      row({ sid: "elsewhere", ideaId: IDEA_B, status: "active", taskId: "task-1" }),
      endedRow({ sid: "recent", taskId: "task-1" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    const match = findTaskSessionMatch(sections, "task-1", NOW);
    expect(match?.kind).toBe("live-here");
    expect(match?.row.sid).toBe("here");
  });

  it("falls back to a live 'elsewhere' row for the exact task when there is no 'here' match", () => {
    const rows = [
      row({ sid: "elsewhere", ideaId: IDEA_B, status: "active", taskId: "task-1" }),
      endedRow({ sid: "recent", taskId: "task-1" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    const match = findTaskSessionMatch(sections, "task-1", NOW);
    expect(match?.kind).toBe("live-elsewhere");
    expect(match?.row.sid).toBe("elsewhere");
  });

  it("falls back to a Recent (ended, ≤48h) row for the exact task when nothing is live", () => {
    const rows = [endedRow({ sid: "recent", taskId: "task-1" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    const match = findTaskSessionMatch(sections, "task-1", NOW);
    expect(match?.kind).toBe("recent");
    expect(match?.row.sid).toBe("recent");
  });

  it("never matches a DIFFERENT task's live or recent row (no false-positive dedupe)", () => {
    const rows = [
      row({ sid: "other-live", ideaId: IDEA_A, status: "active", taskId: "task-OTHER" }),
      endedRow({ sid: "other-recent", taskId: "task-OTHER" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(findTaskSessionMatch(sections, "task-1", NOW)).toBeNull();
  });

  it("ignores a session of this task that ended more than 48h ago, although the list still shows it", () => {
    const rows = [
      endedRow({
        sid: "stale",
        taskId: "task-1",
        endedAt: new Date(NOW - LAUNCH_ASK_WINDOW_MS - 60_000).toISOString(),
      }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.recentHere.map((r) => r.sid)).toEqual(["stale"]);
    expect(findTaskSessionMatch(sections, "task-1", NOW)).toBeNull();
  });

  // Card 79a0046c (Nick's field report, 2026-08-19), reversing card d6ebd6e8's
  // call: an ended no-folder session isn't resumable, so matching it only
  // produced a one-button "start fresh anyway" dialog in front of the mint
  // that would have happened anyway. No match → the launch mints immediately.
  it("does not match an ended Recent row with no recorded cwd — nothing there to resume", () => {
    const rows = [row({ sid: "no-cwd-recent", status: "ended", cwd: null, taskId: "task-1", endedAt: new Date(NOW - 60_000).toISOString() })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.recent.map((r) => r.sid)).toContain("no-cwd-recent"); // still IN the sections...
    expect(findTaskSessionMatch(sections, "task-1", NOW)).toBeNull(); // ...just not a reason to interrupt a launch
  });

  // The skip above is scoped to unresumable ENDED rows only — a running
  // session for this task still stops the launch, folder or no folder,
  // because reattaching to it never needed one.
  it("still matches a LIVE row for the task even with no recorded cwd", () => {
    const rows = [row({ sid: "no-cwd-live", status: "active", cwd: null, taskId: "task-1" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    const match = findTaskSessionMatch(sections, "task-1", NOW);
    expect(match?.kind).toBe("live-here");
    expect(match?.row.sid).toBe("no-cwd-live");
  });

  // A resumable ended row is untouched by the skip — the dialog still earns
  // its place there, because Resume is a real second option.
  it("still matches an ended Recent row that has a recorded cwd", () => {
    const rows = [row({ sid: "cwd-recent", status: "ended", cwd: "/repo", taskId: "task-1", endedAt: new Date(NOW - 60_000).toISOString() })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    const match = findTaskSessionMatch(sections, "task-1", NOW);
    expect(match?.kind).toBe("recent");
    expect(match?.row.sid).toBe("cwd-recent");
  });
});

// Card cbe60db5 follow-up (Nick's field report, 2026-08-17 — "Can't resume —
// no folder recorded" rows are dead entries with nothing to click, they
// shouldn't be in the human-visible list). `visibleRecentRows` is the
// display-only filter `terminal-session-chooser.tsx` applies to
// `ChooserSections.recent` for its row list AND its section show/hide check
// — it must NEVER be baked into `deriveChooserSections` itself, since
// `entry-decision.ts` (reads raw registry rows directly, see
// entry-decision.test.ts) and `findTaskSessionMatch` (above) both still need
// every recent row, folder or not.
describe("visibleRecentRows", () => {
  function recentRow(overrides: Partial<ChooserRecentRow> & { sid: string }): ChooserRecentRow {
    return {
      ideaId: IDEA_A,
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: null,
      machineLabel: null,
      claudeSessionId: null,
      createdAt: new Date(NOW - 120_000).toISOString(),
      endedAt: new Date(NOW - 60_000).toISOString(),
      displayName: null,
      ...overrides,
    };
  }

  it("a setup session (no folder) stays out of Recent (card 63a60792)", () => {
    const recent = [recentRow({ sid: "setup", cwd: null, displayName: "Set up Codex" })];
    expect(visibleRecentRows(recent)).toEqual([]);
  });

  it("excludes rows with no recorded cwd", () => {
    const recent = [recentRow({ sid: "no-cwd", cwd: null })];
    expect(visibleRecentRows(recent)).toEqual([]);
  });

  it("keeps rows that DO have a recorded cwd", () => {
    const recent = [recentRow({ sid: "with-cwd", cwd: "~/projects/a" })];
    expect(visibleRecentRows(recent)).toEqual(recent);
  });

  it("keeps only the cwd-bearing rows out of a mixed set, preserving order", () => {
    const recent = [
      recentRow({ sid: "a", cwd: "~/projects/a" }),
      recentRow({ sid: "no-cwd", cwd: null }),
      recentRow({ sid: "b", cwd: "~/projects/b" }),
    ];
    expect(visibleRecentRows(recent).map((r) => r.sid)).toEqual(["a", "b"]);
  });

  it("returns an empty array when every row is no-cwd", () => {
    const recent = [recentRow({ sid: "a", cwd: null }), recentRow({ sid: "b", cwd: null })];
    expect(visibleRecentRows(recent)).toEqual([]);
  });
});

// Terminal chooser board split (this card): board affiliation is the PRIMARY
// sort in the chooser, liveness secondary. `partitionRecentByBoard` is the
// pure helper that splits an already-finished `recent` list (post-window,
// post-cap, post-dedupe) into this-board vs. other-boards halves, preserving
// order. It never re-derives anything — see `deriveChooserSections`'s own
// coverage below for proof it runs AFTER the cap.
describe("partitionRecentByBoard", () => {
  function recentRow(overrides: Partial<ChooserRecentRow> & { sid: string }): ChooserRecentRow {
    return {
      ideaId: IDEA_A,
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: null,
      machineLabel: null,
      claudeSessionId: null,
      createdAt: new Date(NOW - 120_000).toISOString(),
      endedAt: new Date(NOW - 60_000).toISOString(),
      displayName: null,
      ...overrides,
    };
  }

  it("returns two empty arrays for an empty input", () => {
    expect(partitionRecentByBoard([], IDEA_A)).toEqual({ recentHere: [], recentElsewhere: [] });
  });

  it("puts every row in recentHere when none belong to another board", () => {
    const recent = [recentRow({ sid: "a", ideaId: IDEA_A }), recentRow({ sid: "b", ideaId: IDEA_A })];
    const { recentHere, recentElsewhere } = partitionRecentByBoard(recent, IDEA_A);
    expect(recentHere.map((r) => r.sid)).toEqual(["a", "b"]);
    expect(recentElsewhere).toEqual([]);
  });

  it("puts every row in recentElsewhere when none belong to the current board", () => {
    const recent = [recentRow({ sid: "a", ideaId: IDEA_B }), recentRow({ sid: "b", ideaId: IDEA_B })];
    const { recentHere, recentElsewhere } = partitionRecentByBoard(recent, IDEA_A);
    expect(recentHere).toEqual([]);
    expect(recentElsewhere.map((r) => r.sid)).toEqual(["a", "b"]);
  });

  it("splits a mixed list, preserving each half's relative (newest-ended-first) order", () => {
    const recent = [
      recentRow({ sid: "here-1", ideaId: IDEA_A }),
      recentRow({ sid: "elsewhere-1", ideaId: IDEA_B }),
      recentRow({ sid: "here-2", ideaId: IDEA_A }),
      recentRow({ sid: "elsewhere-2", ideaId: IDEA_B }),
    ];
    const { recentHere, recentElsewhere } = partitionRecentByBoard(recent, IDEA_A);
    expect(recentHere.map((r) => r.sid)).toEqual(["here-1", "here-2"]);
    expect(recentElsewhere.map((r) => r.sid)).toEqual(["elsewhere-1", "elsewhere-2"]);
  });

  // Partition runs on top of the FINISHED (already-capped) list, never
  // instead of the cap — deriveChooserSections proves this end-to-end below,
  // but pin it here too against a future caller that partitions raw rows.
  it("partitions an already-capped list without re-applying or bypassing the cap itself", () => {
    const recent = Array.from({ length: RECENT_MAX }, (_, i) =>
      recentRow({ sid: `row-${i}`, ideaId: i % 2 === 0 ? IDEA_A : IDEA_B }),
    );
    const { recentHere, recentElsewhere } = partitionRecentByBoard(recent, IDEA_A);
    expect(recentHere.length + recentElsewhere.length).toBe(RECENT_MAX);
  });
});

describe("deriveChooserSections — board-split recent (this card)", () => {
  it("splits recentHere/recentElsewhere by currentIdeaId while leaving the combined `recent` untouched", () => {
    const rows = [
      row({
        sid: "here",
        ideaId: IDEA_A,
        status: "ended",
        cwd: "~/projects/here",
        endedAt: new Date(NOW - 60_000).toISOString(),
      }),
      row({
        sid: "elsewhere",
        ideaId: IDEA_B,
        status: "ended",
        cwd: "~/projects/elsewhere",
        endedAt: new Date(NOW - 30_000).toISOString(),
      }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.recent.map((r) => r.sid)).toEqual(["elsewhere", "here"]); // unchanged combined list, newest-ended first
    expect(sections.recentHere.map((r) => r.sid)).toEqual(["here"]);
    expect(sections.recentElsewhere.map((r) => r.sid)).toEqual(["elsewhere"]);
  });

  it("gives this board its RECENT_MAX places and leaves the other boards theirs", () => {
    // 12 ended rows on the current board and 1 on another. The other board's
    // row is the oldest of all, and used to lose its place to the busy board's
    // tenth (card 93f562ae).
    const hereRows = Array.from({ length: RECENT_MAX + 2 }, (_, i) =>
      row({
        sid: `here-${i}`,
        ideaId: IDEA_A,
        status: "ended",
        cwd: `~/projects/here-${i}`,
        endedAt: new Date(NOW - i * 60_000).toISOString(), // here-0 is newest
      }),
    );
    const elsewhereRow = row({
      sid: "elsewhere-oldest",
      ideaId: IDEA_B,
      status: "ended",
      cwd: "~/projects/elsewhere",
      endedAt: new Date(NOW - (RECENT_MAX + 5) * 60_000).toISOString(), // oldest of all
    });
    const sections = deriveChooserSections([...hereRows, elsewhereRow], IDEA_A, NOW);
    expect(sections.recentHere.map((r) => r.sid)).toEqual(hereRows.slice(0, RECENT_MAX).map((r) => r.sid));
    expect(sections.recentElsewhere.map((r) => r.sid)).toEqual(["elsewhere-oldest"]);
    expect(sections.recent).toHaveLength(RECENT_MAX + 1);
  });
});

// Card eaa55290 (Nick's field report, 2026-08-17): "no way to tell another
// session is already active on this board" — two browser tabs on the same
// idea, discovered only by reading one tab's own narration text.
describe("liveSessionsElsewhereOnThisBoard", () => {
  it("returns nothing when no session is live here", () => {
    const sections = deriveChooserSections([], IDEA_A, NOW);
    expect(liveSessionsElsewhereOnThisBoard(sections)).toEqual([]);
  });

  it("returns nothing when the only live-here session is this tab's own (wasOpenInThisTab)", () => {
    const rows = [row({ sid: "own-sid", ideaId: IDEA_A, status: "active" })];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "own-sid");
    expect(sections.liveHere[0].wasOpenInThisTab).toBe(true);
    expect(liveSessionsElsewhereOnThisBoard(sections)).toEqual([]);
  });

  it("surfaces a single other live-here session once excluding this tab's own", () => {
    const rows = [
      row({ sid: "own-sid", ideaId: IDEA_A, status: "active" }),
      row({ sid: "other-sid", ideaId: IDEA_A, status: "active" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "own-sid");
    const others = liveSessionsElsewhereOnThisBoard(sections);
    expect(others.map((r) => r.sid)).toEqual(["other-sid"]);
  });

  it("surfaces every other live-here session (2+) once excluding this tab's own", () => {
    const rows = [
      row({ sid: "own-sid", ideaId: IDEA_A, status: "active" }),
      row({ sid: "other-1", ideaId: IDEA_A, status: "active" }),
      row({ sid: "other-2", ideaId: IDEA_A, status: "active" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "own-sid");
    const others = liveSessionsElsewhereOnThisBoard(sections);
    expect(others.map((r) => r.sid).sort()).toEqual(["other-1", "other-2"]);
  });

  it("never counts a live session on ANOTHER board — only liveHere is considered", () => {
    const rows = [
      row({ sid: "own-sid", ideaId: IDEA_A, status: "active" }),
      row({ sid: "other-board", ideaId: IDEA_B, status: "active" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "own-sid");
    expect(liveSessionsElsewhereOnThisBoard(sections)).toEqual([]);
  });

  it("also excludes a row by ownSessionIds — covers a 2nd own tab within the SAME dock, where wasOpenInThisTab can only mark one row", () => {
    const rows = [
      row({ sid: "own-sid-1", ideaId: IDEA_A, status: "active" }),
      row({ sid: "own-sid-2", ideaId: IDEA_A, status: "active" }),
      row({ sid: "other-sid", ideaId: IDEA_A, status: "active" }),
    ];
    // Only one sid can ever be `wasOpenInThisTab` (sessionStorage holds a
    // single last-sid) — the dock passes its OWN tracked sessionIds to cover
    // the rest.
    const sections = deriveChooserSections(rows, IDEA_A, NOW, "own-sid-1");
    const others = liveSessionsElsewhereOnThisBoard(sections, new Set(["own-sid-1", "own-sid-2"]));
    expect(others.map((r) => r.sid)).toEqual(["other-sid"]);
  });

  // Multi-terminal reload restore (Nick's field report 2026-08-22): with the
  // full tabSids array badging every own session, two own dock tabs stop
  // being miscounted as "open in another tab" even before ownSessionIds
  // catches up (e.g. mid-restore after a reload).
  it("returns nothing when every live-here row is in this tab's own tabSids array", () => {
    const rows = [
      row({ sid: "own-sid-1", ideaId: IDEA_A, status: "active" }),
      row({ sid: "own-sid-2", ideaId: IDEA_A, status: "active" }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW, ["own-sid-1", "own-sid-2"]);
    expect(liveSessionsElsewhereOnThisBoard(sections)).toEqual([]);
  });
});

// Card 0301fe8e (Nick, 2026-08-25): the SAME claude conversation resumed
// twice at once — two `claude --resume <id>` processes fighting over one
// transcript. Recent must drop a row whose conversation is currently live,
// and the dock's Resume paths must be able to find that live session.
describe("live-conversation guard (card 0301fe8e)", () => {
  const CONV = "5a22fd93-0aad-4872-a28f-61c90ff7f25b";
  const OTHER_CONV = "709cbe62-b9a0-439d-a816-ed7c44d4d677";
  const endedAt = new Date(NOW - 60_000).toISOString();

  it("hides a Recent row whose conversation is running in a live session — on ANY board", () => {
    const rows = [
      row({ sid: "ended-resumed", status: "ended", cwd: "~/p", endedAt, claudeSessionId: CONV }),
      row({ sid: "live-elsewhere", ideaId: IDEA_B, status: "active", claudeSessionId: CONV }),
      row({ sid: "ended-other", status: "ended", cwd: "~/p", endedAt, claudeSessionId: OTHER_CONV }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.recent.map((r) => r.sid)).toEqual(["ended-other"]);
    // The live row itself is untouched — it's the ONE place the conversation is now reachable.
    expect(sections.liveElsewhere.map((r) => r.sid)).toEqual(["live-elsewhere"]);
  });

  it("keeps a Recent row whose conversation is NOT live, and every id-less row (nothing to match on)", () => {
    const rows = [
      row({ sid: "live-unrelated", status: "active", claudeSessionId: OTHER_CONV }),
      row({ sid: "live-unannounced", status: "active", claudeSessionId: null }),
      row({ sid: "ended-tracked", status: "ended", cwd: "~/p", endedAt, claudeSessionId: CONV }),
      row({ sid: "ended-idless", status: "ended", cwd: "~/q", endedAt, claudeSessionId: null }),
    ];
    const recent = deriveChooserSections(rows, IDEA_A, NOW).recent.map((r) => r.sid);
    expect(recent).toEqual(["ended-tracked", "ended-idless"]);
  });

  it("findLiveSessionForConversation returns the live row on any board, never an ended one", () => {
    const rows = [
      row({ sid: "ended-same-conv", status: "ended", cwd: "~/p", endedAt, claudeSessionId: CONV }),
      row({ sid: "live-b", ideaId: IDEA_B, status: "active", claudeSessionId: CONV }),
    ];
    expect(findLiveSessionForConversation(rows, CONV)?.sid).toBe("live-b");
    expect(findLiveSessionForConversation(rows, OTHER_CONV)).toBeNull();
  });

  it("findLiveSessionForConversation never matches a null/undefined id, even against an unannounced live row", () => {
    const rows = [row({ sid: "live-unannounced", status: "active", claudeSessionId: null })];
    expect(findLiveSessionForConversation(rows, null)).toBeNull();
    expect(findLiveSessionForConversation(rows, undefined)).toBeNull();
    expect(findLiveSessionForConversation([], CONV)).toBeNull();
  });

  it("findLiveSessionForConversation excludes a stale self-match via excludeSid, falling back to another live row", () => {
    const rows = [
      // A tab's own just-ended session — still "active" in a stale snapshot.
      row({ sid: "self-sid", status: "active", claudeSessionId: CONV }),
      row({ sid: "other-live", ideaId: IDEA_B, status: "active", claudeSessionId: CONV }),
    ];
    expect(findLiveSessionForConversation(rows, CONV, "self-sid")?.sid).toBe("other-live");
  });

  it("findLiveSessionForConversation with excludeSid returns null when the excluded row is the only match", () => {
    const rows = [row({ sid: "self-sid", status: "active", claudeSessionId: CONV })];
    expect(findLiveSessionForConversation(rows, CONV, "self-sid")).toBeNull();
  });
});

// ── Codex support (implementation slice 2) ──────────────────────────────────

describe("rowAgent", () => {
  it("passes through the exact literal 'codex'", () => {
    expect(rowAgent("codex")).toBe("codex");
  });

  it("reads a missing/legacy value as Claude Code (design §4c/FR-5)", () => {
    expect(rowAgent(undefined)).toBe("claude");
    expect(rowAgent("claude")).toBe("claude");
  });
});

describe("deriveChooserSections — agent propagation", () => {
  it("carries each row's own agent through to every derived section", () => {
    const rows = [
      row({ sid: "live-codex", status: "active", agent: "codex" }),
      row({
        sid: "recent-claude",
        status: "ended",
        endedAt: new Date(NOW - 60_000).toISOString(),
        agent: "claude",
      }),
    ];
    const sections = deriveChooserSections(rows, IDEA_A, NOW);
    expect(sections.liveHere.find((r) => r.sid === "live-codex")?.agent).toBe("codex");
    expect(sections.recent.find((r) => r.sid === "recent-claude")?.agent).toBe("claude");
  });
});

describe("deriveChooserSections — per-agent recent rules (card 69f2535f)", () => {
  const ended = (minsAgo: number) => new Date(NOW - minsAgo * 60_000).toISOString();

  it("keeps one id-less row per folder PER AGENT: a newer Claude row no longer eats an older Codex row", () => {
    const rows = [
      row({ sid: "claude-new", status: "ended", endedAt: ended(1), cwd: "/p/a", agent: "claude" }),
      row({ sid: "codex-old", status: "ended", endedAt: ended(5), cwd: "/p/a", agent: "codex" }),
    ];
    const { recent } = deriveChooserSections(rows, IDEA_A, NOW);
    expect(recent.map((r) => r.sid)).toEqual(["claude-new", "codex-old"]);
  });

  it("still collapses two id-less Codex rows in one folder to the newer one", () => {
    const rows = [
      row({ sid: "codex-new", status: "ended", endedAt: ended(1), cwd: "/p/a", agent: "codex" }),
      row({ sid: "codex-old", status: "ended", endedAt: ended(5), cwd: "/p/a", agent: "codex" }),
    ];
    const { recent } = deriveChooserSections(rows, IDEA_A, NOW);
    expect(recent.map((r) => r.sid)).toEqual(["codex-new"]);
  });

  it("keeps both Codex rows in one folder once each has its own conversation id (card ea6519ad)", () => {
    const rows = [
      row({ sid: "codex-new", status: "ended", endedAt: ended(1), cwd: "/p/a", agent: "codex", claudeSessionId: "0199aaaa-0000-7000-8000-000000000001" }),
      row({ sid: "codex-old", status: "ended", endedAt: ended(5), cwd: "/p/a", agent: "codex", claudeSessionId: "0199aaaa-0000-7000-8000-000000000002" }),
    ];
    const { recent } = deriveChooserSections(rows, IDEA_A, NOW);
    expect(recent.map((r) => r.sid)).toEqual(["codex-new", "codex-old"]);
  });

  it("lists a Codex conversation once however often it was reopened, beside a different one in the same folder (cards 93f562ae, ea6519ad)", () => {
    const again = "0199aaaa-0000-7000-8000-000000000001";
    const rows = [
      row({ sid: "codex-reopened", status: "ended", endedAt: ended(1), cwd: "/p/a", agent: "codex", claudeSessionId: again }),
      row({ sid: "codex-first-run", status: "ended", endedAt: ended(2), cwd: "/p/a", agent: "codex", claudeSessionId: again }),
      row({ sid: "codex-other", status: "ended", endedAt: ended(3), cwd: "/p/a", agent: "codex", claudeSessionId: "0199aaaa-0000-7000-8000-000000000002" }),
    ];
    const { recent } = deriveChooserSections(rows, IDEA_A, NOW);
    expect(recent.map((r) => r.sid)).toEqual(["codex-reopened", "codex-other"]);
  });

  it("applies RECENT_MAX per agent so a burst of Claude rows cannot push out Codex", () => {
    const rows = [
      ...Array.from({ length: RECENT_MAX + 3 }, (_, i) =>
        row({
          sid: `claude-${i}`,
          status: "ended",
          endedAt: ended(i + 1),
          cwd: `/p/c${i}`,
          agent: "claude",
        }),
      ),
      row({ sid: "codex-old", status: "ended", endedAt: ended(100), cwd: "/p/x", agent: "codex" }),
    ];
    const { recent } = deriveChooserSections(rows, IDEA_A, NOW);
    expect(recent.filter((r) => rowAgent(r.agent) === "claude")).toHaveLength(RECENT_MAX);
    expect(recent.some((r) => r.sid === "codex-old")).toBe(true);
  });
});

describe("filterRecentByAgent", () => {
  const mk = (sid: string, agent?: "claude" | "codex"): ChooserRecentRow => ({
    sid,
    ideaId: IDEA_A,
    ideaTitle: null,
    taskId: null,
    taskTitle: null,
    createdAt: new Date(NOW - 120_000).toISOString(),
    cwd: "/p",
    machineLabel: null,
    claudeSessionId: null,
    endedAt: new Date(NOW).toISOString(),
    displayName: null,
    agent,
  });
  const rows = [mk("c1", "claude"), mk("x1", "codex"), mk("u1"), mk("x2", "codex")];

  it("keeps only Codex rows for codex", () => {
    expect(filterRecentByAgent(rows, "codex").map((r) => r.sid)).toEqual(["x1", "x2"]);
  });
  it("treats rows with no agent as Claude Code", () => {
    expect(filterRecentByAgent(rows, "claude").map((r) => r.sid)).toEqual(["c1", "u1"]);
  });
  it("returns every row, same order, when no agent is given", () => {
    expect(filterRecentByAgent(rows, undefined)).toEqual(rows);
  });
});

describe("deriveChooserSections — Antigravity conversation ids (card 377f98b6)", () => {
  const agoIso = (min: number) => new Date(NOW - min * 60_000).toISOString();
  it("keeps every Antigravity row that has a conversation id, and one id-less row per folder", () => {
    const sections = deriveChooserSections(
      [
        row({ sid: "a1", status: "ended", endedAt: agoIso(1), cwd: "/p/a", agent: "antigravity", claudeSessionId: "11111111-1111-4111-8111-111111111111" }),
        row({ sid: "a2", status: "ended", endedAt: agoIso(2), cwd: "/p/a", agent: "antigravity", claudeSessionId: "22222222-2222-4222-8222-222222222222" }),
        row({ sid: "a3", status: "ended", endedAt: agoIso(3), cwd: "/p/a", agent: "antigravity", claudeSessionId: null }),
        row({ sid: "a4", status: "ended", endedAt: agoIso(4), cwd: "/p/a", agent: "antigravity", claudeSessionId: null }),
      ],
      IDEA_A,
      NOW,
    );
    expect(sections.recent.map((r) => r.sid)).toEqual(["a1", "a2", "a3"]);
  });
});

describe("filterRowsByAgent / hiddenLiveCountsByAgent (card ff010f12)", () => {
  const live = (sid: string, agent?: "claude" | "codex" | "antigravity") => ({ sid, agent });
  const rows = [live("a", "claude"), live("b", "codex"), live("c"), live("d", "antigravity")];

  it("filters any rows by agent; missing agent counts as Claude Code", () => {
    expect(filterRowsByAgent(rows, "claude").map((r) => r.sid)).toEqual(["a", "c"]);
    expect(filterRowsByAgent(rows, "codex").map((r) => r.sid)).toEqual(["b"]);
  });
  it("returns the same array when no agent is given", () => {
    expect(filterRowsByAgent(rows, undefined)).toBe(rows);
  });
  it("counts hidden running sessions per other agent, here + elsewhere, in picker order", () => {
    const sec = {
      liveHere: [live("1", "antigravity"), live("2"), live("3", "codex")],
      liveElsewhere: [live("4", "claude"), live("5", "codex")],
    } as unknown as Pick<ChooserSections, "liveHere" | "liveElsewhere">;
    expect(hiddenLiveCountsByAgent(sec, "antigravity")).toEqual([
      { agent: "claude", count: 2 },
      { agent: "codex", count: 2 },
    ]);
    expect(hiddenLiveCountsByAgent(sec, "claude")).toEqual([
      { agent: "codex", count: 2 },
      { agent: "antigravity", count: 1 },
    ]);
  });
  it("returns nothing when no agent is given or nothing is hidden", () => {
    const sec = { liveHere: [live("1", "codex")], liveElsewhere: [] } as unknown as Pick<ChooserSections, "liveHere" | "liveElsewhere">;
    expect(hiddenLiveCountsByAgent(sec, undefined)).toEqual([]);
    expect(hiddenLiveCountsByAgent(sec, "codex")).toEqual([]);
  });
});

// Card 93f562ae (Nick's field report, 2026-12-29): "Old sessions are not listed
// when I go back to a board, so I can't resume them." Shaped from the real rows
// behind that screenshot, with made-up boards and ids: a quiet board's three
// sessions, all inside the old 48 hours, lost every place to a busier board, and
// one of that board's conversations held two places because it had been resumed.
describe("finished sessions go missing from a board's list (card 93f562ae)", () => {
  const QUIET = "board-quiet";
  const BUSY = "board-busy";
  const THIRD = "board-third";
  const HOUR = 60 * 60_000;
  const DAY = 24 * HOUR;
  const conversation = (sid: string, ideaId: string, claudeSessionId: string, hoursAgo: number) =>
    row({
      sid,
      ideaId,
      claudeSessionId,
      status: "ended",
      cwd: `~/projects/${ideaId}`,
      endedAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
    });
  const sids = (rows: { sid: string }[]) => rows.map((r) => r.sid);

  const reported = [
    row({ sid: "live-third", ideaId: THIRD, claudeSessionId: "third-live", cwd: "~/projects/board-third" }),
    conversation("third-before-resume", THIRD, "third-live", 2.8),
    conversation("busy-1-resumed", BUSY, "busy-convo-1", 0.2),
    conversation("busy-2", BUSY, "busy-convo-2", 2.8),
    conversation("busy-3", BUSY, "busy-convo-3", 2.9),
    conversation("busy-4", BUSY, "busy-convo-4", 2.9),
    conversation("busy-5", BUSY, "busy-convo-5", 3),
    conversation("third-1", THIRD, "third-convo-1", 6.6),
    conversation("busy-1-first", BUSY, "busy-convo-1", 24.8),
    conversation("busy-6", BUSY, "busy-convo-6", 27.2),
    conversation("busy-7", BUSY, "busy-convo-7", 28.2),
    conversation("third-2", THIRD, "third-convo-2", 28.5),
    conversation("busy-8", BUSY, "busy-convo-8", 29.2),
    conversation("quiet-1", QUIET, "quiet-convo-1", 31),
    conversation("quiet-2", QUIET, "quiet-convo-2", 43),
    conversation("quiet-3", QUIET, "quiet-convo-3", 43.1),
  ];

  it("lists the quiet board's own sessions however busy the other boards are", () => {
    const { recentHere } = deriveChooserSections(reported, QUIET, NOW);
    expect(sids(recentHere)).toEqual(["quiet-1", "quiet-2", "quiet-3"]);
  });

  it("lists a conversation that was resumed several times once, as its newest finished session", () => {
    const { recentHere } = deriveChooserSections(reported, BUSY, NOW);
    expect(recentHere.filter((r) => r.claudeSessionId === "busy-convo-1").map((r) => r.sid)).toEqual(["busy-1-resumed"]);
  });

  it("says in the headings the same number of days it keeps", () => {
    expect(RECENT_WINDOW_LABEL).toBe(`${RECENT_WINDOW_MS / DAY} days`);
  });

  it("still lists a session that finished 13 days ago, and drops one past 14 days", () => {
    const rows = [
      conversation("13-days", QUIET, "a", (13 * DAY) / HOUR),
      conversation("15-days", QUIET, "b", (15 * DAY) / HOUR),
    ];
    expect(sids(deriveChooserSections(rows, QUIET, NOW).recentHere)).toEqual(["13-days"]);
  });

  it("drops the older sessions of a conversation even when its newest one is on another board", () => {
    const rows = [conversation("moved", BUSY, "same", 1), conversation("before", QUIET, "same", 5)];
    const { recent, recentHere } = deriveChooserSections(rows, QUIET, NOW);
    expect(sids(recent)).toEqual(["moved"]);
    expect(recentHere).toEqual([]);
  });

  // 1 Jan 2027: Resume on an ended Antigravity tab opened Claude Code with the
  // Antigravity conversation's id, leaving a row that could never be resumed.
  it("lists a conversation under the program that first ran it, not one that failed to open it", () => {
    const wrong = { ...conversation("wrong", QUIET, "same", 1), createdAt: new Date(NOW - HOUR).toISOString(), agent: "claude" as const };
    const real = { ...conversation("real", QUIET, "same", 2), createdAt: new Date(NOW - 26 * HOUR).toISOString(), agent: "antigravity" as const };
    for (const rows of [[wrong, real], [real, wrong]]) {
      const sections = deriveChooserSections(rows, QUIET, NOW);
      expect(sections.recentHere.map((r) => [r.sid, r.agent])).toEqual([["real", "antigravity"]]);
      expect(findRecentRowToResume(sections, rows, "wrong")?.sid).toBe("real");
    }
  });

  it("keeps the newest session WITH a folder, so a folderless one can't hide the conversation", () => {
    const rows = [
      { ...conversation("no-folder", QUIET, "a", 1), cwd: null },
      conversation("between", QUIET, "b", 2),
      conversation("with-folder", QUIET, "a", 3),
    ];
    // Still newest-ended first: the kept row sorts by its own end time.
    expect(sids(visibleRecentRows(deriveChooserSections(rows, QUIET, NOW).recentHere))).toEqual(["between", "with-folder"]);
  });

  it("carries the card and the name over from an older session of the same conversation", () => {
    const rows = [
      conversation("resumed", QUIET, "a", 1),
      { ...conversation("first", QUIET, "a", 5), taskId: "task-1", taskTitle: "Fix login", displayName: "Login work" },
    ];
    const sections = deriveChooserSections(rows, QUIET, NOW);
    expect(sections.recentHere).toHaveLength(1);
    expect(sections.recentHere[0]).toMatchObject({
      sid: "resumed",
      taskId: "task-1",
      taskTitle: "Fix login",
      displayName: "Login work",
    });
    // Without it, launching that card would no longer offer its conversation.
    expect(findTaskSessionMatch(sections, "task-1", NOW)?.row.sid).toBe("resumed");
  });

  it("never carries a card over from another board", () => {
    const rows = [
      conversation("resumed", QUIET, "a", 1),
      { ...conversation("first", BUSY, "a", 5), taskId: "task-1", taskTitle: "Fix login", displayName: "Login work" },
    ];
    expect(deriveChooserSections(rows, QUIET, NOW).recentHere[0]).toMatchObject({ taskId: null, taskTitle: null, displayName: null });
  });

  it("does not let sessions with no folder, which are never shown, use up the board's places", () => {
    const rows = [
      ...Array.from({ length: RECENT_MAX }, (_, i) => ({ ...conversation(`hidden-${i}`, QUIET, `h${i}`, 1), cwd: null })),
      conversation("shown", QUIET, "s", 30),
    ];
    expect(sids(visibleRecentRows(deriveChooserSections(rows, QUIET, NOW).recentHere))).toEqual(["shown"]);
  });

  it("does not let an id-less session on another board stand in for this board's in the same folder", () => {
    const idless = (sid: string, ideaId: string, hoursAgo: number) => ({
      ...conversation(sid, ideaId, "", hoursAgo),
      claudeSessionId: null,
      cwd: "~/projects/shared",
    });
    const rows = [idless("busy", BUSY, 1), idless("quiet", QUIET, 5)];
    expect(sids(deriveChooserSections(rows, QUIET, NOW).recentHere)).toEqual(["quiet"]);
  });

  it("shows the newest RECENT_MAX from all other boards together, and counts only what is shown", () => {
    const many = (board: string, offset: number) =>
      Array.from({ length: RECENT_MAX }, (_, i) => conversation(`${board}-${i}`, board, `${board}-c${i}`, i + offset));
    const sections = deriveChooserSections([...many(BUSY, 1), ...many(THIRD, 1.5), ...many(QUIET, 50)], QUIET, NOW);
    expect(sections.recentHere).toHaveLength(RECENT_MAX);
    expect(sections.recentElsewhere).toHaveLength(RECENT_MAX);
    expect(sids(sections.recentElsewhere).slice(0, 3)).toEqual([`${BUSY}-0`, `${THIRD}-0`, `${BUSY}-1`]);
    expect(sections.recent).toHaveLength(RECENT_MAX * 3);
    expect(chooserHeaderCounts(sections).recent).toBe(RECENT_MAX * 2);
  });

  describe("findRecentRowToResume (?resume=<sid>)", () => {
    const find = (rows: ChooserRegistryRow[], sid: string) =>
      findRecentRowToResume(deriveChooserSections(rows, QUIET, NOW), rows, sid)?.sid ?? null;

    it("finds a listed session, whichever board it is on", () => {
      expect(find(reported, "quiet-2")).toBe("quiet-2");
      expect(find(reported, "busy-8")).toBe("busy-8");
    });
    it("finds the conversation's listed session when the link names an earlier one", () => {
      expect(find(reported, "busy-1-first")).toBe("busy-1-resumed");
    });
    it("does not swap to another board's session of the conversation", () => {
      const rows = [conversation("moved", BUSY, "same", 1), conversation("before", QUIET, "same", 5)];
      expect(find(rows, "before")).toBeNull();
    });
    it("finds nothing for a session that is not in the list at all", () => {
      expect(find(reported, "gone")).toBeNull();
    });
  });
});
