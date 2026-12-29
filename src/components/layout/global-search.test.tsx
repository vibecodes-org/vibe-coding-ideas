// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SearchResults } from "@/lib/global-search";
import { GlobalSearch, GlobalSearchBox, GlobalSearchIconButton } from "./global-search";

const openResult = vi.fn();
let pathname = "/dashboard";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));
const logError = vi.fn();
vi.mock("@/lib/logger", () => ({ logger: { error: (...args: unknown[]) => logError(...args) } }));

const loadMyProjects = vi.fn();
const searchEverything = vi.fn();
vi.mock("@/lib/global-search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/global-search")>()),
  loadMyProjects: (...args: unknown[]) => loadMyProjects(...args),
  searchEverything: (...args: unknown[]) => searchEverything(...args),
}));

const EMPTY: SearchResults = { boards: [], ideas: [], cards: [], moreCards: false };
const card = (id: string, title: string, extra: Partial<SearchResults["cards"][number]> = {}) => ({
  id,
  ideaId: "idea-1",
  title,
  number: 7,
  boardTitle: "Recipe Planner",
  archived: false,
  inDescription: false,
  ...extra,
});

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider>
      <GlobalSearchBox onClick={() => setOpen(true)} />
      <GlobalSearchIconButton onClick={() => setOpen(true)} />
      <input aria-label="Some other field" />
      <GlobalSearch userId="me" open={open} onOpenChange={setOpen} onOpenResult={openResult} />
    </TooltipProvider>
  );
}

function pressShortcut(target: Element | Window = window) {
  fireEvent.keyDown(target, { key: "k", metaKey: true });
}

/** Lets the delayed dialog chunk and any settled promises through. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function openSearch() {
  render(<Harness />);
  pressShortcut();
  // The window's code is fetched on first open.
  await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  return screen.getByRole("combobox");
}

async function type(input: HTMLElement, value: string, wait = 200) {
  fireEvent.change(input, { target: { value } });
  await settle(wait);
}

const press = (key: string) => fireEvent.keyDown(screen.getByRole("combobox"), { key });
const text = () => screen.getByRole("dialog").textContent ?? "";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  pathname = "/dashboard";
  loadMyProjects.mockResolvedValue([]);
  searchEverything.mockResolvedValue(EMPTY);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("opening the search window", () => {
  it("opens on Cmd+K with the field focused and the opening hint", async () => {
    const input = await openSearch();
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("dialog", { name: "Search" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Search boards, ideas and cards" })).toBeTruthy();
    expect(text()).toContain("Find a board, idea or card");
    expect(searchEverything).not.toHaveBeenCalled();
  });

  it("does nothing while typing in another field", async () => {
    render(<Harness />);
    pressShortcut(screen.getByRole("textbox", { name: "Some other field" }));
    await settle(50);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["a dialog", { role: "dialog", "data-state": "open" }],
    ["a confirmation", { role: "alertdialog", "data-state": "open" }],
    ["the picture viewer", { role: "dialog", "aria-modal": "true" }],
  ])("does nothing while %s is open", async (_, attributes) => {
    render(<Harness />);
    const other = document.body.appendChild(document.createElement("div"));
    for (const [name, value] of Object.entries(attributes)) other.setAttribute(name, value);
    pressShortcut();
    await settle(50);
    expect(screen.queryByRole("combobox")).toBeNull();
    other.remove();
  });

  it("returns focus to the button on Escape and starts empty next time", async () => {
    render(<Harness />);
    const button = screen.getByRole("button", { name: "Search" });
    button.focus();
    fireEvent.click(button);
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    await type(screen.getByRole("combobox"), "bill");
    press("Escape");
    await settle(300);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    await settle(50);
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
    expect(text()).toContain("Find a board, idea or card");
  });
});

describe("Cmd+K in the in-app terminal", () => {
  /** What xterm gives the page: a hidden textarea that takes the typing. */
  function terminalInput() {
    const terminal = document.body.appendChild(document.createElement("textarea"));
    terminal.className = "xterm-helper-textarea";
    terminal.focus();
    return terminal;
  }
  afterEach(() => document.querySelectorAll(".xterm-helper-textarea").forEach((el) => el.remove()));

  it("opens the search with the field focused", async () => {
    render(<Harness />);
    pressShortcut(terminalInput());
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
  });

  it("takes the keyboard off the terminal before the window arrives, so typing cannot reach the session", () => {
    const onOpenChange = vi.fn();
    // A window that never comes: the longest possible wait.
    render(<GlobalSearch userId="me" open={false} onOpenChange={onOpenChange} onOpenResult={openResult} />);
    const terminal = terminalInput();
    pressShortcut(terminal);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(document.activeElement).not.toBe(terminal);
  });

  it.each([
    ["Escape", () => press("Escape")],
    [
      "a click outside",
      () => {
        const outside = document.querySelector('[data-slot="dialog-overlay"]')!;
        fireEvent.pointerDown(outside);
        fireEvent.click(outside);
      },
    ],
  ])("gives the keyboard back to the same terminal after %s", async (_, close) => {
    render(<Harness />);
    const other = terminalInput();
    const terminal = terminalInput();
    pressShortcut(terminal);
    // Held down or pressed again while the window is on its way.
    pressShortcut(document.activeElement!);
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    await settle(50);
    close();
    await settle(300);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(terminal);
    expect(document.activeElement).not.toBe(other);
  });

  it("gives the keyboard back at once, while the window is still fading out", async () => {
    // jsdom has no animations. Name one, so the closed window lingers as it does in a browser.
    const real = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const state = el.getAttribute("data-state");
      return Object.create(real(el, pseudo), { animationName: { value: state === "closed" ? "exit" : "enter" } });
    });
    const fading = () => document.querySelector('[role="dialog"][data-state="closed"]');

    try {
      render(<Harness />);
      const terminal = terminalInput();
      pressShortcut(terminal);
      await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
      await settle(50);
      press("Escape");
      await settle();
      expect(fading()).toBeTruthy();
      expect(document.activeElement).toBe(terminal);

      // A window on its way out would not take the typing, so the terminal keeps it.
      pressShortcut(terminal);
      await settle();
      expect(fading()).toBeTruthy();
      expect(document.activeElement).toBe(terminal);
    } finally {
      styles.mockRestore();
    }
  });

  it("keeps an Escape that is still held down away from the terminal, and lets the next one through", async () => {
    render(<Harness />);
    const terminal = terminalInput();
    const reached = vi.fn();
    terminal.addEventListener("keydown", reached);
    pressShortcut(terminal);
    reached.mockClear();
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    await settle(50);
    press("Escape");
    await settle(300);

    fireEvent.keyDown(terminal, { key: "Escape", repeat: true });
    fireEvent.keyDown(terminal, { key: "Escape", repeat: true });
    expect(reached).not.toHaveBeenCalled();

    fireEvent.keyDown(terminal, { key: "Escape" });
    fireEvent.keyDown(terminal, { key: "Escape", repeat: true });
    expect(reached).toHaveBeenCalledTimes(2);
  });

  it("does not pull the keyboard back to the terminal after a result is chosen", async () => {
    searchEverything.mockResolvedValue({ ...EMPTY, cards: [card("c1", "Pay bill")] });
    render(<Harness />);
    const terminal = terminalInput();
    pressShortcut(terminal);
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    await type(screen.getByRole("combobox"), "bill");
    press("Enter");
    await settle(300);
    expect(openResult).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(terminal);

    // And the next Cmd+K from the terminal still works.
    terminal.focus();
    pressShortcut(terminal);
    await settle(50);
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
  });

  it("goes back to where it was opened from next time, not to the terminal", async () => {
    render(<Harness />);
    pressShortcut(terminalInput());
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    press("Escape");
    await settle(300);

    const button = screen.getByRole("button", { name: "Search" });
    button.focus();
    fireEvent.click(button);
    await settle(50);
    press("Escape");
    await settle(300);
    expect(document.activeElement).toBe(button);
  });

  it("leaves the keyboard in the terminal when another window is open", async () => {
    render(<Harness />);
    const other = document.body.appendChild(document.createElement("div"));
    other.setAttribute("aria-modal", "true");
    const terminal = terminalInput();
    pressShortcut(terminal);
    await settle(50);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(terminal);
    other.remove();
  });

  it("leaves Ctrl+K to the terminal", async () => {
    render(<Harness />);
    const terminal = terminalInput();
    fireEvent.keyDown(terminal, { key: "k", ctrlKey: true });
    await settle(50);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(terminal);
  });
});

describe("searching", () => {
  it("waits for typing to stop, and loads my projects once per opening", async () => {
    const input = await openSearch();
    await type(input, "bi", 100);
    await type(input, "bil", 100);
    expect(searchEverything).not.toHaveBeenCalled();
    await settle(100);
    expect(searchEverything).toHaveBeenCalledTimes(1);
    await type(input, "bill");
    expect(searchEverything).toHaveBeenCalledTimes(2);
    expect(loadMyProjects).toHaveBeenCalledTimes(1);
  });

  it("passes the board I am on", async () => {
    pathname = "/ideas/idea-9/board";
    const input = await openSearch();
    await type(input, "#7");
    expect(searchEverything.mock.calls[0][1].currentIdeaId).toBe("idea-9");
  });

  it("shows bars on the first search only, then keeps the old results", async () => {
    searchEverything.mockResolvedValueOnce({ ...EMPTY, cards: [card("c1", "Billing page")] });
    searchEverything.mockReturnValue(new Promise(() => {}));
    const input = await openSearch();
    fireEvent.change(input, { target: { value: "bill" } });
    expect(screen.getByRole("status", { name: "Searching" })).toBeTruthy();
    await settle(200);
    expect(text()).toContain("Billing page");

    await type(input, "billing");
    expect(screen.queryByRole("status", { name: "Searching" })).toBeNull();
    expect(text()).toContain("Billing page");
  });

  it("ignores an older reply that arrives after a newer one", async () => {
    let answerOld: (value: SearchResults) => void = () => {};
    searchEverything.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)));
    searchEverything.mockResolvedValueOnce({ ...EMPTY, cards: [card("new", "Newer result")] });
    const input = await openSearch();
    await type(input, "old");
    await type(input, "new");
    expect(text()).toContain("Newer result");

    await act(async () => answerOld({ ...EMPTY, cards: [card("old", "Older result")] }));
    expect(text()).toContain("Newer result");
    expect(text()).not.toContain("Older result");
  });

  it("never opens a result that belongs to the previous text", async () => {
    searchEverything.mockResolvedValueOnce({ ...EMPTY, cards: [card("c1", "Billing page")] });
    searchEverything.mockReturnValue(new Promise(() => {}));
    const input = await openSearch();
    await type(input, "bill");
    fireEvent.change(input, { target: { value: "zebra" } });
    press("Enter");
    await settle(300);
    press("Enter");
    expect(openResult).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("says Nothing found, with the public search still offered", async () => {
    const input = await openSearch();
    await type(input, "zebra");
    expect(text()).toContain("Nothing found for “zebra”");
    expect(text()).toContain("Check the spelling or try fewer words.");
    expect(screen.getByRole("option", { name: "Search public ideas for “zebra”" })).toBeTruthy();
  });

  it("says so when no board has that card number, without the public search", async () => {
    const input = await openSearch();
    await type(input, "#999");
    expect(text()).toContain("None of your boards has a card with that number.");
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("says the search failed, never Nothing found, and tries again", async () => {
    searchEverything.mockRejectedValueOnce(new Error("boom"));
    searchEverything.mockResolvedValueOnce({ ...EMPTY, cards: [card("c1", "Billing page")] });
    const input = await openSearch();
    await type(input, "bill");
    expect(text()).toContain("Search didn’t work");
    expect(text()).not.toContain("Nothing found");
    expect(screen.queryByRole("option")).toBeNull();
    expect(logError).toHaveBeenCalledWith("Global search failed", { error: "boom" });

    const retry = screen.getByRole("button", { name: "Try again" });
    // The list's own Enter handling would swallow the button press.
    expect(fireEvent.keyDown(retry, { key: "Enter" })).toBe(true);
    fireEvent.click(retry);
    await settle(200);
    expect(text()).toContain("Billing page");
    expect(document.activeElement).toBe(input);
  });

  it("treats a failure to load my projects as a failed search, and retries the load", async () => {
    loadMyProjects.mockRejectedValueOnce(new Error("offline"));
    const input = await openSearch();
    await type(input, "bill");
    expect(text()).toContain("Search didn’t work");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle(200);
    expect(loadMyProjects).toHaveBeenCalledTimes(2);
    expect(text()).toContain("Nothing found");
  });
});

describe("results", () => {
  const results: SearchResults = {
    boards: [{ ideaId: "idea-1", title: "Billing Portal" }],
    ideas: [{ ideaId: "idea-1", title: "Recipe Planner", inDescription: true }],
    cards: [
      card("c1", "Billing page", { number: 42 }),
      card("c2", "Old billing test", { archived: true, inDescription: true }),
    ],
    moreCards: false,
  };

  beforeEach(() => searchEverything.mockResolvedValue(results));

  it("lists boards, ideas and cards with the first one highlighted", async () => {
    const input = await openSearch();
    await type(input, "bill");
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Billing Portal",
      "Recipe PlannerFound in the description",
      "#42Billing pageRecipe Planner",
      "#7Old billing testRecipe Planner · Found in the descriptionArchived",
      "Search public ideas for “bill”",
    ]);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    for (const name of ["Boards", "Ideas", "Cards"]) {
      expect(screen.getByRole("group", { name })).toBeTruthy();
    }
    expect(text()).not.toContain("Showing the first 20 cards");
  });

  it("says when only the first 20 cards are shown", async () => {
    searchEverything.mockResolvedValue({ ...results, moreCards: true });
    const input = await openSearch();
    await type(input, "bill");
    expect(text()).toContain("Showing the first 20 cards. Add a word to narrow it down.");
  });

  it("asks for the Board tab when a board is chosen, with a fresh address each time", async () => {
    const input = await openSearch();
    await type(input, "bill");
    vi.setSystemTime(5678);
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(openResult).toHaveBeenCalledWith("/ideas/idea-1/board?tab=board&open=5678", "Opening…");
  });

  it.each([
    [1, "/ideas/idea-1"],
    [4, "/ideas?view=all&visibility=public&q=bill"],
  ])("goes to the right page for row %i", async (row, href) => {
    const input = await openSearch();
    await type(input, "bill");
    fireEvent.click(screen.getAllByRole("option")[row]);
    expect(openResult).toHaveBeenCalledWith(href, "Opening…");
    await settle(300);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a card with the keyboard, with a fresh address each time", async () => {
    vi.setSystemTime(1234);
    const input = await openSearch();
    await type(input, "bill");
    press("ArrowDown");
    press("ArrowDown");
    vi.setSystemTime(5678);
    press("Enter");
    expect(openResult).toHaveBeenCalledWith("/ideas/idea-1/board?taskId=c1&open=5678", "Opening #42…");
  });

  it("keeps commas and brackets in the public search address", async () => {
    searchEverything.mockResolvedValue(EMPTY);
    const input = await openSearch();
    await type(input, "a, (b) & c");
    fireEvent.click(screen.getByRole("option"));
    expect(openResult).toHaveBeenCalledWith(
      `/ideas?view=all&visibility=public&q=${encodeURIComponent("a, (b) & c")}`,
      "Opening…"
    );
  });
});
