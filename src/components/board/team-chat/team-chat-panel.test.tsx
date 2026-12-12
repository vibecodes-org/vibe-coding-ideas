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
