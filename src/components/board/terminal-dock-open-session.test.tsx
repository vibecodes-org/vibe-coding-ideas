// Card 1184: the session list said "was open in this tab" and offered
// Reconnect for a session that was open in the panel at that moment. The list
// only ever knew which sessions this tab had EVER held (sessionStorage), never
// which ones were open now, so every session you reconnected read as "was
// open", and pressing Reconnect again added a second tab that took the session
// off the first.
//
// terminal-dock.test.tsx stubs the chooser, so it cannot see this: the bug
// lives in what the dock tells the REAL chooser. This file keeps the chooser
// real and stubs only the terminal view (xterm and its socket).

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, act, waitFor, fireEvent, within } from "@testing-library/react";
import { useEffect } from "react";
import type { ChooserRegistryRow } from "@/lib/terminal/chooser-data";
import type { TerminalStatus } from "@/lib/terminal/connection";

const { mockRouterPush } = vi.hoisted(() => ({ mockRouterPush: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush }),
  usePathname: () => "/ideas/idea-1/board",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("./use-session-offers", () => ({
  useSessionOffers: () => ({ offers: new Map(), setStatus: vi.fn(async () => {}) }),
}));
vi.mock("./use-session-approvals", () => ({
  useSessionApprovals: () => ({ approvalsBySid: new Map(), setStatus: vi.fn(async () => {}) }),
}));
vi.mock("@/actions/launch-path", () => ({ listRecordedProjectPaths: vi.fn(async () => []) }));
vi.mock("./terminal-my-sessions-panel", () => ({
  TerminalMySessionsPanel: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// One reporter per mounted tab, so a test can put a tab in any status the real
// view would report. `popOut` is the view's own Pop out button.
type Report = (summary: { status: TerminalStatus; sessionId: string | null; errorKind?: string | null }) => void;
const { tabs } = vi.hoisted(() => ({
  tabs: new Map<string, { report: Report; popOut: () => void; attachSid: string | null; named: () => void }>(),
}));
vi.mock("./terminal-session-view", async () => {
  // The real hook remembers a sid the moment it attaches; so does this stub.
  const { rememberTabSid } = await import("@/lib/terminal/session-snapshot");
  return {
    TerminalSessionView: ({
      entry,
      isActive,
      onReportSummary,
      onPopOut,
      onRegisterActions,
      paneFocused,
      onSessionNamed,
    }: {
      entry: { key: string; attach?: { sessionId: string } | null };
      isActive?: boolean;
      onReportSummary: (key: string, summary: Record<string, unknown>) => void;
      onPopOut?: () => void;
      onRegisterActions: (key: string, actions: Record<string, unknown> | null) => void;
      paneFocused?: boolean;
      onSessionNamed?: () => void;
    }) => {
      tabs.set(entry.key, {
        attachSid: entry.attach?.sessionId ?? null,
        popOut: () => onPopOut?.(),
        named: () => onSessionNamed?.(),
        report: ({ status, sessionId, errorKind = null }) => {
          if (sessionId) rememberTabSid(sessionId);
          onReportSummary(entry.key, {
            status,
            sessionId,
            errorKind,
            launchPhase: "idle",
            platformSupported: true,
            paired: true,
            browserToken: `token-for-${entry.key}`,
            sessionKey: null,
            readOnly: false,
            autoAccept: false,
          });
        },
      });
      useEffect(() => {
        onRegisterActions(entry.key, { refreshView: vi.fn(), end: vi.fn(), serializeNow: vi.fn() });
        return () => {
          tabs.delete(entry.key);
          onRegisterActions(entry.key, null);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return (
        <div
          data-testid="session-view"
          data-key={entry.key}
          data-active={isActive ? "true" : "false"}
          data-pane={paneFocused === undefined ? "none" : paneFocused ? "typing" : "watching"}
        />
      );
    },
    dockStatusMeta: () => ({ label: "Terminal", Icon: () => null, className: "" }),
  };
});

import { TerminalDock } from "./terminal-dock";
import { requestBrowserLaunch } from "@/lib/terminal/launch-mode";

const TAKEOVER = "If this session is open somewhere else, reconnecting here takes it over.";

/** A row in the shape /api/terminal/session/list returns. */
function liveRow(sid: string, name: string, over: Partial<ChooserRegistryRow> = {}): ChooserRegistryRow {
  return {
    sid,
    ideaId: "idea-1",
    ideaTitle: "My Idea",
    taskId: null,
    taskTitle: null,
    machineLabel: null,
    cwd: "/Users/someone/projects/here",
    claudeSessionId: null,
    displayName: name,
    createdAt: new Date().toISOString(),
    status: "active",
    endedAt: null,
    ...over,
  };
}

const ALPHA = liveRow("sid-alpha", "Alpha");
const BETA = liveRow("sid-beta", "Beta");
// Never opened here: keeps the list worth showing when the others are open.
const SPARE = liveRow("sid-spare", "Spare");

function stubFetch(rows: ChooserRegistryRow[]) {
  const spy = vi.fn((url: string, init?: { body?: string }) => {
    if (url === "/api/terminal/session/list") {
      // Fresh objects each time, as a real response is.
      return Promise.resolve({ ok: true, json: async () => ({ sessions: rows.map((r) => ({ ...r })) }) });
    }
    if (url === "/api/terminal/session/reattach") {
      const { sid } = JSON.parse(init?.body ?? "{}") as { sid: string };
      return Promise.resolve({
        ok: true,
        json: async () => {
          const row = rows.find((r) => r.sid === sid);
          return {
            sessionId: sid,
            browserToken: `reattach-${sid}`,
            displayName: row?.displayName,
            autoName: row?.autoName,
            taskId: row?.taskId,
            taskTitle: row?.taskTitle,
            createdAt: row?.createdAt,
          };
        },
      });
    }
    return Promise.resolve({ ok: false, json: async () => ({}) });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}
const reattachCalls = (spy: ReturnType<typeof stubFetch>) =>
  spy.mock.calls.filter(([url]) => url === "/api/terminal/session/reattach").length;

/** The list's row for a session, found by its name. */
function rowFor(name: string): HTMLElement {
  const list = screen.getByTestId("terminal-session-chooser");
  const row = within(list).getByTitle(name).closest<HTMLElement>(".border-t");
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}
const views = () => screen.getAllByTestId("session-view");
const viewOf = (key: string) => views().find((v) => v.dataset.key === key)!;
const keyOf = (sid: string) => {
  const found = [...tabs.entries()].filter(([, t]) => t.attachSid === sid).map(([k]) => k);
  return found[found.length - 1];
};
const report = (key: string, status: TerminalStatus, sid: string | null, errorKind?: string) =>
  act(async () => tabs.get(key)!.report({ status, sessionId: sid, errorKind }));

async function openList() {
  act(() => requestBrowserLaunch());
  await screen.findByRole("dialog");
  await act(async () => {});
}
/** The list refreshes as it opens; the first focus is decided before that
 *  lands. Opening it a second time shows the settled state a person sees. */
async function openListAgain() {
  await openList();
  fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await openList();
}

/** Reconnect sessions through the real list, exactly as a person does. */
async function reconnect(...names: string[]) {
  for (const name of names) {
    if (!screen.queryByTestId("terminal-session-chooser")) await openList();
    const before = screen.queryAllByTestId("session-view").length;
    fireEvent.click(within(rowFor(name)).getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(views()).toHaveLength(before + 1));
    const sid = `sid-${name.toLowerCase()}`;
    await report(keyOf(sid), "connected", sid);
  }
}

async function renderDock(rows: ChooserRegistryRow[]) {
  const fetchSpy = stubFetch(rows);
  render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
  await screen.findByTestId("terminal-session-chooser");
  return fetchSpy;
}

function expectOffersReconnect(name: string) {
  const row = rowFor(name);
  expect(within(row).getByText("was open in this tab")).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
  expect(within(row).getByText(TAKEOVER)).toBeInTheDocument();
  expect(within(row).queryByText("open in this window")).not.toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: "Go to tab" })).not.toBeInTheDocument();
}

function expectOffersGoToTab(name: string) {
  const row = rowFor(name);
  expect(within(row).queryByText("was open in this tab")).not.toBeInTheDocument();
  expect(within(row).getByText("open in this window")).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: "Go to tab" })).toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: /reconnect/i })).not.toBeInTheDocument();
  expect(within(row).queryByText(TAKEOVER)).not.toBeInTheDocument();
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mockRouterPush.mockClear();
  window.sessionStorage.clear();
  window.localStorage.clear();
  tabs.clear();
});

describe("TerminalDock + the real session list: a session that is open right now (card 1184)", () => {
  it("reconnect a session, open the list: it says 'open in this window' and offers Go to tab", async () => {
    await renderDock([ALPHA, SPARE]);
    await reconnect("Alpha");
    await openList();
    expectOffersGoToTab("Alpha");
    // A session that is not open here is untouched.
    expect(within(rowFor("Spare")).getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
    expect(within(rowFor("Spare")).getByText(TAKEOVER)).toBeInTheDocument();
  });

  it("Go to tab switches to the tab you have: no reattach, no extra tab, list closed", async () => {
    const fetchSpy = await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha", "Beta");
    const alpha = keyOf("sid-alpha");
    expect(viewOf(alpha).dataset.active).toBe("false");
    const before = reattachCalls(fetchSpy);

    await openList();
    fireEvent.click(within(rowFor("Alpha")).getByRole("button", { name: "Go to tab" }));
    await act(async () => {});

    expect(viewOf(alpha).dataset.active).toBe("true");
    expect(views()).toHaveLength(2);
    expect(reattachCalls(fetchSpy)).toBe(before);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not put the first focus on an open session's button", async () => {
    await renderDock([ALPHA, SPARE]);
    await reconnect("Alpha");
    await openListAgain();
    expect(rowFor("Alpha")).not.toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByRole("button", { name: "Start new session" })).toHaveFocus();
  });

  it("gives the first focus to a session that was open here but is not now, past one that is", async () => {
    await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha", "Beta");
    await report(keyOf("sid-beta"), "error", "sid-beta", "duplicate");
    await openListAgain();
    expect(within(rowFor("Beta")).getByRole("button", { name: "Reconnect" })).toHaveFocus();
  });

  it.each([
    ["taken over in another window", "error", "duplicate"],
    ["dropped", "disconnected", undefined],
  ] as const)("a tab that is %s keeps 'was open in this tab' and Reconnect", async (_name, status, errorKind) => {
    await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha", "Beta");
    await report(keyOf("sid-alpha"), status, "sid-alpha", errorKind);
    await openList();
    expectOffersReconnect("Alpha");
    expectOffersGoToTab("Beta");
  });

  it("a tab whose session ended is not called open, even while the server still lists it as running", async () => {
    await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha", "Beta");
    await report(keyOf("sid-alpha"), "session-ended", "sid-alpha");
    await openList();
    const row = rowFor("Alpha");
    expect(within(row).queryByText("open in this window")).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Go to tab" })).not.toBeInTheDocument();
    expectOffersGoToTab("Beta");
  });

  it("goes to the working tab when a leftover 'Taken over' tab holds the same session", async () => {
    await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha");
    const leftover = keyOf("sid-alpha");
    await report(leftover, "error", "sid-alpha", "duplicate");
    await reconnect("Alpha");
    const working = keyOf("sid-alpha");
    expect(working).not.toBe(leftover);
    await reconnect("Beta");

    await openList();
    fireEvent.click(within(rowFor("Alpha")).getByRole("button", { name: "Go to tab" }));
    await act(async () => {});
    expect(viewOf(working).dataset.active).toBe("true");
    expect(viewOf(leftover).dataset.active).toBe("false");
    expect(views()).toHaveLength(3);
  });

  it("a popped-out session is open, whatever status its tab reports", async () => {
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    const fetchSpy = await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha", "Beta");
    const alpha = keyOf("sid-alpha");
    await act(async () => tabs.get(alpha)!.popOut());
    await report(alpha, "error", "sid-alpha", "duplicate");
    const before = reattachCalls(fetchSpy);

    await openList();
    expectOffersGoToTab("Alpha");
    fireEvent.click(within(rowFor("Alpha")).getByRole("button", { name: "Go to tab" }));
    await act(async () => {});
    expect(viewOf(alpha).dataset.active).toBe("true");
    expect(reattachCalls(fetchSpy)).toBe(before);
    expect(views()).toHaveLength(2);
  });

  it("in split view, moves typing to the session's own pane", async () => {
    await renderDock([ALPHA, BETA, SPARE]);
    await reconnect("Alpha", "Beta");
    fireEvent.click(screen.getByRole("button", { name: /^Split view/ }));
    await act(async () => {});
    const [watching] = views().filter((v) => v.dataset.pane === "watching");
    const name = watching.dataset.key === keyOf("sid-alpha") ? "Alpha" : "Beta";

    await openList();
    fireEvent.click(within(rowFor(name)).getByRole("button", { name: "Go to tab" }));
    await act(async () => {});
    expect(viewOf(watching.dataset.key!).dataset.pane).toBe("typing");
    expect(views().filter((v) => v.dataset.pane === "typing")).toHaveLength(1);
    expect(views()).toHaveLength(2);
  });

  it("in split view, a popped-out session opens the popped-out menu that can bring it back", async () => {
    vi.spyOn(window, "open").mockReturnValue({ opener: {} } as unknown as Window);
    const GAMMA = liveRow("sid-gamma", "Gamma");
    await renderDock([ALPHA, BETA, GAMMA, SPARE]);
    await reconnect("Alpha", "Beta", "Gamma");
    const alpha = keyOf("sid-alpha");
    await act(async () => tabs.get(alpha)!.popOut());
    fireEvent.click(screen.getByRole("button", { name: /^Split view/ }));
    await act(async () => {});
    expect(viewOf(alpha).dataset.pane).toBe("none");

    await openList();
    expectOffersGoToTab("Alpha");
    fireEvent.click(within(rowFor("Alpha")).getByRole("button", { name: "Go to tab" }));
    const menu = await screen.findByTestId("popped-out-menu");
    expect(within(menu).getByText("Alpha")).toBeInTheDocument();
    expect(views()).toHaveLength(3);
  });

  it("a session from another board that is open here goes to its tab instead of leaving the board", async () => {
    // The same dock follows you between boards, so on idea-2 Alpha's tab is
    // still open while its row belongs to "other boards".
    stubFetch([ALPHA, SPARE]);
    const { rerender } = render(<TerminalDock ideaId="idea-1" ideaTitle="My Idea" ideaGithubUrl={null} />);
    await screen.findByTestId("terminal-session-chooser");
    await reconnect("Alpha");
    rerender(<TerminalDock ideaId="idea-2" ideaTitle="Second" ideaGithubUrl={null} />);
    await openList();
    expectOffersGoToTab("Alpha");
    expect(within(rowFor("Spare")).getByRole("button", { name: "Open board & reconnect" })).toBeInTheDocument();
    fireEvent.click(within(rowFor("Alpha")).getByRole("button", { name: "Go to tab" }));
    await act(async () => {});
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(views()).toHaveLength(1);
  });
});

describe("TerminalDock: a session's own name (card e90cd22f)", () => {
  const tabStrip = () => screen.getAllByRole("tab").map((t) => t.textContent ?? "");
  const tabFor = (sid: string) => document.getElementById(`terminal-tab-${keyOf(sid)}`)!;
  const sessionNamesItself = (sid: string) => act(async () => tabs.get(keyOf(sid))!.named());

  it("an unnamed tab shows its start time, then the name, on the right tab and with the same terminal", async () => {
    const plain = liveRow("sid-alpha", "", { displayName: null });
    await renderDock([plain, BETA, SPARE]);
    fireEvent.click(within(screen.getByTestId("terminal-session-chooser")).getAllByRole("button", { name: "Reconnect" })[0]);
    await waitFor(() => expect(views()).toHaveLength(1));
    await report(keyOf("sid-alpha"), "connected", "sid-alpha");
    await reconnect("Beta");
    expect(tabFor("sid-alpha").textContent).toMatch(/Session · /);
    expect(tabStrip().join(" ")).not.toContain("alph");
    const terminal = viewOf(keyOf("sid-alpha"));

    plain.autoName = "List sharing";
    await sessionNamesItself("sid-alpha");
    await waitFor(() => expect(tabFor("sid-alpha")).toHaveTextContent("List sharing"));
    expect(tabFor("sid-beta")).toHaveTextContent("Beta");
    expect(viewOf(keyOf("sid-alpha"))).toBe(terminal);
    // Beta was on screen and still is: a name never moves you.
    expect(viewOf(keyOf("sid-beta")).dataset.active).toBe("true");
  });

  it("a typed name wins over the automatic one", async () => {
    const alpha = { ...ALPHA };
    await renderDock([alpha, SPARE]);
    await reconnect("Alpha");
    alpha.autoName = "List sharing";
    await sessionNamesItself("sid-alpha");
    expect(tabFor("sid-alpha")).toHaveTextContent("Alpha");
    expect(tabFor("sid-alpha")).not.toHaveTextContent("List sharing");
  });

  it("does not disturb a rename box that is open", async () => {
    const alpha = { ...ALPHA };
    await renderDock([alpha, SPARE]);
    await reconnect("Alpha");
    fireEvent.doubleClick(within(tabFor("sid-alpha")).getByText("Alpha"));
    const box = within(tabFor("sid-alpha")).getByRole("textbox");
    fireEvent.change(box, { target: { value: "Half typed" } });
    alpha.autoName = "List sharing";
    await sessionNamesItself("sid-alpha");
    expect(within(tabFor("sid-alpha")).getByRole("textbox")).toBe(box);
    expect(box).toHaveValue("Half typed");
  });

  it("says nothing when the names can't be read, and the next ordinary refresh puts it right", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const alpha = { ...ALPHA, displayName: null as string | null, autoName: "Alpha" };
      const fetchSpy = await renderDock([alpha, SPARE]);
      await reconnect("Alpha");
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();
      const working = fetchSpy.getMockImplementation()!;
      fetchSpy.mockImplementation(((url: string, init?: { body?: string }) =>
        url === "/api/terminal/session/list" ? Promise.resolve({ ok: false, status: 500, json: async () => ({}) }) : working(url, init)) as typeof working);
      alpha.autoName = "List sharing";
      await sessionNamesItself("sid-alpha");
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(toast.error).not.toHaveBeenCalled();
      expect(tabFor("sid-alpha")).toHaveTextContent("Alpha");
      fetchSpy.mockImplementation(working);
      await openList();
      await waitFor(() => expect(tabFor("sid-alpha")).toHaveTextContent("List sharing"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("after a reload the tab still knows its card, so launching that card goes to it instead of starting a second", async () => {
    const TASK = "11111111-1111-4111-8111-111111111111";
    const row = liveRow("sid-alpha", "", { displayName: null, taskId: TASK, taskTitle: "Add a print button" });
    const fetchSpy = await renderDock([row, BETA, SPARE]);
    fireEvent.click(within(rowFor("Add a print button")).getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(views()).toHaveLength(1));
    await report(keyOf("sid-alpha"), "connected", "sid-alpha");
    expect(tabFor("sid-alpha")).toHaveTextContent("Add a print button");
    await reconnect("Beta");
    const before = fetchSpy.mock.calls.length;

    act(() => requestBrowserLaunch({ taskId: TASK, taskTitle: "Add a print button" }));
    fireEvent.click(await screen.findByRole("button", { name: /start fresh/i }));
    await act(async () => {});
    expect(viewOf(keyOf("sid-alpha")).dataset.active).toBe("true");
    expect(views()).toHaveLength(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetchSpy.mock.calls.slice(before).filter(([url]) => url === "/api/terminal/session")).toEqual([]);
  });
});
