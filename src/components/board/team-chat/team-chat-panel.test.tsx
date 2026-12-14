import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import type { User } from "@/types";

const getContext = vi.fn();
vi.mock("@/actions/team-chat", () => ({
  searchTeamChat: vi.fn().mockResolvedValue([
    { id: "m1", author_id: "p", created_at: "2026-12-10T09:00:00Z", snippet: "the <<rounding>> bug" },
  ]),
  getTeamChatContext: (...args: unknown[]) => getContext(...args),
}));

const ctx = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("./team-chat-provider", () => ({ useTeamChat: () => ctx.value }));

import { TeamChatPanel, SearchPane } from "./team-chat-panel";

function user(id: string, name: string, is_bot = false): User {
  return { id, full_name: name, email: `${id}@x.test`, avatar_url: null, is_bot } as unknown as User;
}

const me = user("me", "Alex Morgan");
const priya = user("p", "Priya Shah");
const planner = user("pl", "Planner", true);

function setCtx(over: Record<string, unknown> = {}) {
  const mentionable = [planner, me, priya];
  ctx.value = {
    ideaId: "idea",
    currentUserId: "me",
    isOwner: true,
    people: new Map(mentionable.map((u) => [u.id, u])),
    mentionable,
    cards: [],
    open: true,
    setOpen: vi.fn(),
    messages: [],
    loadState: "ready",
    hasMore: false,
    loadingMore: false,
    unread: 0,
    summary: {
      lastReadAt: null,
      unreadCount: 0,
      here: [{ id: "me", full_name: "Alex Morgan", avatar_url: null }],
      away: [{ id: "p", full_name: "Priya Shah", avatar_url: null, last_seen_at: new Date(Date.now() - 3 * 3600_000).toISOString() }],
      agentCount: 1,
    },
    summaryFailed: false,
    newFromId: null,
    focusMessageId: null,
    setFocusMessageId: vi.fn(),
    reload: vi.fn(),
    loadOlder: vi.fn(),
    send: vi.fn(),
    edit: vi.fn(),
    remove: vi.fn(),
    upsertMessages: vi.fn(),
    ...over,
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  cleanup();
  vi.clearAllMocks();
  setCtx();
});

describe("TeamChatPanel layout and header", () => {
  it("reserves room beside the board while open and gives it back when closed", () => {
    const { unmount } = render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(document.documentElement.style.getPropertyValue("--vc-chat-inset")).toBe("380px");
    unmount();
    expect(document.documentElement.style.getPropertyValue("--vc-chat-inset")).toBe("");
  });

  it("does not reserve room when closed", () => {
    setCtx({ open: false });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(document.documentElement.style.getPropertyValue("--vc-chat-inset")).toBe("");
  });

  it("shows the project name, the people pile, the agent pile and when an absent person was here", () => {
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByRole("heading", { name: /Northwind app/ })).toBeTruthy();
    expect(screen.getByTestId("chat-people-pile").children).toHaveLength(2);
    expect(screen.getByTestId("chat-agents-pile").children).toHaveLength(1);
    expect(screen.getByText(/Priya was here 3 hours ago/)).toBeTruthy();
  });
});

describe("the @ list in the composer", () => {
  it("lists the project's people before its agents", () => {
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@", selectionStart: 1 } });
    const items = Array.from(document.querySelectorAll("[data-mention-item]")).map((e) => e.textContent);
    expect(items[0]).toContain("Priya Shah");
    expect(items[1]).toContain("Planner");
    expect(screen.getByText("People on this project")).toBeTruthy();
    expect(screen.getByText("Agents on this project")).toBeTruthy();
  });
});

describe("search results", () => {
  it("shows a loading state at once when a result is clicked", async () => {
    let finish: (rows: unknown[]) => void = () => undefined;
    getContext.mockReturnValue(new Promise((r) => (finish = r)));
    render(<SearchPane onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Search this chat"), { target: { value: "rounding" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const hit = await screen.findByText("rounding");
    fireEvent.click(hit.closest("button")!);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.getByText("Loading the message...")).toBeTruthy();
    finish([{ id: "m1", idea_id: "idea", author_id: "p", body: "the rounding bug", created_at: "2026-12-10T09:00:00Z", edited_at: null, deleted_at: null, mentions: [], posted_via: "board" }]);
    await waitFor(() => expect(screen.queryByText("Loading the message...")).toBeNull());
    expect(screen.getByText("the rounding bug")).toBeTruthy();
  });

  it("goes back to the results with an error when the lookup fails", async () => {
    getContext.mockRejectedValue(new Error("nope"));
    render(<SearchPane onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Search this chat"), { target: { value: "rounding" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click((await screen.findByText("rounding")).closest("button")!);
    await waitFor(() => expect(screen.queryByText("Loading the message...")).toBeNull());
    expect(screen.getByText("rounding")).toBeTruthy();
  });
});

describe("deleted messages and message controls", () => {
  const row = (id: string, over: Record<string, unknown> = {}) => ({
    id, idea_id: "idea", author_id: "me", body: `hello ${id}`, mentions: [], posted_via: "board",
    created_at: "2026-12-10T10:00:00Z", edited_at: null, deleted_at: null, ...over,
  });
  const del = (id: string, author = "me") =>
    row(id, { author_id: author, body: "", deleted_at: "2026-12-10T11:00:00Z" });

  it("shows a run of deleted messages as one line, a single one as before", () => {
    setCtx({ messages: [row("a"), del("b"), del("c", "p"), del("d"), row("e"), del("f")] });
    render(<TeamChatPanel />);
    expect(screen.getByText("3 messages deleted")).toBeTruthy();
    expect(screen.getAllByText("Message deleted")).toHaveLength(1);
  });

  it("splits a run with a live message and updates when a message in it is deleted", () => {
    setCtx({ messages: [del("a"), row("b"), del("c")] });
    const { rerender } = render(<TeamChatPanel />);
    expect(screen.queryByTestId("deleted-run")).toBeNull();
    setCtx({ messages: [del("a"), del("b"), del("c")] });
    rerender(<TeamChatPanel />);
    expect(screen.getByText("3 messages deleted")).toBeTruthy();
  });

  it("gives touch screens their own controls row under the text, apart from the hover bar", () => {
    setCtx({ messages: [row("a")] });
    render(<TeamChatPanel />);
    const touch = screen.getByTestId("message-actions-touch");
    expect(touch.className).toContain("[@media(hover:none)]:flex");
    expect(touch.className).toContain("hidden");
    // In the text column, not absolutely positioned over it.
    expect(touch.className).not.toContain("absolute");
  });
  it("mouse: the hover bar lines up with the name line (with room kept for it) on a message with a name", () => {
    setCtx({ messages: [row("a")] });
    render(<TeamChatPanel />);
    const bar = screen.getByTestId("message-actions-mouse");
    expect(bar.className).toContain("[@media(hover:hover)]:block");
    expect(bar.firstElementChild!.className).not.toContain("-translate-y-full");
    // The name line keeps room at its right end so the bar never covers the name, time or edited label.
    expect(screen.getByTestId("message-header").className).toContain("[@media(hover:hover)]:pr-36");
  });

  it("mouse: a back-to-back message has no name line, so its bar stays just above the top edge", () => {
    setCtx({ messages: [row("a"), row("b", { created_at: "2026-12-10T10:01:00Z" })] });
    render(<TeamChatPanel />);
    const bars = screen.getAllByTestId("message-actions-mouse");
    expect(bars).toHaveLength(2);
    expect(bars[0].firstElementChild!.className).not.toContain("-translate-y-full");
    expect(bars[1].firstElementChild!.className).toContain("-translate-y-full");
    expect(screen.getAllByTestId("message-header")).toHaveLength(1);
  });

  it("keeps words typed while an earlier message is still sending, and sends both in order", async () => {
    const calls: string[] = [];
    let release!: (ok: boolean) => void;
    const send = vi.fn((body: string) => {
      calls.push(body);
      return calls.length === 1 ? new Promise<boolean>((r) => { release = r; }) : Promise.resolve(true);
    });
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "first" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.change(box, { target: { value: "second" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls).toEqual(["first"]));
    release(true);
    await waitFor(() => expect(calls).toEqual(["first", "second"]));
    expect(box.value).toBe("");
  });

  it("puts the words back when a send fails, in front of anything typed since", async () => {
    let release!: (ok: boolean) => void;
    const send = vi.fn(() => new Promise<boolean>((r) => { release = r; }));
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "first" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("");
    fireEvent.change(box, { target: { value: "typing" } });
    await waitFor(() => expect(send).toHaveBeenCalled());
    release(false);
    await waitFor(() => expect(box.value).toBe("first\ntyping"));
  });
});
