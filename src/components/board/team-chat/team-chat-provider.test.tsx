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
  listMyChatSessions: vi.fn().mockResolvedValue({ ok: true, sessions: [] }),
  getMyChatAppGuess: vi.fn().mockResolvedValue({ ok: true, recentEnough: false }),
  getChatSessionNames: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/actions/team-chat", () => actions);

const realtime = vi.hoisted(() => ({
  onChange: null as null | ((payload: unknown) => void),
  onStatus: null as null | ((status: string) => void),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    // Only the messages channel drives these tests; the hand-over status channel is a quiet stub.
    const make = (live: boolean) => {
      const channel = {
        on: (_e: string, _f: unknown, cb: (payload: unknown) => void) => {
          if (live) realtime.onChange = cb;
          return channel;
        },
        subscribe: (cb?: (status: string) => void) => {
          if (live && cb) realtime.onStatus = cb;
          return channel;
        },
      };
      return channel;
    };
    const rows = {
      select: () => rows,
      eq: () => rows,
      order: () => rows,
      limit: () => Promise.resolve({ data: [], error: null }),
    };
    return { channel: (name: string) => make(name.startsWith("team-chat:")), removeChannel: vi.fn(), from: () => rows };
  },
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { recordChatPresence } from "@/lib/team-chat/read-state";
import { fakeChatDb } from "@/lib/team-chat/fake-chat-db";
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
      <button onClick={() => void c.send("my reply")}>send</button>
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

function mount(opts: { open?: boolean; unread?: number; keepSummary?: boolean } = {}) {
  window.localStorage.setItem("vc-team-chat-open:idea", opts.open === false ? "0" : "1");
  if (!opts.keepSummary) {
    actions.getTeamChatSummary.mockResolvedValue({
      lastReadAt: "2026-12-09T00:00:00Z", unreadCount: opts.unread ?? 0, here: [], away: [], agentCount: 0,
    });
  }
  return render(
    <TeamChatProvider ideaId="idea" currentUserId="me" isOwner mentionable={[me, priya]} cards={[]}>
      <Probe />
      <TeamChatPanel />
    </TeamChatProvider>
  );
}

// Ids the browser asked to be marked read up to (calls that would move the read time).
const markedUpTo = (): string[] =>
  actions.touchTeamChat.mock.calls.filter((c) => c[1]?.mark).map((c) => c[1].upToMessageId as string);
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
  actions.touchTeamChat.mockResolvedValue({ readUpToId: null, gap: false, missingAt: null });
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
    expect(markedUpTo()).toContain("m039");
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
  it("my own Telegram message counts as unread while closed, and opening the chat clears it", async () => {
    mount({ open: false, unread: 0 });
    await flush();
    await incoming({ ...row(30, "me"), posted_via: "telegram" } as never);
    expect(text("unread")).toBe("1");
    await incoming({ ...row(31, "me"), posted_via: "board" } as never);
    expect(text("unread")).toBe("1");
    fireEvent.click(screen.getByText("open"));
    await flush();
    expect(text("unread")).toBe("0");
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
    expect(markedUpTo()).toContain("m030");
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
    expect(markedUpTo()).toContain("m030");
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
    expect(markedUpTo()).toEqual([]);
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
    expect(markedUpTo()).toContain("m030");
  });

  it("the here-now beat refreshes the unread number while the chat is closed, and marks nothing read", async () => {
    mount({ open: false, unread: 0 });
    await flush();
    expect(text("unread")).toBe("0");
    actions.touchTeamChat.mockClear();
    actions.getTeamChatSummary.mockResolvedValue(summary(2));
    // A summary read in the last few seconds is not repeated (card 1174); this tab came back later.
    const realNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(realNow + 20_000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await flush();
    nowSpy.mockRestore();
    expect(text("unread")).toBe("2");
    expect(markedUpTo()).toEqual([]);
    // A hidden tab does not ask.
    setVisibility("hidden");
    actions.getTeamChatSummary.mockClear();
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(actions.getTeamChatSummary).not.toHaveBeenCalled();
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
    expect(markedUpTo()).toEqual([]);
    expect(text("unread")).toBe("1");
    setVisibility("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(markedUpTo()).toContain("m030");
    await flush();
    expect(text("unread")).toBe("0");
  });

  it("b. a message arriving in a visible tab at the newest message is still marked read at once", async () => {
    mount();
    await flush();
    await reconnect();
    actions.touchTeamChat.mockClear();
    await incoming(row(30));
    expect(markedUpTo()).toContain("m030");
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
    // Never an id the browser did not hold at that moment: the last mark is the loaded m030.
    expect(markedUpTo().at(-1)).toBe("m030");
    expect(markedUpTo().every((id) => /^m0(0\d|1\d|2\d|30)$/.test(id))).toBe(true);
  });

  it("does not mark a message read that failed to load, and keeps the number honest", async () => {
    mount();
    await flush();
    actions.touchTeamChat.mockClear();
    actions.getTeamChatSummary.mockResolvedValue(beatSummary(1, "m030"));
    actions.loadTeamChat.mockRejectedValue(new Error("down"));
    await beat();
    expect(text("count")).toBe("30");
    expect(markedUpTo()).not.toContain("m030");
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
    expect(markedUpTo()).toEqual([]);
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

// A server that applies the real read rule (recordChatPresence on an in-memory copy of the two
// tables) instead of answering yes to everything. "violations" collects any message the read time
// passed that the browser had not said it held in that same call.
describe("a missed message, with a server that applies the real rule", () => {
  const wrow = (i: number, author = "p") => ({
    id: `m${String(i).padStart(4, "0")}`, idea_id: "idea", author_id: author, body: `hello ${i}`, mentions: [],
    posted_via: "board", created_at: new Date(Date.UTC(2026, 11, 10, 10, 0, i)).toISOString(),
    edited_at: null, deleted_at: null,
  });
  const setVisibility = (v: "visible" | "hidden") =>
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
  const beat = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

  let db: ReturnType<typeof fakeChatDb>;
  let violations: string[];
  const readTime = () => db.state.reads[0].last_read_at as string;
  const post = (i: number, author = "p") => {
    const r = wrow(i, author);
    db.state.messages.push(r);
    return r;
  };

  function world(n: number) {
    db = fakeChatDb({ messages: Array.from({ length: n }, (_, i) => wrow(i)), lastRead: wrow(n - 1).created_at });
    violations = [];
    const all = () => db.state.messages as unknown as ReturnType<typeof wrow>[];
    actions.touchTeamChat.mockImplementation(async (ideaId: string, claim?: { heldIds: string[] }) => {
      const before = readTime();
      const res = await recordChatPresence(db.client, { ideaId, userId: "me", claim: claim as never });
      const after = readTime();
      for (const m of all()) {
        if (m.created_at > before && m.created_at <= after && !claim?.heldIds.includes(m.id)) violations.push(m.id);
      }
      return res;
    });
    actions.loadTeamChat.mockImplementation(async (_i: string, before?: string) =>
      all().filter((m) => !before || m.created_at < before).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).slice(-50)
    );
    actions.getTeamChatSummary.mockImplementation(async () => {
      const last = readTime();
      const sorted = [...all()].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      const newest = sorted.at(-1);
      return {
        lastReadAt: last, here: [], away: [], agentCount: 0,
        unreadCount: all().filter((m) => m.author_id !== "me" && m.created_at > last).length,
        newest: newest ? { id: newest.id, created_at: newest.created_at } : null,
      };
    });
    actions.sendTeamChatMessage.mockImplementation(async () => ({ ok: true, message: post(n + 1000, "me"), notifyFailed: false }));
  }
  beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
  afterEach(() => {
    vi.useRealTimers();
    setVisibility("visible");
  });

  it("a message watched arriving live at the newest message is marked read at once, up to that message", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    const b = post(30);
    await incoming(b as never);
    await flush();
    expect(markedUpTo().at(-1)).toBe("m0030");
    expect(readTime()).toBe(b.created_at);
    expect(text("unread")).toBe("0");
    expect(violations).toEqual([]);
  });

  it("missed A, then live B: A is loaded without a reload and is never marked read unloaded", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    const a = post(30); // the live event for A never arrives
    const b = post(31);
    await incoming(b as never);
    await flush();
    expect(text("count")).toBe("32");
    expect(screen.getByText("hello 30")).toBeTruthy();
    expect(readTime()).toBe(b.created_at);
    expect(violations).toEqual([]);
    expect(a.id).toBe("m0030");
  });

  it("missed A, then my own reply: A is loaded at the next beat and never marked read unloaded", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    post(30); // missed
    fireEvent.click(screen.getByText("send"));
    await flush();
    expect(text("count")).toBe("31");
    await beat();
    await flush();
    expect(text("count")).toBe("32");
    expect(screen.getByText("hello 30")).toBeTruthy();
    expect(violations).toEqual([]);
    expect(readTime()).toBe(db.state.messages.at(-1)!.created_at);
  });

  it("more than one page missed: every page is loaded, and nothing unloaded is marked read", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    for (let i = 30; i < 100; i++) post(i); // 70 missed
    const b = post(100);
    actions.loadTeamChat.mockClear();
    await incoming(b as never);
    await flush();
    expect(text("count")).toBe("101");
    expect(actions.loadTeamChat).toHaveBeenCalledTimes(2);
    expect(violations).toEqual([]);
    expect(readTime()).toBe(b.created_at);
  });

  it("a gap too long to fill stops at the page cap, marks nothing past it, and does not retry for ever", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    for (let i = 30; i < 700; i++) post(i);
    const b = post(700);
    actions.loadTeamChat.mockClear();
    await incoming(b as never);
    await flush();
    expect(actions.loadTeamChat.mock.calls.length).toBe(10);
    expect(text("count")).toBe("530"); // 30 held, plus the newest 500 of the 671 missed
    expect(violations).toEqual([]);
    expect(readTime()).toBe(wrow(29).created_at); // A, the first missed one, is still unread
    const calls = actions.loadTeamChat.mock.calls.length;
    await beat();
    await beat();
    await flush();
    expect(actions.loadTeamChat.mock.calls.length).toBe(calls);
  });

  it("a scrolled-up reader gets the missed message without being moved, and nothing is marked read", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    list().scrollTop = 500;
    fireEvent.scroll(list());
    actions.touchTeamChat.mockClear();
    post(30);
    post(31);
    await incoming(wrow(31) as never);
    await beat();
    await flush();
    expect(text("count")).toBe("32");
    expect(list().scrollTop).toBe(500);
    expect(markedUpTo()).toEqual([]);
    expect(text("unread")).toBe("2");
  });

  it("a tab hidden while the missed message is loading marks nothing read", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    post(30);
    actions.touchTeamChat.mockClear();
    const before = readTime();
    // The tab is hidden while the missed message is being loaded.
    actions.loadTeamChat.mockImplementationOnce(async () => {
      setVisibility("hidden");
      return [...Array.from({ length: 30 }, (_, i) => wrow(i)), wrow(30)];
    });
    await beat();
    await flush();
    expect(text("count")).toBe("31");
    expect(actions.touchTeamChat.mock.calls.every((c) => !c[1]?.mark)).toBe(true);
    expect(markedUpTo()).toEqual([]);
    expect(readTime()).toBe(before);
  });

  it("a chat closed while the missed message is loading marks nothing read", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    post(30); // missed: the live event never arrives
    const b = post(31);
    actions.touchTeamChat.mockClear();
    const before = readTime();
    // B arrives live, the server finds A missing, and the chat is closed while A is loading.
    actions.loadTeamChat.mockImplementationOnce(async () => {
      fireEvent.click(screen.getByText("close"));
      return [...Array.from({ length: 30 }, (_, i) => wrow(i)), wrow(30), wrow(31)];
    });
    await incoming(b as never);
    await flush();
    expect(text("count")).toBe("32");
    expect(actions.touchTeamChat.mock.calls.filter((c) => c[1]?.mark)).toHaveLength(1); // the refused attempt only
    expect(markedUpTo()).toEqual(["m0031"]);
    expect(readTime()).toBe(before);
  });

  it("a reader who scrolls up while the missed message is loading marks nothing read", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    post(30); // missed: the live event never arrives
    const b = post(31);
    actions.touchTeamChat.mockClear();
    const before = readTime();
    actions.loadTeamChat.mockImplementationOnce(async () => {
      list().scrollTop = 500;
      fireEvent.scroll(list());
      return [...Array.from({ length: 30 }, (_, i) => wrow(i)), wrow(30), wrow(31)];
    });
    await incoming(b as never);
    await flush();
    expect(text("count")).toBe("32");
    expect(actions.touchTeamChat.mock.calls.filter((c) => c[1]?.mark)).toHaveLength(1);
    expect(readTime()).toBe(before);
  });

  it("a failed load does not zero the number and says so once, not at every beat", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    post(30);
    actions.touchTeamChat.mockClear();
    actions.loadTeamChat.mockRejectedValue(new Error("down"));
    await beat();
    await beat();
    await flush();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(text("unread")).toBe("1");
    expect(markedUpTo()).toEqual([]);
    expect(violations).toEqual([]);
  });

  it("a reader who reaches the newest message while a beat is saving is not put back to the old number", async () => {
    world(30);
    mount({ keepSummary: true });
    await flush();
    list().scrollTop = 500;
    fireEvent.scroll(list());
    post(30);
    // The beat's own save is slow; the reader scrolls to the newest message meanwhile.
    const slowSave = deferred<{ readUpToId: null; gap: boolean; missingAt: null }>();
    actions.touchTeamChat.mockImplementationOnce(() => slowSave.promise);
    const beating = beat();
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    list().scrollTop = MAX;
    fireEvent.scroll(list());
    await flush();
    expect(text("unread")).toBe("0");
    await act(async () => { slowSave.resolve({ readUpToId: null, gap: false, missingAt: null }); });
    await beating;
    await flush();
    expect(text("unread")).toBe("0");
  });
});


describe("talking about sessions when none is open (the app-version guess)", () => {
  function OfferProbe() {
    const c = useTeamChat();
    return (
      <div>
        <span data-testid="offered">{String(c.sessionsOffered)}</span>
        <span data-testid="can">{String(c.canMessageSessions)}</span>
      </div>
    );
  }
  const mountOffer = () =>
    render(
      <TeamChatProvider ideaId="idea" currentUserId="me" isOwner mentionable={[me, priya]} cards={[]}>
        <OfferProbe />
      </TeamChatProvider>
    );
  const open = (tool = "claude") => ({ sid: "s1", tool, label: tool, machine: "Mac", old: false });
  const oldOne = () => ({ sid: "old-claude", tool: "claude", label: "claude", machine: null, old: true });

  beforeEach(() => {
    actions.getTeamChatSummary.mockResolvedValue({ lastReadAt: null, unreadCount: 0, here: [], away: [], agentCount: 0 });
    actions.listMyChatSessions.mockResolvedValue({ ok: true, sessions: [] });
    actions.getMyChatAppGuess.mockResolvedValue({ ok: true, recentEnough: false });
  });
  afterEach(() => vi.useRealTimers());

  it("is offered when none is open and the newest app was recent enough", async () => {
    actions.getMyChatAppGuess.mockResolvedValue({ ok: true, recentEnough: true });
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("true");
    expect(text("can")).toBe("false");
  });

  it("is not offered when the newest app was too old", async () => {
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("false");
  });

  it.each([
    ["answers an error", () => actions.getMyChatAppGuess.mockResolvedValue({ ok: false, error: "x" })],
    ["throws", () => actions.getMyChatAppGuess.mockRejectedValue(new Error("offline"))],
  ])("keeps today's wording when the read %s", async (_n, arrange) => {
    arrange();
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("false");
  });

  it("does not offer when the list of open sessions could not be read, even with a good guess", async () => {
    actions.getMyChatAppGuess.mockResolvedValue({ ok: true, recentEnough: true });
    actions.listMyChatSessions.mockResolvedValue({ ok: false, error: "x" });
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("false");
  });

  it("lets an open session's own app decide: only an old one open is not offered, whatever the guess", async () => {
    actions.getMyChatAppGuess.mockResolvedValue({ ok: true, recentEnough: true });
    actions.listMyChatSessions.mockResolvedValue({ ok: true, sessions: [oldOne()] });
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("false");
  });

  it("an open session that can take a message is offered whatever the guess says", async () => {
    actions.listMyChatSessions.mockResolvedValue({ ok: true, sessions: [open()] });
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("true");
    expect(text("can")).toBe("true");
  });

  it("does not flicker when a session closes, nor when a later read fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    actions.getMyChatAppGuess.mockResolvedValue({ ok: true, recentEnough: true });
    actions.listMyChatSessions.mockResolvedValue({ ok: true, sessions: [open()] });
    mountOffer();
    await flush();
    await flush();
    expect(text("offered")).toBe("true");
    actions.listMyChatSessions.mockResolvedValue({ ok: true, sessions: [] });
    actions.getMyChatAppGuess.mockResolvedValue({ ok: false, error: "x" });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(text("can")).toBe("false");
    expect(text("offered")).toBe("true");
  });
});

describe("the tab name on a session's reply (card 1158 follow-up)", () => {
  afterEach(() => vi.useRealTimers());

  it("asks again a few seconds later when a live reply comes back unnamed, then shows the name", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    actions.getChatSessionNames.mockResolvedValueOnce({}).mockResolvedValueOnce({ m030: "Fix login" });
    mount();
    await flush();
    await incoming({ ...row(30, "me"), posted_via: "ai_session", session_tool: "claude" } as never);
    await flush();
    expect(actions.getChatSessionNames).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("· Fix login")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(actions.getChatSessionNames).toHaveBeenCalledTimes(2);
    expect(screen.getByText("· Fix login")).toBeTruthy();
    // Two tries at most: a reply with no name is not asked about again.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(actions.getChatSessionNames).toHaveBeenCalledTimes(2);
  });

  it("stops asking about a session that never gets a name, and picks up a later name with the next reply (e90cd22f)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    actions.getChatSessionNames.mockReset().mockResolvedValue({});
    mount();
    await flush();
    await incoming({ ...row(30, "me"), posted_via: "ai_session", session_tool: "claude" } as never);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(actions.getChatSessionNames).toHaveBeenCalledTimes(2);

    actions.getChatSessionNames.mockResolvedValue({ m030: "List sharing", m031: "List sharing" });
    await incoming({ ...row(31, "me"), posted_via: "ai_session", session_tool: "claude" } as never);
    await flush();
    expect(actions.getChatSessionNames).toHaveBeenCalledTimes(3);
    expect(actions.getChatSessionNames.mock.lastCall?.[1]).toEqual(["m030", "m031"]);
    expect(screen.getAllByText("· List sharing").length).toBeGreaterThan(0);
    actions.getChatSessionNames.mockReset().mockResolvedValue({});
  });
});
