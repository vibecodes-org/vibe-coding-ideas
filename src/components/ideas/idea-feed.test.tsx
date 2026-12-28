import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";

vi.mock("next/navigation", async () => (await import("@/test/fake-address")).navigationMock);
vi.mock("./idea-card", () => ({ IdeaCard: () => null }));
vi.mock("@/actions/ideas", () => ({ updateFeedPreferences: vi.fn().mockResolvedValue(undefined) }));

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
      currentTag=""
      currentStatus=""
      currentView="all"
      currentPage={1}
      totalPages={1}
      allTags={[]}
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
