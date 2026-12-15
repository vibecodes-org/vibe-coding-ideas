import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, cleanup, fireEvent } from "@testing-library/react";
import type { User } from "@/types";

// Real provider and real panel, with the server actions and the live connection replaced.
// The fake scroller behaves like a browser: a list that gets shorter clamps its scroll position
// (so swapping the messages for "Loading messages..." throws the reader back to the top).

const actions = vi.hoisted(() => ({
  getTeamChatSummary: vi.fn(),
  loadTeamChat: vi.fn(),
  touchTeamChat: vi.fn(),
  sendTeamChatMessage: vi.fn(),
  editTeamChatMessage: vi.fn(),
  deleteTeamChatMessage: vi.fn(),
  searchTeamChat: vi.fn(),
  getTeamChatContext: vi.fn(),
}));
vi.mock("@/actions/team-chat", () => actions);

const realtime = vi.hoisted(() => ({
  onChange: null as null | ((payload: unknown) => void),
  onStatus: null as null | ((status: string) => void),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channel = {
      on: (_e: string, _f: unknown, cb: (payload: unknown) => void) => {
        realtime.onChange = cb;
        return channel;
      },
      subscribe: (cb: (status: string) => void) => {
        realtime.onStatus = cb;
        return channel;
      },
    };
    return { channel: () => channel, removeChannel: vi.fn() };
  },
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { TeamChatProvider, useTeamChat } from "./team-chat-provider";
import { TeamChatPanel } from "./team-chat-panel";

const me = { id: "me", full_name: "Alex Morgan", email: "me@x.test", avatar_url: null, is_bot: false } as unknown as User;
const priya = { id: "p", full_name: "Priya Shah", email: "p@x.test", avatar_url: null, is_bot: false } as unknown as User;

const row = (i: number, author = "p") => ({
  id: `m${String(i).padStart(3, "0")}`, idea_id: "idea", author_id: author, body: `hello ${i}`, mentions: [],
  posted_via: "board", created_at: `2026-12-10T10:${String(i % 60).padStart(2, "0")}:00Z`,
  edited_at: null, deleted_at: null,
});
const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Probe() {
  const c = useTeamChat();
  return (
    <div>
      <span data-testid="state">{c.loadState}</span>
      <span data-testid="count">{c.messages.length}</span>
      <span data-testid="unread">{c.unread}</span>
      <button onClick={() => c.setOpen(true)}>open</button>
      <button onClick={() => c.setOpen(false)}>close</button>
    </div>
  );
}

const tops = new WeakMap<Element, number>();
const isList = (el: Element) => el.classList.contains("overflow-y-auto") && el.tagName === "DIV";
function installScroller() {
  const height = (el: HTMLElement) =>
    isList(el) ? (el.textContent?.includes("Loading messages") ? 120 : 1400) : 0;
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get() { return height(this); } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return isList(this) ? 400 : 0; } });
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get() {
      const max = Math.max(0, height(this) - (isList(this) ? 400 : 0));
      const stored = tops.get(this) ?? 0;
      const v = Math.min(stored, max);
      tops.set(this, v);
      // A real browser fires a scroll event when the position is clamped.
      if (v !== stored) queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
      return v;
    },
    set(v: number) { tops.set(this, v); },
  });
}

const list = () => document.querySelector("aside .overflow-y-auto") as HTMLElement;
const text = (id: string) => screen.getByTestId(id).textContent;
const MAX = 1000; // 1400 tall, 400 visible

function mount(opts: { open?: boolean; unread?: number } = {}) {
  window.localStorage.setItem("vc-team-chat-open:idea", opts.open === false ? "0" : "1");
  actions.getTeamChatSummary.mockResolvedValue({
    lastReadAt: "2026-12-09T00:00:00Z", unreadCount: opts.unread ?? 0, here: [], away: [], agentCount: 0,
  });
  return render(
    <TeamChatProvider ideaId="idea" currentUserId="me" isOwner mentionable={[me, priya]} cards={[]}>
      <Probe />
      <TeamChatPanel />
    </TeamChatProvider>
  );
}

const flush = () => act(async () => { await Promise.resolve(); });
const reconnect = async () => {
  await act(async () => { realtime.onStatus?.("SUBSCRIBED"); });
};
const incoming = async (r: ReturnType<typeof row>) => {
  await act(async () => { realtime.onChange?.({ eventType: "INSERT", new: r }); });
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
  installScroller();
  Element.prototype.scrollIntoView = vi.fn();
  actions.touchTeamChat.mockResolvedValue(undefined);
  actions.loadTeamChat.mockResolvedValue(rows(30));
});
afterEach(() => cleanup());

describe("background refetch (provider)", () => {
  it("keeps the messages on screen and stays ready while a refetch is running", async () => {
    mount();
    await flush();
    expect(text("state")).toBe("ready");
    const second = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(second.promise);
    await reconnect(); // first SUBSCRIBED only marks the first connection
    await reconnect();
    expect(text("state")).toBe("ready");
    expect(text("count")).toBe("30");
    expect(screen.queryByText("Loading messages...")).toBeNull();
    await act(async () => { second.resolve(rows(30)); });
    expect(text("state")).toBe("ready");
  });

  it("stays ready when a refetch fails, and says so once while the chat is open", async () => {
    mount();
    await flush();
    await reconnect();
    actions.loadTeamChat.mockRejectedValueOnce(new Error("offline"));
    await reconnect();
    expect(text("state")).toBe("ready");
    expect(text("count")).toBe("30");
    expect(screen.queryByText(/Could not load the chat/)).toBeNull();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("is silent when a refetch fails with the chat closed, and tries again when it is opened", async () => {
    mount({ open: false });
    await flush();
    fireEvent.click(screen.getByText("open"));
    await flush();
    fireEvent.click(screen.getByText("close"));
    await reconnect();
    actions.loadTeamChat.mockRejectedValueOnce(new Error("offline"));
    await reconnect();
    await flush();
    expect(toast.error).not.toHaveBeenCalled();
    expect(text("state")).toBe("ready");
    const calls = actions.loadTeamChat.mock.calls.length;
    fireEvent.click(screen.getByText("open"));
    await flush();
    expect(actions.loadTeamChat.mock.calls.length).toBe(calls + 1);
  });

  it("still shows loading, then the error, for the very first load", async () => {
    actions.loadTeamChat.mockRejectedValueOnce(new Error("offline"));
    mount();
    await flush();
    expect(text("state")).toBe("error");
    expect(screen.getByText(/Could not load the chat/)).toBeTruthy();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("refreshes the unread number after a reconnect with the chat closed, and when the chat closes", async () => {
    mount({ open: false, unread: 2 });
    await flush();
    expect(text("unread")).toBe("2");
    await reconnect();
    actions.getTeamChatSummary.mockResolvedValue({
      lastReadAt: "2026-12-09T00:00:00Z", unreadCount: 7, here: [], away: [], agentCount: 0,
    });
    await reconnect();
    await flush();
    expect(text("unread")).toBe("7");
    // A message arrives while open and scrolled up; closing refreshes the number.
    fireEvent.click(screen.getByText("open"));
    await flush();
    actions.getTeamChatSummary.mockResolvedValue({
      lastReadAt: "2026-12-09T00:00:00Z", unreadCount: 9, here: [], away: [], agentCount: 0,
    });
    fireEvent.click(screen.getByText("close"));
    await flush();
    expect(text("unread")).toBe("9");
  });
});

describe("the list and unread through loads and reconnects (provider and panel together)", () => {
  it("a. a message arriving during the very first load: opens at the newest and clears unread", async () => {
    const first = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(first.promise);
    mount({ open: false, unread: 40 });
    await flush();
    fireEvent.click(screen.getByText("open"));
    await flush();
    const all = rows(40);
    await incoming(all[39]); // the newest message of the load arrives live first
    await act(async () => { first.resolve(all); });
    expect(list().scrollTop).toBe(MAX);
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", expect.stringMatching(/^m\d+/));
    expect(text("unread")).toBe("0");
  });

  it("my own AI session's post counts as unread while closed; my own typing does not", async () => {
    mount({ open: false, unread: 0 });
    await flush();
    await incoming(row(30, "me"));
    expect(text("unread")).toBe("0");
    await incoming({ ...row(31, "me"), posted_via: "ai_session" } as never);
    expect(text("unread")).toBe("1");
  });
  it("b. a failed refetch does not stop unread clearing at the newest message", async () => {
    mount({ open: false, unread: 0 });
    await flush();
    fireEvent.click(screen.getByText("open"));
    await flush();
    fireEvent.click(screen.getByText("close"));
    await reconnect();
    actions.loadTeamChat.mockRejectedValueOnce(new Error("offline"));
    await reconnect();
    await flush();
    await incoming(row(30)); // arrives while closed
    expect(text("unread")).toBe("1");
    actions.touchTeamChat.mockClear();
    fireEvent.click(screen.getByText("open"));
    await flush();
    expect(list().scrollTop).toBe(MAX);
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", expect.stringMatching(/^m\d+/));
    expect(text("unread")).toBe("0");
  });

  it("c. chat closed, connection returns, chat opened while it refetches: at the newest", async () => {
    mount({ open: false });
    await flush();
    fireEvent.click(screen.getByText("open"));
    await flush();
    fireEvent.click(screen.getByText("close"));
    await reconnect();
    const second = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(second.promise);
    await reconnect();
    fireEvent.click(screen.getByText("open"));
    await flush();
    expect(list().scrollTop).toBe(MAX);
    await act(async () => { second.resolve([...rows(30), row(30)]); });
    expect(list().scrollTop).toBe(MAX);
  });

  it("d. at the newest message, reconnect with nothing missed: still at the newest", async () => {
    mount();
    await flush();
    expect(list().scrollTop).toBe(MAX);
    const second = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(second.promise);
    await reconnect();
    await reconnect();
    expect(list().scrollTop).toBe(MAX);
    await act(async () => { second.resolve(rows(30)); });
    expect(list().scrollTop).toBe(MAX);
  });

  it("e. a reader scrolled up keeps their place through a reconnect with nothing missed", async () => {
    mount();
    await flush();
    list().scrollTop = 500;
    fireEvent.scroll(list());
    const second = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(second.promise);
    await reconnect();
    await reconnect();
    expect(list().scrollTop).toBe(500);
    await act(async () => { second.resolve(rows(30)); });
    expect(list().scrollTop).toBe(500);
  });

  it("f. a reader scrolled up keeps their place through a reconnect that brings a missed message", async () => {
    mount();
    await flush();
    list().scrollTop = 500;
    fireEvent.scroll(list());
    await reconnect();
    actions.loadTeamChat.mockResolvedValueOnce([...rows(30), row(30)]);
    await reconnect();
    await flush();
    expect(text("count")).toBe("31");
    expect(list().scrollTop).toBe(500);
  });

  it("someone at the newest message stays at the newest when a missed message arrives", async () => {
    mount();
    await flush();
    await reconnect();
    actions.loadTeamChat.mockResolvedValueOnce([...rows(30), row(30)]);
    await reconnect();
    await flush();
    expect(text("count")).toBe("31");
    expect(list().scrollTop).toBe(MAX);
  });
});

describe("messages that reach a reader through a refresh (round 7)", () => {
  const summary = (unreadCount: number, lastReadAt = "2026-12-09T00:00:00Z") => ({
    lastReadAt, unreadCount, here: [], away: [], agentCount: 0,
  });
  const setVisibility = (v: "visible" | "hidden") =>
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
  afterEach(() => setVisibility("visible"));

  it("marks a missed message read when the reconnect refresh reaches a reader at the newest message", async () => {
    mount();
    await flush();
    await reconnect();
    actions.touchTeamChat.mockClear();
    actions.loadTeamChat.mockResolvedValueOnce([...rows(30), row(30)]);
    await reconnect();
    await flush();
    expect(text("count")).toBe("31");
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", expect.stringMatching(/^m\d+/));
    // The server now counts from the saved read time: nothing unread after closing.
    actions.getTeamChatSummary.mockResolvedValue(summary(0, "2026-12-10T10:30:00Z"));
    fireEvent.click(screen.getByText("close"));
    await flush();
    expect(text("unread")).toBe("0");
  });

  it("does not mark anything read for a reader scrolled up", async () => {
    mount();
    await flush();
    list().scrollTop = 500;
    fireEvent.scroll(list());
    await reconnect();
    actions.touchTeamChat.mockClear();
    actions.loadTeamChat.mockResolvedValueOnce([...rows(30), row(30)]);
    await reconnect();
    await flush();
    expect(actions.touchTeamChat).not.toHaveBeenCalledWith("idea", expect.anything());
    actions.getTeamChatSummary.mockResolvedValue(summary(1));
    fireEvent.click(screen.getByText("close"));
    await flush();
    expect(text("unread")).toBe("1");
  });

  it("does not mark anything read while the tab is hidden, and does when it returns", async () => {
    mount();
    await flush();
    await reconnect();
    setVisibility("hidden");
    actions.touchTeamChat.mockClear();
    actions.loadTeamChat.mockResolvedValueOnce([...rows(30), row(30)]);
    await reconnect();
    await flush();
    expect(actions.touchTeamChat).not.toHaveBeenCalled();
    setVisibility("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", expect.stringMatching(/^m\d+/));
  });

  it("fetches the unread number once more when a message lands while it is being fetched", async () => {
    mount({ open: false, unread: 0 });
    await flush();
    const slow = deferred<ReturnType<typeof summary>>();
    actions.getTeamChatSummary.mockReset();
    actions.getTeamChatSummary.mockReturnValueOnce(slow.promise).mockResolvedValue(summary(1));
    await reconnect();
    await reconnect(); // closed reconnect: fetches the count
    await incoming(row(40)); // lands while the count is still being fetched
    await act(async () => { slow.resolve(summary(0)); });
    await flush();
    expect(actions.getTeamChatSummary).toHaveBeenCalledTimes(2);
    expect(text("unread")).toBe("1");
  });

  it("keeps the loaded messages when the first load succeeds and a second one started during it fails", async () => {
    const first = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(first.promise);
    mount();
    await flush();
    await reconnect(); // first connection
    const second = deferred<ReturnType<typeof rows>>();
    actions.loadTeamChat.mockReturnValueOnce(second.promise);
    await reconnect(); // second load starts while the first is running
    await act(async () => { first.resolve(rows(30)); });
    await act(async () => { second.reject(new Error("offline")); });
    await flush();
    expect(text("state")).toBe("ready");
    expect(text("count")).toBe("30");
    expect(screen.queryByText(/Could not load the chat/)).toBeNull();
  });

  it("offers Load older when the chat was empty and more than 50 were missed", async () => {
    actions.loadTeamChat.mockResolvedValueOnce([]);
    mount();
    await flush();
    expect(screen.queryByText(/Load older/i)).toBeNull();
    await reconnect();
    actions.loadTeamChat.mockResolvedValueOnce(rows(50));
    await reconnect();
    await flush();
    expect(screen.getByText(/Load older/i)).toBeTruthy();
  });

  it("shows the friendly sentence, not the server's text, when a refresh or the first load fails", async () => {
    mount();
    await flush();
    await reconnect();
    actions.loadTeamChat.mockRejectedValueOnce(new Error("An error occurred in the Server Components render"));
    await reconnect();
    await flush();
    expect(toast.error).toHaveBeenCalledWith("Could not refresh the chat");
  });
});

describe("card 1144 small fixes", () => {
  const setVisibility = (v: "visible" | "hidden") =>
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
  afterEach(() => setVisibility("visible"));

  it("a. the first message in an empty chat that was opened and closed is kept, unread, and shown on reopening", async () => {
    actions.loadTeamChat.mockResolvedValue([]);
    mount();
    await flush();
    expect(text("state")).toBe("ready");
    expect(text("count")).toBe("0");
    fireEvent.click(screen.getByText("close"));
    await flush();
    await incoming(row(1));
    expect(text("unread")).toBe("1");
    expect(text("count")).toBe("1");
    fireEvent.click(screen.getByText("open"));
    await flush();
    expect(text("count")).toBe("1");
    expect(screen.getByText("hello 1")).toBeTruthy();
  });

  it("b. a message arriving while the tab is hidden counts as unread and is marked read only on return", async () => {
    mount();
    await flush();
    await reconnect();
    setVisibility("hidden");
    actions.touchTeamChat.mockClear();
    await incoming(row(30));
    expect(actions.touchTeamChat).not.toHaveBeenCalledWith("idea", expect.anything());
    expect(text("unread")).toBe("1");
    setVisibility("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", expect.stringMatching(/^m\d+/));
    await flush();
    expect(text("unread")).toBe("0");
  });

  it("b. a message arriving in a visible tab at the newest message is still marked read at once", async () => {
    mount();
    await flush();
    await reconnect();
    actions.touchTeamChat.mockClear();
    await incoming(row(30));
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", expect.stringMatching(/^m\d+/));
    expect(text("unread")).toBe("0");
  });
});

describe("a live event that never arrives (15 Dec)", () => {
  const beatSummary = (unreadCount: number, newestId: string | null) => ({
    lastReadAt: "2026-12-09T00:00:00Z", unreadCount, here: [], away: [], agentCount: 0,
    newest: newestId ? { id: newestId, created_at: "2026-12-10T10:30:00Z" } : null,
  });
  const beat = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
  afterEach(() => vi.useRealTimers());

  it("loads the missed message by itself and marks read only what it now holds", async () => {
    mount();
    await flush();
    expect(text("count")).toBe("30");
    actions.touchTeamChat.mockClear();
    // The live event for m030 never fires. The server knows about it.
    actions.getTeamChatSummary.mockResolvedValue(beatSummary(1, "m030"));
    actions.loadTeamChat.mockResolvedValue([...rows(30), row(30)]);
    await beat();
    expect(text("count")).toBe("31");
    const calls = actions.touchTeamChat.mock.calls;
    // Never "read up to now" and never an id the browser did not hold at that moment.
    expect(calls.every(([, id]) => id === undefined || /^m\d+$/.test(id))).toBe(true);
    expect(calls.some(([, id]) => id === true)).toBe(false);
    expect(calls.at(-1)).toEqual(["idea", "m030"]);
  });

  it("does not mark a message read that failed to load, and keeps the number honest", async () => {
    mount();
    await flush();
    actions.touchTeamChat.mockClear();
    actions.getTeamChatSummary.mockResolvedValue(beatSummary(1, "m030"));
    actions.loadTeamChat.mockRejectedValue(new Error("down"));
    await beat();
    expect(text("count")).toBe("30");
    for (const [, id] of actions.touchTeamChat.mock.calls) expect(id).not.toBe("m030");
  });

  it("recovers for a reader scrolled up without moving them, marks nothing and shows the real unread number", async () => {
    mount();
    await flush();
    list().scrollTop = 500;
    fireEvent.scroll(list());
    actions.touchTeamChat.mockClear();
    actions.getTeamChatSummary.mockResolvedValue(beatSummary(1, "m030"));
    actions.loadTeamChat.mockResolvedValue([...rows(30), row(30)]);
    await beat();
    expect(text("count")).toBe("31");
    expect(list().scrollTop).toBe(500);
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", undefined);
    expect(text("unread")).toBe("1");
  });

  it("an empty chat marks nothing read", async () => {
    actions.loadTeamChat.mockResolvedValue([]);
    mount();
    await flush();
    actions.touchTeamChat.mockClear();
    actions.getTeamChatSummary.mockResolvedValue(beatSummary(0, null));
    await beat();
    expect(actions.touchTeamChat).toHaveBeenCalledWith("idea", undefined);
  });

  it("when nothing newer exists it loads nothing", async () => {
    mount();
    await flush();
    actions.loadTeamChat.mockClear();
    actions.getTeamChatSummary.mockResolvedValue(beatSummary(0, "m029"));
    await beat();
    expect(actions.loadTeamChat).not.toHaveBeenCalled();
  });
});
