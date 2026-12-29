// Session entry chooser component tests (card cbe60db5, Option A) — render
// each section from a plain `ChooserSections` fixture (deriveChooserSections
// itself is covered by chooser-data.test.ts) and prove the click contract:
// Start new / Reconnect / Open board & reconnect / Resume's inline confirm.

import { afterEach, beforeEach } from "vitest";
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import { TerminalSessionChooser } from "./terminal-session-chooser";
import { deriveChooserSections, type ChooserSections } from "@/lib/terminal/chooser-data";
import { MINIMUM_RECOMMENDED_HELPER_VERSION } from "@/lib/terminal/helper-version";
import type { HelperStatus } from "@/lib/terminal/helper-row";
import { TERMINAL_HELPER_DOWNLOAD_URL } from "@/lib/terminal/platform";

afterEach(cleanup);

const EMPTY: ChooserSections = {
  liveHere: [],
  liveElsewhere: [],
  recent: [],
  recentHere: [],
  recentElsewhere: [],
};

function sections(overrides: Partial<ChooserSections>): ChooserSections {
  return { ...EMPTY, ...overrides };
}

describe("TerminalSessionChooser", () => {
  it("renders the Start new session button and fires onStartNew", () => {
    const onStartNew = vi.fn();
    render(
      <TerminalSessionChooser
        sections={EMPTY}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={onStartNew}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /start new session/i }));
    expect(onStartNew).toHaveBeenCalledOnce();
  });

  it("renders the model line under Start new session when supplied (task c4ca2d95)", () => {
    render(
      <TerminalSessionChooser
        sections={EMPTY}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
        modelLine="New sessions start on Opus · platform default."
      />,
    );
    expect(screen.getByText("New sessions start on Opus · platform default.")).toBeInTheDocument();
  });

  it("omits the model line entirely when not supplied — never a blank footnote", () => {
    render(
      <TerminalSessionChooser
        sections={EMPTY}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.queryByText(/New sessions/)).not.toBeInTheDocument();
  });

  it("shows the task-scoped Start label when a pendingTask is supplied", () => {
    render(
      <TerminalSessionChooser
        sections={EMPTY}
        pendingTask={{ taskId: "t1", taskTitle: "Fix login bug" }}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByText(/Start new session for this task — Fix login bug/)).toBeInTheDocument();
  });

  it("renders a 'Running now — this board' row and fires onReconnectHere", () => {
    const onReconnectHere = vi.fn();
    const row = {
      sid: "sid-here",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      machineLabel: "Nick's MacBook",
      cwd: "~/projects/vibecodes",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: false,
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ liveHere: [row] })}
        onReconnectHere={onReconnectHere}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByText("Running now — this board")).toBeInTheDocument();
    expect(screen.getByText(/If this session is open somewhere else/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(onReconnectHere).toHaveBeenCalledWith(row);
  });

  // Card e88fa754: the time came last on one shortened line, so a long folder
  // hid it ("ended 3…"), and it is all that tells same-titled sessions apart.
  // jsdom has no layout, so this pins what keeps the time readable: it comes
  // first, and nothing around it clips.
  describe("when a session started or ended (long folder path)", () => {
    const cwd = "/Users/sample/projects/a-very-long-example-folder/example-workspace/example-shop-front";
    const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();
    const base = {
      ideaId: "idea-1",
      ideaTitle: "Example board",
      taskId: "t1",
      taskTitle: "Example card with a long title that several sessions share",
      machineLabel: "Sample-MacBook-Pro.local",
      cwd,
      displayName: null,
    };
    const live = { ...base, sid: "sid-live", createdAt: hoursAgo(23), wasOpenInThisTab: false };
    const recent = { ...base, sid: "sid-recent", claudeSessionId: "convo", endedAt: hoursAgo(13 * 24 + 4) };

    it.each([
      ["running here", { liveHere: [live] }, "started 23h ago", `Sample-MacBook-Pro.local · ${cwd}`],
      ["running on another board", { liveElsewhere: [live] }, "started 23h ago", `Sample-MacBook-Pro.local · ${cwd}`],
      ["finished here", { recent: [recent], recentHere: [recent] }, "ended 13d 4h ago", cwd],
      ["finished on another board", { recent: [recent], recentElsewhere: [recent] }, "ended 13d 4h ago", cwd],
    ] as [string, Partial<ChooserSections>, string, string][])("%s: the time comes first and is never shortened", (_name, overrides, time, folder) => {
      render(
        <TerminalSessionChooser
          sections={sections(overrides)}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
        />,
      );
      const timeEl = screen.getByText(time); // an element holding the time alone
      const chooser = screen.getByTestId("terminal-session-chooser");
      for (let el: HTMLElement | null = timeEl; el && el !== chooser; el = el.parentElement) {
        expect(el.className).not.toMatch(/truncate|overflow-|text-ellipsis|line-clamp/);
      }
      expect(timeEl).toHaveClass("flex-none");
      // The line reads "<time> · <folder>", with the whole folder on hover.
      const line = screen.getByTitle(folder);
      expect(line).toHaveTextContent(`${time} · ${folder}`);
      expect(line).toContainElement(timeEl);
    });
  });

  it("renders a 'Running now — other boards' row and fires onOpenBoardAndReconnect", () => {
    const onOpenBoardAndReconnect = vi.fn();
    const row = {
      sid: "sid-elsewhere",
      ideaId: "idea-2",
      ideaTitle: "Helper Tools",
      taskId: null,
      taskTitle: null,
      machineLabel: null,
      cwd: "~/projects/helper",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: false,
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ liveElsewhere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={onOpenBoardAndReconnect}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Open board & reconnect/ }));
    expect(onOpenBoardAndReconnect).toHaveBeenCalledWith(row);
  });

  it("badges a 'was open in this tab' row", () => {
    const row = {
      sid: "sid-here",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      machineLabel: null,
      cwd: "~/projects/vibecodes",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: true,
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ liveHere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByText("was open in this tab")).toBeInTheDocument();
  });

  // Card 1184. The rows themselves are covered with the real dock in
  // terminal-dock-open-session.test.tsx; this is the task banner above them.
  it("the 'already running for this task' banner goes to the tab, unfocused, when that session is open here", () => {
    const row = {
      sid: "sid-task",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: "task-1",
      taskTitle: "Fix login",
      machineLabel: null,
      cwd: "~/projects/vibecodes",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: true,
      displayName: null,
    };
    const onGoToTab = vi.fn();
    const onReconnectHere = vi.fn();
    render(
      <TerminalSessionChooser
        sections={sections({ liveHere: [row] })}
        pendingTask={{ taskId: "task-1", taskTitle: "Fix login" }}
        openTabs={new Map([["sid-task", "tab-1"]])}
        onGoToTab={onGoToTab}
        onReconnectHere={onReconnectHere}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /start new session/i })).toHaveFocus();
    expect(screen.queryByRole("button", { name: /reconnect/i })).not.toBeInTheDocument();
    const [banner, rowButton] = screen.getAllByRole("button", { name: "Go to tab" });
    fireEvent.click(banner);
    fireEvent.click(rowButton);
    expect(onGoToTab.mock.calls).toEqual([["tab-1"], ["tab-1"]]);
    expect(onReconnectHere).not.toHaveBeenCalled();
  });

  it("shows the task dedupe badge + Reconnect-first when a live session matches pendingTask", () => {
    const onReconnectHere = vi.fn();
    const row = {
      sid: "sid-task",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: "t1",
      taskTitle: "Fix login bug",
      machineLabel: null,
      cwd: "~/projects/vibecodes",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: false,
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ liveHere: [row] })}
        pendingTask={{ taskId: "t1", taskTitle: "Fix login bug" }}
        onReconnectHere={onReconnectHere}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByText("already running for this task")).toBeInTheDocument();
    // Two Reconnect buttons render (dedupe banner + the row itself) — click the first.
    const reconnectButtons = screen.getAllByRole("button", { name: "Reconnect" });
    fireEvent.click(reconnectButtons[0]);
    expect(onReconnectHere).toHaveBeenCalledWith(row);
  });

  it("Recent row: clicking Resume opens the inline confirm, not the launch itself", () => {
    const onResume = vi.fn();
    const row = {
      sid: "sid-recent",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: "~/projects/vibecodes",
      machineLabel: "Nick's MacBook",
      claudeSessionId: null,
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={onResume}
        onStartNew={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(onResume).not.toHaveBeenCalled(); // confirm first, no launch yet
    expect(
      screen.getByText(/Starts a new terminal that picks up the most recent conversation in/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Starts a new terminal/)).not.toBeInTheDocument();
  });

  // Card cbe60db5 follow-up (Nick's field report, 2026-08-17): a null-cwd
  // Recent row used to render here with Resume omitted and a "Can't resume —
  // no folder recorded" note (bug 9fb9fced's fix, still true of the
  // underlying ChooserSections — see chooser-data.test.ts). Nick's explicit
  // ask this time: those rows are dead entries with nothing to click and
  // shouldn't appear in the human-visible list AT ALL — only the Resume
  // affordance was ever the problem, and now the whole row is gone from what
  // renders. The data itself is untouched (proven separately in
  // chooser-data.test.ts and entry-decision.test.ts) — this is purely about
  // what this component puts on screen.
  it("Recent row with no recorded cwd: the row itself is not rendered at all", () => {
    const onResume = vi.fn();
    const row = {
      sid: "sid-recent-no-cwd",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: null,
      machineLabel: "Nick's MacBook",
      claudeSessionId: null,
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={onResume}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.queryByText(/no recorded folder/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Can.t resume/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
    // No cwd-having rows either → the whole section is gone, header included.
    expect(screen.queryByText("Recent — this board (ended in the last 14 days)")).not.toBeInTheDocument();
  });

  it("Recent list: excludes a no-cwd row while still including one that DOES have a folder", () => {
    const noCwdRow = {
      sid: "sid-no-cwd",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: null,
      machineLabel: null,
      claudeSessionId: null,
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    const withCwdRow = {
      sid: "sid-with-cwd",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: "~/projects/vibecodes",
      machineLabel: null,
      claudeSessionId: null,
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [noCwdRow, withCwdRow] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    // Section renders (at least one visible row) and shows only the
    // cwd-having one.
    expect(screen.getByText("Recent — this board (ended in the last 14 days)")).toBeInTheDocument();
    expect(screen.getByText(/~\/projects\/vibecodes/)).toBeInTheDocument();
    expect(screen.queryByText(/no recorded folder/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Resume" })).toHaveLength(1);
  });

  // The section header's show/hide must key off the FILTERED count, not the
  // raw `sections.recent.length` — a Recent section made up entirely of
  // no-folder rows has nothing left to show, so the header disappears too,
  // not just the (already-empty) row list beneath it.
  it("Recent section header is hidden when every recent row is no-cwd, even though sections.recent is non-empty", () => {
    const row = {
      sid: "sid-no-cwd",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: null,
      machineLabel: null,
      claudeSessionId: null,
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.queryByText("Recent — this board (ended in the last 14 days)")).not.toBeInTheDocument();
  });

  it("Recent row with a tracked claudeSessionId: the confirm copy promises the EXACT conversation (rework 5)", () => {
    const onResume = vi.fn();
    const row = {
      sid: "sid-recent-exact",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: "~/projects/vibecodes",
      machineLabel: null,
      claudeSessionId: "99999999-8888-7777-6666-555555555555",
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={onResume}
        onStartNew={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(screen.getByText(/Continues this exact conversation in/)).toBeInTheDocument();
    expect(screen.queryByText(/most recent conversation/)).not.toBeInTheDocument();
  });

  it("Recent row: confirming Resume calls onResume with the row, and never shows the removed machine-warning line", () => {
    const onResume = vi.fn();
    const row = {
      sid: "sid-recent",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      cwd: "~/projects/vibecodes",
      machineLabel: null,
      claudeSessionId: null,
      createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [row] })}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={onResume}
        onStartNew={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(screen.queryByText(/The conversation lives on the machine that ran it/)).not.toBeInTheDocument();
    const confirmButtons = screen.getAllByRole("button", { name: "Resume" });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    expect(onResume).toHaveBeenCalledWith(row);
  });

  function liveRow(sid: string) {
    return {
      sid,
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      machineLabel: null,
      cwd: "~/projects/vibecodes",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: false,
      displayName: null,
    };
  }

  const recentRow = {
    sid: "sid-recent",
    ideaId: "idea-1",
    ideaTitle: "VibeCodes",
    taskId: null,
    taskTitle: null,
    cwd: "~/projects/vibecodes",
    machineLabel: null,
    claudeSessionId: null,
    createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
    displayName: null,
  };

  it("calls running and finished sessions by the name they gave themselves (card e90cd22f)", () => {
    render(
      <TerminalSessionChooser
        sections={sections({
          recentHere: [{ ...recentRow, autoName: "List sharing" }],
          liveHere: [{ ...liveRow("live-1"), autoName: "Empty cart fix" }],
        })}
        cap={5}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByText("List sharing")).toBeInTheDocument();
    expect(screen.getByText("Empty cart fix")).toBeInTheDocument();
  });

  it("Recent row: hides the limit line when comfortably under the session cap", () => {
    render(
      <TerminalSessionChooser
        sections={sections({ recentHere: [recentRow], liveHere: [liveRow("live-1")] })}
        cap={5}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(screen.queryByText(/You're using/)).not.toBeInTheDocument();
  });

  it("Recent row: shows the limit line when near the session cap", () => {
    render(
      <TerminalSessionChooser
        sections={sections({
          recentHere: [recentRow],
          liveHere: [liveRow("live-1"), liveRow("live-2")],
          liveElsewhere: [liveRow("live-3"), liveRow("live-4")],
        })}
        cap={5}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(screen.getByText("You're using 4 of your 5 terminals.")).toBeInTheDocument();
  });

  it("disables every action while busy", () => {
    const row = {
      sid: "sid-here",
      ideaId: "idea-1",
      ideaTitle: "VibeCodes",
      taskId: null,
      taskTitle: null,
      machineLabel: null,
      cwd: "~/projects/vibecodes",
      createdAt: new Date().toISOString(),
      wasOpenInThisTab: false,
      displayName: null,
    };
    render(
      <TerminalSessionChooser
        sections={sections({ liveHere: [row] })}
        busy
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /start new session/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeDisabled();
  });

  describe("helper-update nudge (card cbe60db5, rework 3)", () => {
    // The dock owns the actual `/api/terminal/helper/status` fetch and hands
    // the chooser its result as a prop (see terminal-dock.tsx) — this
    // component only renders off that prop, so these tests supply it
    // directly rather than mocking fetch.
    function helperStatus(overrides: Partial<HelperStatus> = {}): HelperStatus {
      return {
        connected: true,
        version: null,
        machineLabel: null,
        alwaysOn: false,
        stoppedUnexpectedly: false,
        lastEventAt: null,
        codexInstalled: null,
        claudeInstalled: null,
        ...overrides,
      };
    }

    function renderChooser(status: HelperStatus | null) {
      return render(
        <TerminalSessionChooser
          sections={EMPTY}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          helperStatus={status}
        />,
      );
    }

    it("shows the nudge, above the sections, when the last-known helper is older than the minimum", () => {
      renderChooser(helperStatus({ version: "0.3.0" }));
      expect(screen.getByText(/A newer terminal helper is available/)).toBeInTheDocument();
      // Regression (Nick's binding decision — "both buttons need to stop the
      // old version first"): this used to be a bare `<a href>` straight to
      // the download, no quiesce. It's now the same clickable button as the
      // My sessions panel's, driving the shared quiesce flow — see the
      // "helper update flow" describe block below.
      expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Update now" })).not.toBeInTheDocument();
    });

    it("hides the nudge when the last-known helper is already current", () => {
      renderChooser(helperStatus({ version: MINIMUM_RECOMMENDED_HELPER_VERSION }));
      expect(screen.queryByText(/A newer terminal helper is available/)).not.toBeInTheDocument();
    });

    it("hides the nudge when the last-known helper is newer than the minimum", () => {
      renderChooser(helperStatus({ version: "9.9.9" }));
      expect(screen.queryByText(/A newer terminal helper is available/)).not.toBeInTheDocument();
    });

    it("hides the nudge when no helper version has ever been recorded (fresh account)", () => {
      renderChooser(helperStatus({ version: null }));
      expect(screen.queryByText(/A newer terminal helper is available/)).not.toBeInTheDocument();
    });

    it("hides the nudge, silently, while the status is still loading or the fetch failed", () => {
      renderChooser(null);
      expect(screen.queryByText(/A newer terminal helper is available/)).not.toBeInTheDocument();
      // The chooser itself never errors out — its own content still renders.
      expect(screen.getByRole("button", { name: /start new session/i })).toBeInTheDocument();
    });

    it("dismissing the nudge (X) hides it", () => {
      renderChooser(helperStatus({ version: "0.1.0" }));
      expect(screen.getByText(/A newer terminal helper is available/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss helper update notice" }));
      expect(screen.queryByText(/A newer terminal helper is available/)).not.toBeInTheDocument();
    });
  });

  describe("helper update flow — 'Update now' quiesces before downloading (Nick's binding decision)", () => {
    // QA found the session chooser's "Update now" was a bare `<a href>`
    // straight to the download — no quiesce — while the My sessions panel's
    // version safely ended live sessions, sent `quiesce`, and waited for the
    // old helper to disconnect first. These prove the chooser now drives
    // the SAME shared flow (src/lib/terminal/use-helper-update-flow.ts),
    // including the "quiesce times out but the download still proceeds"
    // edge case.
    function helperStatus(overrides: Partial<HelperStatus> = {}): HelperStatus {
      return {
        connected: true,
        version: "0.1.0", // old enough that the nudge (and its button) render
        machineLabel: null,
        alwaysOn: false,
        stoppedUnexpectedly: false,
        lastEventAt: null,
        codexInstalled: null,
        claudeInstalled: null,
        ...overrides,
      };
    }

    let assignSpy: ReturnType<typeof vi.fn>;
    let originalLocation: Location;
    let fetchMock: ReturnType<typeof vi.fn>;
    let statusQueue: Array<{ connected: boolean }>;

    beforeEach(() => {
      // Card 6b2cb8ac: the update flow targets THIS Mac by name; this browser
      // has launched a session on "mac-a".
      window.localStorage.setItem("vc:term:machines", JSON.stringify(["mac-a"]));
      vi.useFakeTimers();
      originalLocation = window.location;
      assignSpy = vi.fn();
      // jsdom's `window.location.assign` isn't spy-able directly — swap in a
      // plain object carrying the real Location's properties plus a
      // spy-able `assign` (same idiom as launch-claude-code-button.test.tsx).
      Object.defineProperty(window, "location", {
        value: Object.assign(Object.create(Object.getPrototypeOf(originalLocation) as object), originalLocation, {
          assign: assignSpy,
        }),
        configurable: true,
        writable: true,
      });
      statusQueue = [];
      fetchMock = vi.fn((url: string) => {
        if (url.startsWith("/api/terminal/helper/status")) {
          const next = statusQueue.shift() ?? { connected: true };
          return Promise.resolve({ ok: true, json: async () => next } as Response);
        }
        return Promise.resolve({ ok: true, json: async () => ({}) } as Response);
      });
      vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
      Object.defineProperty(window, "location", { value: originalLocation, configurable: true, writable: true });
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("no live sessions: Update now skips the confirm, quiesces straight away (no end-all call), then downloads", async () => {
      statusQueue = [{ connected: false }];
      render(
        <TerminalSessionChooser
          sections={EMPTY}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          helperStatus={helperStatus()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      expect(screen.queryByText("Update the helper?")).not.toBeInTheDocument(); // no sessions -> no confirm

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(fetchMock).toHaveBeenCalledWith(
        "/api/terminal/helper/command",
        expect.objectContaining({ body: JSON.stringify({ cmd: "quiesce", machines: ["mac-a"] }) }),
      );
      expect(fetchMock).not.toHaveBeenCalledWith("/api/terminal/session/end", expect.anything());
      expect(assignSpy).toHaveBeenCalledWith(TERMINAL_HELPER_DOWNLOAD_URL);
    });

    it("live sessions: Update now confirms first, ends every session, then quiesces and downloads", async () => {
      statusQueue = [{ connected: false }];
      render(
        <TerminalSessionChooser
          sections={sections({ liveHere: [liveRow("live-1")], liveElsewhere: [liveRow("live-2")] })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          helperStatus={helperStatus()}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      expect(screen.getByText("Update the helper?")).toBeInTheDocument();
      expect(screen.getByText(/Your 2 running sessions on this Mac will end first/)).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled(); // nothing happens until confirmed

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "End sessions & update" }));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(fetchMock).toHaveBeenCalledWith(
        "/api/terminal/session/end",
        expect.objectContaining({ body: JSON.stringify({ all: true, machines: ["mac-a"], closeHelper: true }) }),
      );
      expect(assignSpy).toHaveBeenCalledWith(TERMINAL_HELPER_DOWNLOAD_URL);
    });

    it("quiesce-timeout: the poll never settles, but the chooser still downloads regardless — identical to the My sessions panel", async () => {
      // statusQueue stays empty -> every poll reports still-connected.
      const onHelperUpdateSettled = vi.fn();
      render(
        <TerminalSessionChooser
          sections={EMPTY}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          helperStatus={helperStatus()}
          onHelperUpdateSettled={onHelperUpdateSettled}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      for (let i = 0; i < 25 && assignSpy.mock.calls.length === 0; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
      }

      expect(assignSpy).toHaveBeenCalledWith(TERMINAL_HELPER_DOWNLOAD_URL);
      expect(screen.getByText(/The helper is taking a moment to close/)).toBeInTheDocument();
      expect(onHelperUpdateSettled).toHaveBeenCalledOnce();
    });
  });

  describe("rename (card 3bf262ac)", () => {
    it("hides the pencil on every row when no onRenameSession is supplied", () => {
      render(
        <TerminalSessionChooser
          sections={sections({ liveHere: [liveRow("live-1")], recentHere: [recentRow] })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
        />,
      );
      expect(screen.queryByRole("button", { name: /rename session/i })).not.toBeInTheDocument();
    });

    it("a LIVE row: renaming calls onRenameSession(sid, next) and shows the new name instantly (this component's own optimistic layer)", async () => {
      const onRenameSession = vi.fn().mockResolvedValue({ ok: true, displayName: "Auth spike" });
      render(
        <TerminalSessionChooser
          sections={sections({ liveHere: [liveRow("live-1")] })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          onRenameSession={onRenameSession}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /rename session/i }));
      const input = screen.getByRole("textbox", { name: "Session name" });
      fireEvent.change(input, { target: { value: "Auth spike" } });
      fireEvent.keyDown(input, { key: "Enter" });

      expect(screen.getByText("Auth spike")).toBeInTheDocument();
      expect(onRenameSession).toHaveBeenCalledWith("live-1", "Auth spike");
      await act(async () => {
        await Promise.resolve();
      });
    });

    // The headline case (Requirements §2's PATCH-gap fix, AC 2): renaming
    // matters MOST on an ended/Recent row — this is the exact row Nick
    // couldn't identify, and the old PATCH route would have silently
    // no-op'd this write.
    it("a RECENT (ended) row: renaming works exactly the same way as a live row", async () => {
      const onRenameSession = vi.fn().mockResolvedValue({ ok: true, displayName: "Stripe webhook spike" });
      render(
        <TerminalSessionChooser
          sections={sections({ recentHere: [recentRow] })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          onRenameSession={onRenameSession}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /rename session/i }));
      const input = screen.getByRole("textbox", { name: "Session name" });
      fireEvent.change(input, { target: { value: "Stripe webhook spike" } });
      fireEvent.keyDown(input, { key: "Enter" });

      expect(screen.getByText("Stripe webhook spike")).toBeInTheDocument();
      expect(onRenameSession).toHaveBeenCalledWith(recentRow.sid, "Stripe webhook spike");
      await act(async () => {
        await Promise.resolve();
      });
    });

    it("reverts the optimistic name when the persist call fails", async () => {
      const onRenameSession = vi.fn().mockResolvedValue({ ok: false });
      render(
        <TerminalSessionChooser
          sections={sections({ recentHere: [recentRow] })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          onRenameSession={onRenameSession}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /rename session/i }));
      const input = screen.getByRole("textbox", { name: "Session name" });
      fireEvent.change(input, { target: { value: "Stripe webhook spike" } });
      fireEvent.keyDown(input, { key: "Enter" });
      // Optimistic apply is synchronous — visible before the (failing) persist settles.
      expect(screen.getByText("Stripe webhook spike")).toBeInTheDocument();

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.queryByText("Stripe webhook spike")).not.toBeInTheDocument();
      // Reverted to the fallback (recentRow has no name of any kind): when it started.
      expect(screen.getByText(/^Session · /)).toBeInTheDocument();
      expect(screen.queryByText(/sid-/)).not.toBeInTheDocument();
    });

    it("Resume hides on a Recent row while it is being renamed", () => {
      render(
        <TerminalSessionChooser
          sections={sections({ recentHere: [recentRow] })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
          onRenameSession={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /rename session/i }));
      expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
    });
  });

  // Terminal chooser board split (this card): board affiliation is the
  // PRIMARY sort, liveness secondary — the four sections must render in the
  // order live-here, recent-here, live-elsewhere, recent-elsewhere, and an
  // empty section (zero rows) must render neither a heading nor a placeholder,
  // same as the existing live sections already behaved.
  describe("board-split section order (this card)", () => {
    it("renders all four sections in order: live-here, recent-here, live-elsewhere, recent-elsewhere", () => {
      render(
        <TerminalSessionChooser
          sections={sections({
            liveHere: [liveRow("live-here-1")],
            recentHere: [{ ...recentRow, sid: "recent-here-1" }],
            liveElsewhere: [liveRow("live-elsewhere-1")],
            recentElsewhere: [{ ...recentRow, sid: "recent-elsewhere-1" }],
          })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
        />,
      );
      const headings = screen.getAllByText(/^Running now|^Recent —/);
      expect(headings.map((h) => h.textContent)).toEqual([
        "Running now — this board",
        "Recent — this board (ended in the last 14 days)",
        "Running now — other boards",
        "Recent — other boards (ended in the last 14 days)",
      ]);
    });

    it("renders no heading and no placeholder for an empty recent-elsewhere section", () => {
      render(
        <TerminalSessionChooser
          sections={sections({
            liveHere: [liveRow("live-here-1")],
            recentHere: [{ ...recentRow, sid: "recent-here-1" }],
          })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
        />,
      );
      expect(screen.queryByText("Running now — other boards")).not.toBeInTheDocument();
      expect(screen.queryByText(/Recent — other boards/)).not.toBeInTheDocument();
    });

    it("renders no heading for an empty recent-here section even when recent-elsewhere has rows", () => {
      render(
        <TerminalSessionChooser
          sections={sections({
            recentElsewhere: [{ ...recentRow, sid: "recent-elsewhere-1" }],
          })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
        />,
      );
      expect(screen.queryByText(/Recent — this board/)).not.toBeInTheDocument();
      expect(screen.getByText("Recent — other boards (ended in the last 14 days)")).toBeInTheDocument();
    });

    // Card 93f562ae: the other boards share one set of places, so say when some are left out.
    it("says so when other boards have more finished sessions than it shows, and not when they don't", () => {
      const shown = [{ ...recentRow, sid: "recent-elsewhere-1" }];
      const chooser = (recent: ChooserSections["recent"]) => (
        <TerminalSessionChooser
          sections={sections({ recent, recentElsewhere: shown })}
          onReconnectHere={vi.fn()}
          onOpenBoardAndReconnect={vi.fn()}
          onResume={vi.fn()}
          onStartNew={vi.fn()}
        />
      );
      const { rerender } = render(chooser([...shown, { ...recentRow, sid: "left-out" }]));
      expect(screen.getByText("Showing the newest 1 from other boards. Open a board to see its own list.")).toBeInTheDocument();
      rerender(chooser(shown));
      expect(screen.queryByText(/Showing the newest/)).not.toBeInTheDocument();
      // A session with no folder is never shown anywhere, so it isn't "left out".
      rerender(chooser([...shown, { ...recentRow, sid: "no-folder", cwd: null }]));
      expect(screen.queryByText(/Showing the newest/)).not.toBeInTheDocument();
    });
  });
});

describe("TerminalSessionChooser — Remote Control label (task 5c8969cc)", () => {
  function renderChooser(props: { remoteControlChip?: string | null; remoteControlReminder?: string | null }) {
    return render(
      <TerminalSessionChooser
        sections={EMPTY}
        onReconnectHere={vi.fn()}
        onOpenBoardAndReconnect={vi.fn()}
        onResume={vi.fn()}
        onStartNew={vi.fn()}
        modelLine="New sessions start on Opus 5.5 · your setting."
        autoAcceptChip="⚡ auto mode on"
        {...props}
      />,
    );
  }

  it("renders '· 📱 remote control on' in violet straight after the auto chip", () => {
    renderChooser({ remoteControlChip: "📱 remote control on" });
    const rc = screen.getByText("· 📱 remote control on");
    const auto = screen.getByText("· ⚡ auto mode on");
    expect(rc).toHaveClass("ml-1", "whitespace-nowrap", "font-semibold", "text-violet-400");
    expect(auto.nextElementSibling).toBe(rc);
  });

  it("renders nothing when null", () => {
    renderChooser({ remoteControlChip: null });
    expect(screen.queryByText(/remote control on/)).not.toBeInTheDocument();
  });

  it("renders the reminder only when given", () => {
    const reminder = "Only a fresh session starts with Remote Control — resuming doesn't turn it on.";
    const { unmount } = renderChooser({ remoteControlChip: "📱 remote control on" });
    expect(screen.queryByText(reminder)).not.toBeInTheDocument();
    unmount();
    renderChooser({ remoteControlChip: "📱 remote control on", remoteControlReminder: reminder });
    expect(screen.getByText(reminder)).toHaveClass("mt-1", "text-[11px]", "text-zinc-500");
  });
});

describe("TerminalSessionChooser — Recent rows follow the agent picker (card 69f2535f)", () => {
  const recentRow = (sid: string, title: string, agent?: "claude" | "codex") => ({
    sid,
    ideaId: "idea-1",
    ideaTitle: "VibeCodes",
    taskId: null,
    taskTitle: title,
    cwd: "~/projects/vibecodes",
    machineLabel: "Mac",
    claudeSessionId: null,
    createdAt: "2026-07-20T08:00:00.000Z", endedAt: new Date().toISOString(),
    displayName: null,
    agent,
  });
  const liveRow = (sid: string, title: string, agent: "claude" | "codex") => ({
    sid,
    ideaId: "idea-1",
    ideaTitle: "VibeCodes",
    taskId: null,
    taskTitle: title,
    machineLabel: "Mac",
    cwd: "~/projects/vibecodes",
    createdAt: new Date().toISOString(),
    wasOpenInThisTab: false,
    displayName: null,
    agent,
  });
  const mixed = sections({
    liveHere: [liveRow("l1", "Live claude job", "claude"), liveRow("l2", "Live codex job", "codex")],
    recentHere: [recentRow("r1", "Recent claude here", "claude"), recentRow("r2", "Recent codex here", "codex")],
    recentElsewhere: [
      { ...recentRow("r3", "Recent claude away"), ideaId: "idea-2" },
      { ...recentRow("r4", "Recent codex away", "codex"), ideaId: "idea-2" },
    ],
  });
  const props = {
    onReconnectHere: vi.fn(),
    onOpenBoardAndReconnect: vi.fn(),
    onResume: vi.fn(),
    onStartNew: vi.fn(),
  };

  it("shows only the picked agent's Recent AND Running now rows in both sections", () => {
    const { rerender } = render(
      <TerminalSessionChooser sections={mixed} {...props} agent="codex" onAgentChange={vi.fn()} />,
    );
    expect(screen.getByText("Recent codex here")).toBeInTheDocument();
    expect(screen.getByText("Recent codex away")).toBeInTheDocument();
    expect(screen.queryByText("Recent claude here")).not.toBeInTheDocument();
    expect(screen.queryByText("Recent claude away")).not.toBeInTheDocument();
    expect(screen.queryByText("Live claude job")).not.toBeInTheDocument();
    expect(screen.getByText("Live codex job")).toBeInTheDocument();

    rerender(<TerminalSessionChooser sections={mixed} {...props} agent="claude" onAgentChange={vi.fn()} />);
    expect(screen.getByText("Recent claude here")).toBeInTheDocument();
    expect(screen.queryByText("Recent codex here")).not.toBeInTheDocument();
    expect(screen.getByText("Live claude job")).toBeInTheDocument();
    expect(screen.queryByText("Live codex job")).not.toBeInTheDocument();
  });

  describe("hidden running sessions (card ff010f12)", () => {
    const live = (sid: string, title: string, agent?: "claude" | "codex" | "antigravity", extra = {}) => ({
      ...liveRow(sid, title, "claude"),
      agent,
      ...extra,
    });
    const elsewhere = (sid: string, title: string, agent?: "claude" | "codex" | "antigravity") => ({
      ...live(sid, title, agent),
      ideaId: "idea-2",
    });
    const three = sections({
      liveHere: [live("h1", "Claude here")],
      liveElsewhere: [elsewhere("e1", "Claude away 1"), elsewhere("e2", "Claude away 2", undefined)],
    });

    it("A1/A2/A4: hides Claude rows under Codex, shows one note, link switches back", () => {
      const onAgentChange = vi.fn();
      const { rerender } = render(
        <TerminalSessionChooser sections={three} {...props} agent="codex" onAgentChange={onAgentChange} />,
      );
      expect(screen.queryByText(/^Running now/)).not.toBeInTheDocument();
      const note = screen.getByTestId("hidden-running-note");
      expect(note.textContent).toBe("3 Claude Code sessions running — switch to Claude Code to see them.");
      fireEvent.click(within(note).getByRole("button", { name: "switch to Claude Code" }));
      expect(onAgentChange).toHaveBeenCalledTimes(1);
      expect(onAgentChange).toHaveBeenCalledWith("claude");
      rerender(<TerminalSessionChooser sections={three} {...props} agent="claude" onAgentChange={onAgentChange} />);
      expect(screen.getByText("Claude here")).toBeInTheDocument();
      expect(screen.getByText("Claude away 1")).toBeInTheDocument();
      expect(screen.queryByTestId("hidden-running-note")).not.toBeInTheDocument();
    });

    it("A3: one line per hidden agent in picker order, singular for one", () => {
      const s = sections({
        liveHere: [live("a", "C1", "claude"), live("b", "X1", "codex"), live("c", "AG", "antigravity")],
        liveElsewhere: [elsewhere("d", "C2", "claude")],
      });
      render(<TerminalSessionChooser sections={s} {...props} agent="antigravity" onAgentChange={vi.fn()} />);
      const notes = screen.getAllByTestId("hidden-running-note").map((n) => n.textContent);
      expect(notes).toEqual([
        "2 Claude Code sessions running — switch to Claude Code to see them.",
        "1 Codex session running — switch to Codex to see it.",
      ]);
      expect(screen.getByText("AG")).toBeInTheDocument();
      expect(screen.queryByText("C1")).not.toBeInTheDocument();
    });

    it("A5: no picker wired shows every live row and no note", () => {
      render(<TerminalSessionChooser sections={three} {...props} />);
      expect(screen.getByText("Claude here")).toBeInTheDocument();
      expect(screen.getByText("Claude away 2")).toBeInTheDocument();
      expect(screen.queryByTestId("hidden-running-note")).not.toBeInTheDocument();
    });

    it("A6: a hidden was-open row does not take focus; Start does", () => {
      const s = sections({ liveHere: [live("h1", "Claude here", "claude", { wasOpenInThisTab: true })] });
      render(<TerminalSessionChooser sections={s} {...props} agent="codex" onAgentChange={vi.fn()} />);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /Start new session/ }));
    });

    it("A7: a hidden here-row does not block focus on a visible was-open row elsewhere", () => {
      const s = sections({
        liveHere: [live("h1", "Claude here", "claude", { wasOpenInThisTab: true })],
        liveElsewhere: [elsewhere("e1", "Codex away", "codex")].map((r) => ({ ...r, wasOpenInThisTab: true })),
      });
      render(<TerminalSessionChooser sections={s} {...props} agent="codex" onAgentChange={vi.fn()} />);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open board & reconnect" }));
    });

    it("A8: the task strip still shows a hidden agent's session, with its agent chip", () => {
      const s = sections({ liveHere: [live("h1", "Fix login bug", "claude", { taskId: "t1" })] });
      render(
        <TerminalSessionChooser
          sections={s}
          {...props}
          pendingTask={{ taskId: "t1", taskTitle: "Fix login bug" }}
          agent="codex"
          onAgentChange={vi.fn()}
        />,
      );
      const strip = screen.getByText("already running for this task").parentElement as HTMLElement;
      expect(within(strip).getByText("Claude Code")).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "Reconnect" }).length).toBeGreaterThan(0);
    });
  });

  it("shows every Recent row when no agent picker is wired", () => {
    render(<TerminalSessionChooser sections={mixed} {...props} />);
    for (const t of ["Recent claude here", "Recent codex here", "Recent claude away", "Recent codex away"]) {
      expect(screen.getByText(t)).toBeInTheDocument();
    }
  });

  it("labels every Recent row with its agent chip (no agent counts as Claude Code)", () => {
    render(<TerminalSessionChooser sections={mixed} {...props} />);
    const rowOf = (title: string) => screen.getByText(title).closest("div.border-t") as HTMLElement;
    expect(within(rowOf("Recent claude away")).getByText("Claude Code")).toBeInTheDocument();
    expect(within(rowOf("Recent codex here")).getByText("Codex")).toBeInTheDocument();
  });
});

describe("TerminalSessionChooser — Antigravity past sessions (card 377f98b6)", () => {
  it("lists ended Antigravity rows from the registry when the picker is on Antigravity", () => {
    const row = (sid: string, ended: string) => ({
      sid, ideaId: "idea-1", ideaTitle: "VibeCodes", taskId: null, taskTitle: null,
      machineLabel: "Mac", cwd: "/Users/x/p", claudeSessionId: null,
      createdAt: new Date(Date.now() - 3600_000).toISOString(), status: "ended" as const,
      endedAt: ended, displayName: null, agent: "antigravity" as const,
    });
    const derived = deriveChooserSections([row("aaaa1111", new Date(Date.now() - 600_000).toISOString())], "idea-1", Date.now(), null, ["Mac"]);
    render(
      <TerminalSessionChooser sections={derived} onReconnectHere={vi.fn()} onOpenBoardAndReconnect={vi.fn()} onResume={vi.fn()} onStartNew={vi.fn()} agent="antigravity" onAgentChange={vi.fn()} />,
    );
    expect(screen.getByText(/Recent — this board/)).toBeInTheDocument();
  });
});
