import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup, within } from "@testing-library/react";
import type { User } from "@/types";

const getContext = vi.fn();
const replyState = vi.fn();
vi.mock("@/actions/team-chat", () => ({
  getReplyTargetState: (...args: unknown[]) => replyState(...args),
  searchTeamChat: vi.fn().mockResolvedValue([
    { id: "m1", author_id: "p", created_at: "2026-12-10T09:00:00Z", snippet: "the <<rounding>> bug" },
  ]),
  getTeamChatContext: (...args: unknown[]) => getContext(...args),
}));

const ctx = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const launched = vi.hoisted(() => ({ props: [] as Record<string, unknown>[], click: vi.fn(), agent: undefined as string | undefined }));
// The board's own launch button is a separate, already tested component: here it is a stand-in
// that records what it was given and what a press does.
vi.mock("next/dynamic", () => ({
  default: () =>
    function LaunchStandIn(props: Record<string, unknown>) {
      launched.props.push(props);
      return <button type="button" onClick={launched.click}>Launch {launched.agent === "codex" ? "Codex" : "Claude Code"}</button>;
    },
}));
vi.mock("@/hooks/use-viewer-terminal-agent", () => ({ useViewerTerminalAgent: () => launched.agent }));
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
    reportAtNewest: vi.fn(),
    handovers: new Map(),
    sessions: [],
    canMessageSessions: false,
    sessionNames: new Map(),
    refreshSessions: vi.fn(),
    sessionsOffered: over.canMessageSessions ?? false,
    draftRequest: null,
    requestDraft: vi.fn(),
    replyTo: null,
    setReplyTo: vi.fn(),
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

  it("runs the full window height from 1024px up, and stays above the terminal below that", () => {
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    const cls = screen.getByRole("complementary", { name: "Chat" }).className;
    expect(cls).toContain("bottom-0");
    expect(cls).toContain("md:bottom-[var(--vc-term-dock-inset,0px)]");
    expect(cls).toContain("lg:bottom-0");
  });

  it("on a phone lets go of the terminal's keyboard focus when it opens", () => {
    const orig = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 375, configurable: true });
    const ta = document.createElement("textarea");
    ta.className = "xterm-helper-textarea";
    document.body.appendChild(ta);
    ta.focus();
    expect(document.activeElement).toBe(ta);
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(document.activeElement).not.toBe(ta);
    ta.remove();
    Object.defineProperty(window, "innerWidth", { value: orig, configurable: true });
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

  it("names a proven AI session by tool and owner, with an AI tag; an unnamed one stays 'AI session'", () => {
    setCtx({ messages: [row("a", { posted_via: "ai_session", session_tool: "claude" })] });
    const a = render(<TeamChatPanel />);
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText(/· Alex's session/)).toBeTruthy();
    expect(screen.getByText("AI")).toBeTruthy();
    a.unmount();
    setCtx({ messages: [row("b", { posted_via: "ai_session", session_tool: null })] });
    render(<TeamChatPanel />);
    expect(screen.getByText("AI session")).toBeTruthy();
  });

  it("adds the tab name to a session's sign-off when known, and splits replies from two tabs", () => {
    setCtx({
      messages: [
        row("a", { posted_via: "ai_session", session_tool: "claude" }),
        row("b", { posted_via: "ai_session", session_tool: "claude" }),
      ],
      sessionNames: new Map([["a", "Fix login"], ["b", "Write docs"]]),
    });
    render(<TeamChatPanel />);
    expect(screen.getByText("· Fix login")).toBeTruthy();
    expect(screen.getByText("· Write docs")).toBeTruthy();
    expect(screen.getAllByText("Claude")).toHaveLength(2);
  });

  it("does not group an AI session's post with the owner's own typing", () => {
    setCtx({ messages: [row("a"), row("b", { posted_via: "ai_session", session_tool: "codex" })] });
    render(<TeamChatPanel />);
    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("Alex Morgan")).toBeTruthy();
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
    expect(screen.getByTestId("message-header").className).toContain("[@media(hover:hover)]:pr-48");
  });

  it("mouse: the bar sticks at the list's top edge, not 32px down where it would hide the first line", () => {
    setCtx({ messages: [row("a"), row("b", { created_at: "2026-12-10T10:01:00Z" })] });
    render(<TeamChatPanel />);
    const bars = screen.getAllByTestId("message-actions-mouse");
    expect(bars[0].className).toContain("top-1.5");
    expect(bars[0].className).not.toContain("top-8");
    // A grouped message's bar sits a full bar height above its anchor, so it keeps the larger offset.
    expect(bars[1].className).toContain("top-8");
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


describe("scrolling to the newest message", () => {
  const row = (id: string, author = "p", t = "2026-12-10T10:00:00Z") => ({
    id, idea_id: "idea", author_id: author, body: `hello ${id}`, mentions: [], posted_via: "board",
    created_at: t, edited_at: null, deleted_at: null,
  });
  const many = Array.from({ length: 12 }, (_, i) =>
    row(`m${i}`, "p", `2026-12-10T10:${String(i).padStart(2, "0")}:00Z`)
  );
  const tops = new WeakMap<Element, number>();
  let heights = { scrollHeight: 1400, clientHeight: 400 };

  beforeEach(() => {
    heights = { scrollHeight: 1400, clientHeight: 400 };
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => heights.scrollHeight });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => heights.clientHeight });
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get() { return tops.get(this) ?? 0; },
      set(v: number) { tops.set(this, v); },
    });
  });

  const list = () => document.querySelector("aside .overflow-y-auto") as HTMLElement;
  const scrollTo = (el: HTMLElement, top: number) => {
    el.scrollTop = top;
    fireEvent.scroll(el);
  };

  it("starts at the newest message when the panel is closed and opened again", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    expect(list().scrollTop).toBe(1400);
    setCtx({ messages: many, open: false });
    rerender(<TeamChatPanel />);
    setCtx({ messages: many, open: true });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(1400);
  });

  it("starts at the newest message after being scrolled up, closed and reopened", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    scrollTo(list(), 0);
    setCtx({ messages: many, open: false });
    rerender(<TeamChatPanel />);
    setCtx({ messages: many, open: true });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(1400);
  });

  it("starts at the newest message when search is closed", () => {
    setCtx({ messages: many });
    render(<TeamChatPanel />);
    fireEvent.click(screen.getByLabelText("Search this chat", { selector: "button" }));
    expect(screen.queryByText("hello m3")).toBeNull();
    fireEvent.click(screen.getByLabelText("Search this chat", { selector: "button" }));
    expect(list().scrollTop).toBe(1400);
  });

  it("scrolls to your own new message even when you were scrolled up", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    scrollTo(list(), 0);
    heights.scrollHeight = 1500;
    setCtx({ messages: [...many, row("mine", "me", "2026-12-10T11:00:00Z")] });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(1500);
  });

  it("does not pull a scrolled-up reader down to their own AI session's message", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    scrollTo(list(), 100);
    heights.scrollHeight = 1500;
    setCtx({ messages: [...many, { ...row("ai", "me", "2026-12-10T11:00:00Z"), posted_via: "ai_session", session_tool: "claude" }] });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(100);
  });

  it("does not pull a reader who scrolled up down to someone else's message", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    scrollTo(list(), 100);
    heights.scrollHeight = 1500;
    setCtx({ messages: [...many, row("theirs", "p", "2026-12-10T11:00:00Z")] });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(100);
  });

  it("follows someone else's message when the reader is at the bottom", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    heights.scrollHeight = 1500;
    setCtx({ messages: [...many, row("theirs", "p", "2026-12-10T11:00:00Z")] });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(1500);
  });

  it("keeps its place when older messages are loaded", () => {
    setCtx({ messages: many.slice(5) });
    const { rerender } = render(<TeamChatPanel />);
    scrollTo(list(), 200);
    heights.scrollHeight = 2000;
    setCtx({ messages: many });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(200);
  });

  it("goes to a linked message and stays there after the highlight clears", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    setCtx({ messages: many, focusMessageId: "m2" });
    const { rerender } = render(<TeamChatPanel />);
    expect(scrollIntoView).toHaveBeenCalled();
    list().scrollTop = 300;
    setCtx({ messages: many, focusMessageId: null });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(300);
  });

  it("starts at the newest when the list goes from loading with one message to ready with many", () => {
    // The one message that arrived live is also the newest of the load, so the newest id does not
    // change when the load finishes. The list is new the first time messages are really shown.
    setCtx({ messages: [many[11]], loadState: "loading" });
    const { rerender } = render(<TeamChatPanel />);
    expect(screen.getByText("Loading messages...")).toBeTruthy();
    heights.scrollHeight = 1400;
    tops.delete(list());
    setCtx({ messages: many, loadState: "ready" });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(1400);
  });

  it("does not report the reader at the newest message while the messages are not on screen", () => {
    const reportAtNewest = vi.fn();
    setCtx({ messages: [many[11]], loadState: "loading", reportAtNewest });
    const { rerender } = render(<TeamChatPanel />);
    expect(reportAtNewest).not.toHaveBeenCalledWith(true);
    setCtx({ messages: many, loadState: "ready", reportAtNewest });
    rerender(<TeamChatPanel />);
    expect(reportAtNewest).toHaveBeenLastCalledWith(true);
  });

  it("shows the error with Try again for a failed first load even if a live message is held", () => {
    setCtx({ messages: [many[11]], loadState: "error" });
    render(<TeamChatPanel />);
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("keeps a scrolled-up reader in place when the same messages come back as a new array", () => {
    setCtx({ messages: many });
    const { rerender } = render(<TeamChatPanel />);
    scrollTo(list(), 500);
    setCtx({ messages: [...many] });
    rerender(<TeamChatPanel />);
    expect(list().scrollTop).toBe(500);
  });

  it("tells the provider the reader is at the newest message only when they are", () => {
    const reportAtNewest = vi.fn();
    setCtx({ messages: many, reportAtNewest });
    const { rerender } = render(<TeamChatPanel />);
    expect(reportAtNewest).toHaveBeenLastCalledWith(true);
    scrollTo(list(), 0);
    expect(reportAtNewest).toHaveBeenLastCalledWith(false);
    scrollTo(list(), 1000);
    expect(reportAtNewest).toHaveBeenLastCalledWith(true);
    setCtx({ messages: many, reportAtNewest, open: false });
    rerender(<TeamChatPanel />);
  });

  it("puts two failed sends back in the order they were typed", async () => {
    const send = vi.fn(() => Promise.resolve(false));
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "one" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.change(box, { target: { value: "two" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(box.value).toBe("one\ntwo"));
  });
});

describe("replying and passing messages to your sessions", () => {
  const row = (id: string, over: Record<string, unknown> = {}) => ({
    id, idea_id: "idea", author_id: "me", body: `hello ${id}`, mentions: [], posted_via: "board",
    created_at: "2026-12-10T10:00:00Z", edited_at: null, deleted_at: null, reply_to_message_id: null, ...over,
  });
  const sessionRow = (sid: string, label: string, over: Record<string, unknown> = {}) => ({ sid, tool: "codex", label, machine: label, old: false, ...over });

  it("has a Reply button on a message and hands that message to the provider", () => {
    const setReplyTo = vi.fn();
    setCtx({ messages: [row("a", { author_id: "p" })], setReplyTo });
    render(<TeamChatPanel />);
    fireEvent.click(screen.getAllByText("Reply")[0].closest("button")!);
    expect(setReplyTo).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });

  it("quotes the message that was replied to", () => {
    setCtx({ messages: [row("a", { author_id: "p", body: "original words" }), row("b", { reply_to_message_id: "a" })] });
    render(<TeamChatPanel />);
    expect(screen.getByTestId("reply-quote").textContent).toContain("Priya Shahoriginal words");
  });

  it("shows the status line under your own message, and only there", () => {
    const h = (over: object) => ({ id: "h1", message_id: "a", tool: "codex", state: "waiting", reason: "busy", target_label: null, passed_at: null, expires_at: "2026-12-11T10:00:00Z", ...over });
    setCtx({ messages: [row("a")], handovers: new Map([["a", [h({})]]]) });
    render(<TeamChatPanel />);
    expect(screen.getByTestId("handover-status").textContent).toContain("Codex is busy. It gets this when it finishes");
    cleanup();
    setCtx({ messages: [row("a", { author_id: "p" })], handovers: new Map([["a", [h({})]]]) });
    render(<TeamChatPanel />);
    expect(screen.queryByTestId("handover-status")).toBeNull();
  });

  // Replaces "says where a message goes before it is sent": that test had no session open at all and
  // still expected the promise "Goes to Codex", which was untrue (and for someone with no session ever, off-topic).
  describe("says where a message goes before it is sent", () => {
    const type = (v: string) => fireEvent.change(screen.getByLabelText("Message the team"), { target: { value: v } });
    it("a session of that tool is open: promises it", () => {
      setCtx({ sessions: [sessionRow("s1", "Codex on Studio Mac")], canMessageSessions: true, sessionsOffered: true });
      render(<TeamChatPanel />);
      type("@Codex please look");
      expect(screen.getByTestId("goes-to").textContent).toBe("Goes to CodexThe team sees it too.");
    });
    it("only the tools that have a session are promised", () => {
      setCtx({ sessions: [sessionRow("s1", "Codex on Studio Mac")], canMessageSessions: true, sessionsOffered: true });
      render(<TeamChatPanel />);
      type("@Codex @Claude please look");
      expect(screen.getByTestId("goes-to").textContent).toBe("Goes to CodexThe team sees it too.");
    });
    it("new app, none open: no promise", () => {
      setCtx({ sessions: [], canMessageSessions: false, sessionsOffered: true });
      render(<TeamChatPanel />);
      type("@Codex please look");
      expect(screen.queryByTestId("goes-to")).toBeNull();
    });
    it("no session ever or only an old app: nothing about sessions", () => {
      setCtx({ sessions: [sessionRow("s1", "Codex on Studio Mac", { old: true })], canMessageSessions: false, sessionsOffered: false });
      render(<TeamChatPanel />);
      type("@Codex please look");
      expect(screen.queryByTestId("goes-to")).toBeNull();
    });
  });

  it("tells you a teammate's session only takes that teammate's replies", () => {
    const sess = row("s", { author_id: "p", posted_via: "ai_session", session_tool: "claude" });
    setCtx({ messages: [sess], replyTo: sess });
    render(<TeamChatPanel />);
    expect(screen.getByTestId("replying-to").textContent).toContain("Only Priya's own replies go to Priya's sessions. The team will see yours.");
  });

  it("lists your open sessions between people and agents, greyed when the app is old", () => {
    setCtx({ sessions: [sessionRow("s1", "Codex on Studio Mac"), sessionRow("s2", "Claude on Laptop", { tool: "claude", old: true })] });
    render(<TeamChatPanel />);
    fireEvent.change(screen.getByLabelText("Message the team"), { target: { value: "@" } });
    const text = document.body.textContent ?? "";
    expect(text.indexOf("Your open sessions")).toBeGreaterThan(text.indexOf("People on this project"));
    expect(text.indexOf("Your open sessions")).toBeLessThan(text.indexOf("Agents on this project"));
    const old = screen.getByText("Needs the new VibeCodes app").closest("button")!;
    expect(old.hasAttribute("disabled")).toBe(true);
    // The tool name is the first line and the Mac the second, as in the approved mock.
    const first = screen.getByText("Studio Mac").closest("button")!;
    expect(first.textContent).toBe("CodexStudio Mac");
  });

  it("shows no sessions group to someone with no open sessions", () => {
    setCtx({ sessions: [] });
    render(<TeamChatPanel />);
    fireEvent.change(screen.getByLabelText("Message the team"), { target: { value: "@" } });
    expect(screen.queryByText("Your open sessions")).toBeNull();
  });

  it("asks which session when several match, keeps your words, and Escape goes back", async () => {
    const choice = [{ tool: "codex", options: [{ sid: "s1", label: "Codex on Studio Mac" }, { sid: "s2", label: "Codex on Laptop" }] }];
    const send = vi.fn(() => Promise.resolve({ needsChoice: choice }));
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@Codex hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByTestId("session-choice");
    expect(box.value).toBe("@Codex hi");
    send.mockResolvedValueOnce(true as never);
    fireEvent.click(screen.getByText("Laptop"));
    await waitFor(() => expect(send).toHaveBeenLastCalledWith("@Codex hi", expect.objectContaining({ chosenSids: ["s2"] })));
    send.mockResolvedValueOnce({ needsChoice: choice } as never);
  });

  it("two tools that both need a choice: asks once per tool and sends one session for each", async () => {
    const choice = [
      { tool: "claude", options: [{ sid: "c1", label: "Claude on Studio Mac" }, { sid: "c2", label: "Claude on Laptop" }] },
      { tool: "codex", options: [{ sid: "x1", label: "Codex on Studio Mac" }, { sid: "x2", label: "Codex on Laptop" }] },
    ];
    const send = vi.fn(() => Promise.resolve({ needsChoice: choice }));
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team");
    fireEvent.change(box, { target: { value: "@Claude @Codex hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByTestId("session-choice");
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce(true as never);
    const form = screen.getByTestId("session-choice");
    fireEvent.click(within(form).getAllByText("Laptop")[0]); // Claude on Laptop: still one tool to answer
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("session-choice").textContent).toContain("Which Codex is this for?");
    expect(screen.getByTestId("session-choice").textContent).not.toContain("Which Claude is this for?");
    fireEvent.click(within(screen.getByTestId("session-choice")).getByText("Studio Mac"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect((send.mock.calls[1] as unknown[])[1]).toMatchObject({ chosenSids: expect.arrayContaining(["c2", "x1"]) });
  });

  it("one tool needs a choice and the other was picked from the @ list: asks only about the first", async () => {
    setCtx({ sessions: [sessionRow("x1", "Codex on Studio Mac")] });
    const send = vi.fn(() => Promise.resolve(true));
    setCtx({ send, sessions: [sessionRow("x1", "Codex on Studio Mac")] });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@Cod" } });
    box.setSelectionRange(4, 4);
    fireEvent.mouseDown(screen.getByText("Studio Mac").closest("button")!);
    fireEvent.change(box, { target: { value: "@Codex @Claude hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalled());
    // The session picked from the list travels with the message, so the server does not ask again.
    expect((send.mock.calls[0] as unknown[])[1]).toMatchObject({ chosenSids: ["x1"] });
  });

  it("the which-one form ends with Don't pass it on, which posts it without passing it on", async () => {
    const choice = [{ tool: "codex", options: [{ sid: "s1", label: "Codex on Studio Mac" }, { sid: "s2", label: "Codex on Laptop" }] }];
    const send = vi.fn(() => Promise.resolve({ needsChoice: choice }));
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team");
    fireEvent.change(box, { target: { value: "@Codex hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const form = await screen.findByTestId("session-choice");
    const rows = form.querySelectorAll("button");
    expect(rows[rows.length - 1].textContent).toBe("Don't pass it onJust post it in the chat");
    send.mockResolvedValueOnce(true as never);
    fireEvent.click(rows[rows.length - 1]);
    await waitFor(() => expect(send).toHaveBeenLastCalledWith("@Codex hi", expect.objectContaining({ passOn: false })));
    expect((send.mock.calls as unknown[][])[0]?.[1] ?? {}).not.toHaveProperty("passOn");
  });

  it("puts the cursor in the box when a reply is started", () => {
    const { rerender } = render(<TeamChatPanel />);
    const box = screen.getByRole("textbox", { name: "Message the team" });
    expect(document.activeElement).not.toBe(box);
    const m = row("a", { author_id: "p" });
    setCtx({ messages: [m], replyTo: m });
    rerender(<TeamChatPanel ideaTitle="again" />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message the team" }));
  });

  describe("the line above the box when replying to your own session's message", () => {
    const mine = () => row("s", { author_id: "me", posted_via: "ai_session", session_tool: "codex" });
    const lineFor = async (state: unknown) => {
      replyState.mockResolvedValue(state);
      const m = mine();
      setCtx({ messages: [m], replyTo: m });
      render(<TeamChatPanel />);
      return m;
    };
    it("says it goes to the session when it is ready, and names the session in the title", async () => {
      await lineFor({ ok: true, state: "ready" });
      await waitFor(() => expect(screen.getByTestId("goes-to-line").textContent).toBe("Goes to that Codex session. The team sees it too."));
      expect(screen.getByTestId("replying-to").textContent).toContain("Replying to Codex · Alex's session");
      expect(replyState).toHaveBeenCalledWith("idea", "s");
    });
    it("R7: a closed session says it waits for a resume within 24 hours", async () => {
      await lineFor({ ok: true, state: "closed" });
      await waitFor(() => expect(screen.getByTestId("goes-to-line").textContent).toBe("That session has closed. It gets this if you resume it within 24 hours. The team sees it now."));
    });
    it("R15: an old app says only the team will see it", async () => {
      await lineFor({ ok: true, state: "old" });
      await waitFor(() => expect(screen.getByTestId("goes-to-line").textContent).toBe("Only the team will see this. The VibeCodes app on that Mac needs updating before Codex can get it."));
    });
    it("R15: a session that cannot be found says only the team will see it", async () => {
      await lineFor({ ok: true, state: "gone" });
      await waitFor(() => expect(screen.getByTestId("goes-to-line").textContent).toContain("Only the team will see this."));
    });
    it("shows a checking line while it asks, and an error line (never a promise) when it cannot find out", async () => {
      replyState.mockReturnValue(new Promise(() => {}));
      const m = mine();
      setCtx({ messages: [m], replyTo: m });
      render(<TeamChatPanel />);
      expect(screen.getByTestId("goes-to-line").textContent).toBe("Checking where this goes...");
      cleanup();
      replyState.mockResolvedValue({ ok: false, error: "x" });
      setCtx({ messages: [m], replyTo: m });
      render(<TeamChatPanel />);
      await waitFor(() => expect(screen.getByTestId("goes-to-line").textContent).toBe("Could not check whether that session is still open. The team will see this."));
    });
    it("does not ask the server about a teammate's session or a person's message", () => {
      replyState.mockClear();
      const sess = row("s", { author_id: "p", posted_via: "ai_session", session_tool: "claude" });
      setCtx({ messages: [sess], replyTo: sess });
      render(<TeamChatPanel />);
      expect(replyState).not.toHaveBeenCalled();
    });
  });

  it("colours and marks the small line under a message by what happened", () => {
    const h = (id: string, state: string, over: object = {}) => ({ id, message_id: "a", tool: "codex", state, reason: null, target_label: null, passed_at: "2026-12-10T10:05:00Z", expires_at: "2026-12-11T10:00:00Z", ...over });
    setCtx({ messages: [row("a")], handovers: new Map([["a", [h("1", "passed"), h("2", "waiting"), h("3", "refused", { reason: "x" }), h("4", "unsure")]]]) });
    render(<TeamChatPanel />);
    const tones = [...document.querySelectorAll("[data-testid=handover-status] li")].map((li) => li.getAttribute("data-tone"));
    expect(tones).toEqual(["ok", "wait", "warn", "warn"]);
  });

  it("Escape closes the which-one form without sending", async () => {
    const choice = [{ tool: "codex", options: [{ sid: "s1", label: "A" }, { sid: "s2", label: "B" }] }];
    const send = vi.fn(() => Promise.resolve({ needsChoice: choice }));
    setCtx({ send });
    render(<TeamChatPanel />);
    const box = screen.getByLabelText("Message the team");
    fireEvent.change(box, { target: { value: "@Codex hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByTestId("session-choice");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByTestId("session-choice")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("adds a warning to the delete box when a session has already been given the message", () => {
    const h = { id: "h1", message_id: "a", tool: "codex", state: "passed", reason: null, target_label: null, passed_at: "2026-12-10T10:05:00Z", expires_at: "2026-12-11T10:00:00Z" };
    setCtx({ messages: [row("a")], handovers: new Map([["a", [h]]]) });
    render(<TeamChatPanel />);
    fireEvent.click(screen.getAllByText("Delete")[0].closest("button")!);
    expect(document.body.textContent).toContain("Codex has already been given this message. Deleting it doesn't take it back.");
  });
});


describe("the empty chat with no session open (a recent enough Mac app on record)", () => {
  const info = { ideaGithubUrl: "https://github.com/acme/app", recordedProjectPaths: [] };
  const offered = (over: Record<string, unknown> = {}) =>
    setCtx({ messages: [], sessions: [], canMessageSessions: false, sessionsOffered: true, ...over });
  beforeEach(() => {
    launched.props.length = 0;
    launched.agent = undefined;
  });

  it("offers to start one, names the tool, and shows the launch button", () => {
    offered();
    render(<TeamChatPanel ideaTitle="Northwind app" launchInfo={info} />);
    expect(screen.getByText("What you can do here")).toBeTruthy();
    expect(screen.getByText(/You don't have one open on this project\. Start one, then type/)).toBeTruthy();
    expect(screen.getByText("@Claude")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Launch Claude Code" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Write to @/ })).toBeNull();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).placeholder).toBe("Message your team or @Claude...");
    // Hands the board's own launch button this project and its folders, as the toolbar does.
    expect(launched.props[0]).toMatchObject({ variant: "board", appearance: "chat-guide", ideaId: "idea", ideaTitle: "Northwind app", ideaGithubUrl: info.ideaGithubUrl });
  });

  it("names the tool the launch will actually start (Codex when that is the remembered agent)", () => {
    launched.agent = "codex";
    offered();
    render(<TeamChatPanel ideaTitle="Northwind app" launchInfo={info} />);
    expect(screen.getByText("@Codex")).toBeTruthy();
    expect(screen.queryByText("@Claude")).toBeNull();
    expect(screen.getByRole("button", { name: "Launch Codex" })).toBeTruthy();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).placeholder).toBe("Message your team or @Codex...");
  });

  it("someone who cannot launch here sees the same text without the button", () => {
    offered();
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByText(/You don't have one open on this project\. Start one, then type/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Launch/ })).toBeNull();
  });

  it("pressing the launch button launches and sends nothing", () => {
    const send = vi.fn();
    const requestDraft = vi.fn();
    offered({ send, requestDraft });
    render(<TeamChatPanel ideaTitle="Northwind app" launchInfo={info} />);
    fireEvent.click(screen.getByRole("button", { name: "Launch Claude Code" }));
    expect(launched.click).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(requestDraft).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).value).toBe("");
  });

  it("with a session open the guide is the usual one with no launch button", () => {
    setCtx({ messages: [], sessions: [{ sid: "s1", tool: "claude", label: "claude", machine: "Mac", old: false }], canMessageSessions: true, sessionsOffered: true });
    render(<TeamChatPanel ideaTitle="Northwind app" launchInfo={info} />);
    expect(screen.getByRole("button", { name: "Write to @Claude" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Launch/ })).toBeNull();
  });

  it("without the signal it keeps today's wording and shows no launch button", () => {
    offered({ sessionsOffered: false });
    render(<TeamChatPanel ideaTitle="Northwind app" launchInfo={info} />);
    expect(screen.queryByText("What you can do here")).toBeNull();
    expect(screen.queryByRole("button", { name: /Launch/ })).toBeNull();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).placeholder).toBe("Message your team...");
  });
});

describe("the empty chat and the message box (session wording only when it works)", () => {
  const session = (tool: "claude" | "codex" | "antigravity", sid: string, old = false) => ({
    sid, tool, label: tool, machine: "Studio Mac", old,
  });

  it("with no usable session keeps today's wording and promises nothing about sessions", () => {
    setCtx({ messages: [], sessions: [], canMessageSessions: false });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.queryByText("What you can do here")).toBeNull();
    expect(screen.getByText("No messages yet.")).toBeTruthy();
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    expect(box.placeholder).toBe("Message your team...");
    expect(screen.queryByText(/Write to @/)).toBeNull();
  });

  it("with a usable Claude session explains what you can do and names Claude", () => {
    setCtx({ messages: [], sessions: [session("claude", "s1")], canMessageSessions: true });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByText("What you can do here")).toBeTruthy();
    expect(screen.getByText("Ask your AI session")).toBeTruthy();
    expect(screen.getByText("Talk to your team")).toBeTruthy();
    expect(screen.getByText(/It goes to the session you have open on this project\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write to @Claude" })).toBeTruthy();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).placeholder).toBe("Message your team or @Claude...");
  });

  it("names the tool that is actually open (Codex only)", () => {
    setCtx({ messages: [], sessions: [session("codex", "s1")], canMessageSessions: true });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByRole("button", { name: "Write to @Codex" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Write to @Claude" })).toBeNull();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).placeholder).toBe("Message your team or @Codex...");
  });

  it("several tools open: lists them and offers one button each", () => {
    setCtx({ messages: [], sessions: [session("antigravity", "a"), session("claude", "c")], canMessageSessions: true });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByText("@Claude or @Antigravity")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write to @Claude" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write to @Antigravity" })).toBeTruthy();
  });

  it("two sessions of one tool: says you choose which before it is sent", () => {
    setCtx({ messages: [], sessions: [session("claude", "c1"), session("claude", "c2")], canMessageSessions: true });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByText(/you choose which before it is sent/)).toBeTruthy();
  });

  it("an old Mac app's session alone does not unlock any session wording", () => {
    setCtx({ messages: [], sessions: [session("claude", "old-claude", true)], canMessageSessions: false });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.queryByText("What you can do here")).toBeNull();
    expect((screen.getByLabelText("Message the team") as HTMLTextAreaElement).placeholder).toBe("Message your team...");
  });

  it("keeps the current team wording when other people are on the project", () => {
    setCtx({ messages: [], sessions: [session("claude", "s1")], canMessageSessions: true });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByText(/No messages yet\. Say hello, or @mention an agent/)).toBeTruthy();
  });

  it("on a team of one says to invite people", () => {
    setCtx({ messages: [], sessions: [session("claude", "s1")], canMessageSessions: true, mentionable: [me] });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    expect(screen.getByText(/You're the only person on this team so far\. Invite people from the project page\./)).toBeTruthy();
  });

  it("Write to @Claude asks for the name in the box and sends nothing", () => {
    const requestDraft = vi.fn();
    const send = vi.fn();
    setCtx({ messages: [], sessions: [session("claude", "s1")], canMessageSessions: true, requestDraft, send });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    fireEvent.click(screen.getByRole("button", { name: "Write to @Claude" }));
    expect(requestDraft).toHaveBeenCalledWith("@Claude ");
    expect(send).not.toHaveBeenCalled();
  });

  it("a draft request puts the name in the box, focuses it and sends nothing", () => {
    const send = vi.fn();
    setCtx({ messages: [], sessions: [session("claude", "s1")], canMessageSessions: true, send, draftRequest: { text: "@Claude ", n: 1 } });
    render(<TeamChatPanel ideaTitle="Northwind app" />);
    const box = screen.getByLabelText("Message the team") as HTMLTextAreaElement;
    expect(box.value).toBe("@Claude ");
    expect(document.activeElement).toBe(box);
    expect(send).not.toHaveBeenCalled();
  });
});
