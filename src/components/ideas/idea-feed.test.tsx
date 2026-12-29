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
      currentSort="newest"
      currentSearch={params.get("q") ?? ""}
      currentTag={params.get("tag") ?? ""}
      currentStatus={params.get("status") ?? ""}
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
    expect(pushes[0].url).toBe(PUBLIC);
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
    expect(pushes.map((p) => p.url)).toEqual(["/ideas?view=all"]);
    await pushes[0].arrive();
    await pause();
    expect(label()).toBeNull();
    expect(box().value).toBe("");
    expect(pushes).toHaveLength(1);
  });

  it("the empty Collaborating tab's Browse ideas button ends the limit too", async () => {
    open("/ideas?view=collaborating&visibility=public");
    await click(button("Browse ideas"));
    expect(pushes[0].url).toBe("/ideas?");
  });
});
