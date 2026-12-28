// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SearchResults } from "@/lib/global-search";
import { arriveFromElsewhere, pushes, renderAt } from "@/test/fake-address";
import { Navbar } from "./navbar";

vi.mock("next/navigation", async () => ({
  ...(await import("@/test/fake-address")).navigationMock,
  usePathname: () => "/ideas/idea-1/board",
}));
let user: { id: string } | null;
vi.mock("@/hooks/use-user", () => ({ useUser: () => ({ user, loading: false }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: null }) }) }) }),
  }),
}));
vi.mock("./notification-bell", () => ({ NotificationBell: () => null }));
vi.mock("./feedback-dialog", () => ({ FeedbackDialog: () => null }));
vi.mock("./board-switcher", () => ({ BoardSwitcher: () => null }));

const RESULTS: SearchResults = {
  boards: [{ ideaId: "idea-1", title: "Billing Portal" }],
  ideas: [{ ideaId: "idea-1", title: "Recipe Planner", inDescription: false }],
  cards: [
    { id: "c42", ideaId: "idea-1", title: "Billing page", number: 42, boardTitle: "Billing Portal", archived: false, inDescription: false },
    { id: "c7", ideaId: "idea-1", title: "Old billing", number: 7, boardTitle: "Billing Portal", archived: true, inDescription: false },
  ],
  moreCards: false,
};
vi.mock("@/lib/global-search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/global-search")>()),
  loadMyProjects: async () => [],
  searchEverything: async () => RESULTS,
}));

const SPOKEN = 'nav [role="status"]';

/** What the search controls and the screen reader line say. */
function sign() {
  const box = screen.getByText(/^(Search…|Opening.*)$/, { selector: "button span" });
  const controls = [box.closest("button")!, ...screen.getAllByRole("button", { name: "Search" })];
  expect(controls).toHaveLength(3);
  return {
    box: box.textContent,
    spinning: controls.map((c) => c.querySelector("svg")!.classList.contains("animate-spin")),
    glass: controls.map((c) => c.querySelector("svg.lucide-search") !== null),
    spoken: document.querySelector(SPOKEN)!.textContent,
  };
}
const IDLE = { box: "Search…", spinning: [false, false, false], glass: [true, true, true], spoken: "" };
const opening = (label: string) => ({
  box: label,
  spinning: [true, true, true],
  glass: [false, false, false],
  spoken: label,
});

const renderNavbar = () =>
  renderAt(
    "/",
    () => null,
    <TooltipProvider>
      <Navbar />
    </TooltipProvider>
  );

async function settle(ms = 0) {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
}

/** Awaited, because the waiting page may be tried again on any update. */
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const press = (key: string) =>
  act(async () => void fireEvent.keyDown(screen.getByRole("combobox"), { key }));

/** Opens search from the box and lists the results. */
async function search() {
  await click(screen.getByText(/^(Search…|Opening.*)$/, { selector: "button span" }));
  await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  await act(async () => void fireEvent.change(screen.getByRole("combobox"), { target: { value: "bill" } }));
  await settle(200);
}

async function choose(row: number) {
  await search();
  await click(screen.getAllByRole("option")[row]);
  await settle(300);
}

beforeEach(() => {
  user = { id: "me" };
  vi.useFakeTimers({ shouldAdvanceTime: true });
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the opening sign in the top bar", () => {
  it.each([
    ["a board", 0, "Opening…"],
    ["an idea", 1, "Opening…"],
    ["a card", 2, "Opening #42…"],
    ["an archived card", 3, "Opening #7…"],
    ["the public search", 4, "Opening…"],
  ])("shows for %s until the page arrives", async (_, row, label) => {
    renderNavbar();
    expect(sign()).toEqual(IDLE);
    await choose(row);
    expect(pushes).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sign()).toEqual(opening(label));
    // However long it takes: nothing but the page ends it.
    await settle(60_000);
    expect(sign()).toEqual(opening(label));
    await pushes[0].arrive();
    expect(sign()).toEqual(IDLE);
  });

  it("shows when a card is chosen with Enter", async () => {
    renderNavbar();
    await search();
    await press("ArrowDown");
    await press("ArrowDown");
    await press("Enter");
    expect(sign()).toEqual(opening("Opening #42…"));
  });

  it("follows the second of two, and clears when that one arrives", async () => {
    renderNavbar();
    await choose(2);
    await choose(3);
    expect(sign()).toEqual(opening("Opening #7…"));
    await pushes[1].arrive();
    expect(sign()).toEqual(IDLE);
  });

  it("clears when another link's page arrives first", async () => {
    renderNavbar();
    await choose(2);
    await arriveFromElsewhere("/dashboard");
    expect(sign()).toEqual(IDLE);
  });

  it("still opens search while it is spinning, by click and by shortcut", async () => {
    renderNavbar();
    await choose(2);
    await click(screen.getAllByRole("button", { name: "Search" })[0]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await press("Escape");
    await settle(300);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => void fireEvent.keyDown(window, { key: "k", metaKey: true }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("is not in the signed-out bar", () => {
    user = null;
    renderNavbar();
    expect(document.querySelector(SPOKEN)).toBeNull();
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
  });
});
