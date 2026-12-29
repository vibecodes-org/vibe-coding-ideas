import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";

vi.mock("next/navigation", async () => (await import("@/test/fake-address")).navigationMock);
vi.mock("./idea-card", () => ({ IdeaCard: () => null }));
vi.mock("@/actions/ideas", () => ({ updateFeedPreferences: vi.fn().mockResolvedValue(undefined) }));

import { updateFeedPreferences } from "@/actions/ideas";
import { IdeaFeed } from "./idea-feed";
import { arriveFromElsewhere, push, pushes, renderAt } from "@/test/fake-address";

function open(url: string) {
  renderAt(url, (params) => (
    <IdeaFeed
      ideas={[]}
      userVotes={[]}
      taskCounts={{}}
      currentSort={(params.get("sort") as "newest" | "popular" | "discussed") ?? "newest"}
      currentSearch={params.get("q") ?? ""}
      currentTag={params.get("tag") ?? ""}
      // As the page does: "all" is no status.
      currentStatus={params.get("status") === "all" ? "" : (params.get("status") ?? "")}
      currentView={(params.get("view") as "all" | "mine" | "collaborating") ?? "all"}
      publicOnly={params.get("visibility") === "public"}
      currentPage={1}
      totalPages={3}
      allTags={["web"]}
    />
  ));
}

const box = () => screen.getByPlaceholderText<HTMLInputElement>("Search ideas...");
const type = (value: string) => act(async () => void fireEvent.change(box(), { target: { value } }));
/** Long enough for the box to send what has been typed. */
const pause = () => act(() => vi.advanceTimersByTimeAsync(300));
/** Awaited: the push it starts waits for its reply. */
const clear = () => act(async () => void fireEvent.click(box().parentElement!.querySelector("button")!));

describe("IdeaFeed search box and the address", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([
    ["into an empty box", "/ideas", "/ideas?view=all&q=billing", "billing"],
    ["over an earlier search", "/ideas?q=garden", "/ideas?view=all&q=billing", "billing"],
    ["back to no search (Back, the Ideas link)", "/ideas?q=garden", "/ideas", ""],
  ])("takes a search from elsewhere %s and does not push back", async (_, from, to, shown) => {
    open(from);
    await arriveFromElsewhere(to);
    await pause();
    await pause();
    expect(box().value).toBe(shown);
    expect(push).not.toHaveBeenCalled();
  });

  it("drops a search still waiting to be sent when another one arrives", async () => {
    open("/ideas");
    await type("ab");
    await arriveFromElsewhere("/ideas?q=billing");
    await pause();
    expect(box().value).toBe("billing");
    expect(push).not.toHaveBeenCalled();
  });

  it("is not overwritten when its own earlier search lands after more typing", async () => {
    open("/ideas");
    await type("ab");
    await pause();
    await type("abc");
    await pushes[0].arrive();
    expect(box().value).toBe("abc");
    await pause();
    await pushes[1].arrive();
    expect(box().value).toBe("abc");
    expect(pushes.map((p) => p.url)).toEqual(["/ideas?q=ab", "/ideas?q=abc"]);
  });

  it("still takes a search from elsewhere that matches one typed and cleared before it landed", async () => {
    open("/ideas");
    await type("ab");
    await pause();
    await clear();
    await pushes[1].arrive();
    await arriveFromElsewhere("/ideas?q=ab");
    await pause();
    expect(box().value).toBe("ab");
    expect(pushes).toHaveLength(2);
  });
});

describe("IdeaFeed limited to public ideas", () => {
  const PUBLIC = "/ideas?view=all&visibility=public";
  const label = () => screen.queryByText("Public only");
  const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
  const button = (name: string) => screen.getByRole("button", { name });
  const visibility = (url: string) => new URLSearchParams(url.split("?")[1]).get("visibility");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(updateFeedPreferences).mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("says so last in the row of filters, and only when it is limited", async () => {
    open(`${PUBLIC}&q=billing&tag=web&status=open`);
    const row = screen.getByText("Showing results for:").parentElement!;
    expect(row.textContent).toBe('Showing results for:"billing"#webOpenPublic only');
    cleanup();
    open("/ideas?view=all&q=billing");
    expect(screen.getByText("Showing results for:")).toBeTruthy();
    expect(label()).toBeNull();
  });

  it("still says so with no search text, and its cross shows private ideas too", async () => {
    open(PUBLIC);
    await click(within(label()!).getByRole("button", { name: "Show private ideas too" }));
    await pushes[0].arrive();
    expect(pushes.map((p) => p.url)).toEqual(["/ideas?view=all"]);
    expect(label()).toBeNull();
    expect(screen.queryByText("Showing results for:")).toBeNull();
    expect(updateFeedPreferences).not.toHaveBeenCalled();
  });

  it("keeps the search when the cross is pressed", async () => {
    open(`${PUBLIC}&q=billing`);
    await click(button("Show private ideas too"));
    expect(pushes[0].url).toBe("/ideas?view=all&q=billing");
  });

  it("stays limited through typing, a tag and the next page", async () => {
    open(PUBLIC);
    await type("bill");
    await pause();
    await pushes[0].arrive();
    await click(screen.getByText("web"));
    await pushes[1].arrive();
    await click(button("Next"));
    expect(pushes.map((p) => p.url)).toEqual([
      `${PUBLIC}&q=bill`,
      `${PUBLIC}&q=bill&tag=web`,
      `${PUBLIC}&q=bill&tag=web&page=2`,
    ]);
  });

  it.each(["All Ideas", "My Ideas", "Collaborating"])("the %s tab ends the limit and never saves it", async (tab) => {
    open(`${PUBLIC}&q=billing`);
    await click(button(tab));
    expect(visibility(pushes[0].url)).toBeNull();
    expect(new URLSearchParams(pushes[0].url.split("?")[1]).get("q")).toBe("billing");
    expect(Object.keys(vi.mocked(updateFeedPreferences).mock.lastCall![0]).sort()).toEqual(["sort", "status", "view"]);
  });

  it("removing a status keeps the limit and never saves it", async () => {
    open(`${PUBLIC}&status=open`);
    await click(within(within(screen.getByText("Showing results for:").parentElement!).getByText("Open")).getByRole("button"));
    expect(pushes[0].url).toBe(`${PUBLIC}&status=all`);
    expect(JSON.stringify(vi.mocked(updateFeedPreferences).mock.lastCall)).not.toContain("visib");
  });

  it("offers Clear filters, not the first idea, when no public idea matches", async () => {
    open(PUBLIC);
    expect(screen.getByText("No ideas match your filters.")).toBeTruthy();
    expect(screen.queryByText("Share the first idea")).toBeNull();
    await click(button("Clear filters"));
    expect(visibility(pushes.at(-1)!.url)).toBeNull();
    expect(JSON.stringify(vi.mocked(updateFeedPreferences).mock.calls)).not.toContain("visib");
  });

  it("Clear filters stays cleared when the reply is slower than the search box's delay", async () => {
    open(`${PUBLIC}&q=garden&tag=web`);
    await click(button("Clear filters"));
    await pause();
    await pause();
    // One move: with two, a save straight after makes Next.js lose both.
    expect(pushes.map((p) => p.url)).toEqual(["/ideas?view=all&status=all"]);
    await pushes[0].arrive();
    await pause();
    expect(label()).toBeNull();
    expect(box().value).toBe("");
    expect(pushes).toHaveLength(1);
  });

  it("the empty Collaborating tab's Browse ideas button ends the limit too", async () => {
    open("/ideas?view=collaborating&visibility=public");
    await click(button("Browse ideas"));
    expect(pushes[0].url).toBe("/ideas?view=all");
  });
});

describe("IdeaFeed choices made in the address and saved", () => {
  const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
  const press = (name: string) => click(screen.getByRole("button", { name }));
  const label = (text: string) => within(screen.getByText("Showing results for:").parentElement!).getByText(text);
  const cross = (text: string) => click(label(text).closest<HTMLElement>("[data-slot=badge]")!.querySelector("button")!);
  /** The status picker comes first, then the sort. */
  const pick = async (picker: 0 | 1, option: string) => {
    await act(async () => void fireEvent.keyDown(screen.getAllByRole("combobox")[picker], { key: "Enter" }));
    await act(async () => void fireEvent.keyDown(screen.getByRole("option", { name: option }), { key: "Enter" }));
  };
  const asked = () => pushes.at(-1)!.url;
  const saved = () => vi.mocked(updateFeedPreferences).mock.lastCall?.[0];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(updateFeedPreferences).mockClear();
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  describe('"all" is named in the address, and saved by leaving it out', () => {
    const NOTHING_SAVED = { view: undefined, status: undefined, sort: "newest" };

    it.each([
      ["All Ideas", "/ideas", "/ideas?view=all", () => press("All Ideas")],
      ["All Ideas with filters on", "/ideas?view=mine&q=bill&tag=web", "/ideas?view=all&q=bill&tag=web", () => press("All Ideas")],
      ["Browse ideas", "/ideas?view=collaborating", "/ideas?view=all", () => press("Browse ideas")],
      ["All statuses", "/ideas?status=open&page=2", "/ideas?status=all", () => pick(0, "All statuses")],
      ["the cross on a status", "/ideas?status=open&q=bill", "/ideas?status=all&q=bill", () => cross("Open")],
      ["Clear filters", "/ideas?status=open&q=bill&tag=web", "/ideas?status=all", () => press("Clear filters")],
    ])("%s", async (_, from, to, choose) => {
      open(from);
      await choose();
      expect(asked()).toBe(to);
      expect(saved()).toEqual(NOTHING_SAVED);
      expect(pushes).toHaveLength(1);
    });

    it("keeps the tab when only the status is cleared", async () => {
      open("/ideas?view=mine&status=open");
      await pick(0, "All statuses");
      expect(asked()).toBe("/ideas?view=mine&status=all");
      expect(saved()).toEqual({ ...NOTHING_SAVED, view: "mine" });
    });

    it("keeps the status when only the tab is changed to All Ideas", async () => {
      open("/ideas?view=mine&status=open");
      await press("All Ideas");
      expect(asked()).toBe("/ideas?view=all&status=open");
      expect(saved()).toEqual({ ...NOTHING_SAVED, status: "open" });
    });
  });

  describe("a second press before the first has landed", () => {
    const typeAndPause = async () => {
      await type("bill");
      await pause();
    };

    it.each([
      ["My Ideas, then typing", "/ideas?view=all", () => press("My Ideas"), typeAndPause, "/ideas?view=mine&q=bill"],
      ["All Ideas, then typing", "/ideas?view=mine", () => press("All Ideas"), typeAndPause, "/ideas?view=all&q=bill"],
      ["a status, then typing", "/ideas?status=all", () => pick(0, "Open"), typeAndPause, "/ideas?status=open&q=bill"],
      [
        "the Public only cross, then typing",
        "/ideas?view=all&visibility=public",
        () => press("Show private ideas too"),
        typeAndPause,
        "/ideas?view=all&q=bill",
      ],
      ["My Ideas, then the sort", "/ideas?view=all", () => press("My Ideas"), () => pick(1, "Most Popular"), "/ideas?view=mine&sort=popular"],
      ["a tag, then My Ideas", "/ideas?view=all", () => click(screen.getByText("web")), () => press("My Ideas"), "/ideas?view=mine&tag=web"],
    ])("%s keeps both", async (_, from, first, second, to) => {
      open(from);
      await first();
      await second();
      expect(pushes).toHaveLength(2);
      expect(asked()).toBe(to);
    });

    it("saves both choices, whichever came first", async () => {
      open("/ideas?view=all&status=all");
      await press("My Ideas");
      await pick(0, "Open");
      await pick(1, "Most Popular");
      expect(saved()).toEqual({ view: "mine", status: "open", sort: "popular" });
      await press("All Ideas");
      expect(saved()).toEqual({ view: undefined, status: "open", sort: "popular" });
    });

    it("Clear filters saves the tab just asked for, not the one still showing", async () => {
      open("/ideas?view=all&status=open");
      await press("My Ideas");
      await press("Clear filters");
      expect(asked()).toBe("/ideas?view=mine&status=all");
      expect(saved()).toEqual({ view: "mine", status: undefined, sort: "newest" });
    });

    it("counts for text already waiting to be sent", async () => {
      open("/ideas?view=all");
      await type("bill");
      await press("My Ideas");
      await pause();
      expect(asked()).toBe("/ideas?view=mine&q=bill");
    });
  });

  it("builds on an address that came from elsewhere, once nothing is on its way", async () => {
    open("/ideas?view=all");
    await press("My Ideas");
    await pushes[0].arrive();
    await arriveFromElsewhere("/ideas?view=all&visibility=public&q=garden");
    await click(screen.getByText("web"));
    expect(asked()).toBe("/ideas?view=all&visibility=public&q=garden&tag=web");
  });

  it("shows a label's full text when pointed at", () => {
    open(`/ideas?q=${"a".repeat(80)}&tag=web`);
    expect(label(`"${"a".repeat(80)}"`).title).toBe(`"${"a".repeat(80)}"`);
    expect(label("#web").title).toBe("#web");
  });
});
