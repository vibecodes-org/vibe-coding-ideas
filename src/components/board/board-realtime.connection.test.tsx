// Card 1202: a board left open showed "working" for a step that had already failed.
// These run the real live-update client against a stand-in server, because the fault was in how
// the board and that client both tried to repair the same dropped connection.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { createClient } from "@supabase/supabase-js";

const TOPIC = "realtime:board-idea-1";
type Binding = { event: string; schema: string; table: string; filter?: string };

/** The server's side of the live connection: answers joins, and only tells joined pages about changes. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static accepting = true;
  readyState = 0;
  binaryType = "";
  onopen: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  bindings = new Map<string, Binding[]>();
  joinRefs = new Map<string, string>();

  constructor() {
    FakeSocket.all.push(this);
    setTimeout(() => (FakeSocket.accepting ? this.open() : this.drop()), 20);
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.bindings.clear();
    this.onclose?.({ code: 1006, reason: "", wasClean: false });
  }
  close() {
    this.drop();
  }
  push(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  send(raw: string) {
    const [joinRef, ref, topic, event, payload] = JSON.parse(raw) as [string, string, string, string, { config?: { postgres_changes?: Binding[] } }];
    const reply = (response: unknown) =>
      setTimeout(() => this.readyState === 1 && this.push([joinRef, ref, topic, "phx_reply", { status: "ok", response }]), 20);
    if (event === "phx_join") {
      const wanted = payload.config?.postgres_changes ?? [];
      this.bindings.set(topic, wanted);
      this.joinRefs.set(topic, joinRef);
      reply({ postgres_changes: wanted.map((b, i) => ({ id: i + 1, ...b })) });
    } else {
      // Like the real server, a leave only counts for the join it belongs to.
      if (event === "phx_leave" && this.joinRefs.get(topic) === joinRef) this.bindings.delete(topic);
      reply({});
    }
  }
}
const server = {
  current: () => FakeSocket.all.at(-1)!,
  /** The server ends the page's channel while the connection itself stays up. */
  endChannel(event: string) {
    const socket = server.current();
    const joinRef = socket.joinRefs.get(TOPIC);
    socket.bindings.delete(TOPIC);
    socket.push([joinRef, null, TOPIC, event, {}]);
  },
  /** A card's row changed in the database. Pages that are not connected never hear of it. */
  cardChanged(id: string) {
    const socket = server.current();
    const bindings = socket.readyState === 1 ? socket.bindings.get(TOPIC) : undefined;
    const at = bindings?.findIndex((b) => b.table === "board_tasks") ?? -1;
    if (at < 0) return false;
    const data = {
      type: "UPDATE", schema: "public", table: "board_tasks", commit_timestamp: "2027-01-02T13:36:53Z", errors: null,
      columns: [{ name: "id", type: "text" }, { name: "idea_id", type: "text" }],
      record: { id, idea_id: "idea-1" }, old_record: { id },
    };
    socket.push([null, null, TOPIC, "postgres_changes", { ids: [at + 1], data }]);
    return true;
  },
};

const mockRefreshBoard = vi.fn((_ideaId: string, _ids?: string[]) => Promise.resolve(true));
vi.mock("./board-refresh-registry", () => ({
  refreshBoard: (ideaId: string, ids?: string[]) => mockRefreshBoard(ideaId, ids),
}));
let client: ReturnType<typeof createClient>;
vi.mock("@/lib/supabase/client", () => ({ createClient: () => client }));

/** The small "what changed since this page was made" question, answered by `changedSince`. */
let changedSince: { data: { id: string }[] | null; error: { message: string } | null };
const asked: string[] = [];

import { BoardRealtime } from "./board-realtime";

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const setVisibility = (v: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};
async function openBoard(madeAgoMs = 0) {
  render(<BoardRealtime ideaId="idea-1" taskIds={["t1", "t2"]} renderedAt={Date.now() - madeAgoMs} />);
  await wait(1000);
  expect(server.current().bindings.has(TOPIC)).toBe(true);
}
const fetchedFull = () => mockRefreshBoard.mock.calls.filter(([, ids]) => ids === undefined).length;
const fetchedCard = (id: string) => mockRefreshBoard.mock.calls.some(([, ids]) => ids?.includes(id));

describe("BoardRealtime on a real live connection", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2027-01-02T13:32:18Z") });
    mockRefreshBoard.mockClear();
    mockRefreshBoard.mockResolvedValue(true);
    FakeSocket.all = [];
    FakeSocket.accepting = true;
    asked.length = 0;
    changedSince = { data: [], error: null };
    client = createClient("http://localhost:54321", "test-anon-key", {
      realtime: { transport: FakeSocket as never },
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input) => {
          asked.push(decodeURIComponent(String(input)));
          return changedSince.error
            ? new Response(JSON.stringify(changedSince.error), { status: 500 })
            : new Response(JSON.stringify(changedSince.data), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
    });
  });
  afterEach(() => {
    cleanup();
    setVisibility("visible");
    vi.useRealTimers();
  });

  it("shows a change made while the connection was down as soon as it is back", async () => {
    await openBoard();
    server.current().drop();
    expect(server.cardChanged("t1")).toBe(false); // nobody was listening
    await wait(5000);
    expect(server.current().bindings.has(TOPIC)).toBe(true);
    expect(fetchedFull()).toBe(1);
  });

  it("hears every change after the connection is back", async () => {
    await openBoard();
    server.current().drop();
    for (let s = 1; s <= 30; s++) {
      await wait(1000);
      if (s < 4) continue;
      expect(server.cardChanged("t2"), `still listening ${s}s after the drop`).toBe(true);
    }
    await wait(3000);
    expect(fetchedCard("t2")).toBe(true);
  });

  it("catches up when the connection was down for minutes, as on a laptop that slept", async () => {
    await openBoard();
    FakeSocket.accepting = false;
    server.current().drop();
    await wait(5 * 60_000);
    expect(mockRefreshBoard).not.toHaveBeenCalled();
    FakeSocket.accepting = true;
    await wait(45_000);
    expect(fetchedFull()).toBe(1);
    expect(server.cardChanged("t2")).toBe(true);
  });

  it("keeps listening when the server restarts the board's channel on a good connection", async () => {
    await openBoard();
    server.endChannel("phx_error");
    expect(server.cardChanged("t1")).toBe(false); // missed during the restart
    await wait(1500);
    expect(fetchedFull()).toBe(1);
    for (let s = 2; s <= 40; s++) {
      await wait(1000);
      expect(server.cardChanged("t2"), `still listening ${s}s after the restart`).toBe(true);
    }
  });

  it("joins again when the server closes the board's channel", async () => {
    await openBoard();
    server.endChannel("phx_close");
    await wait(5000);
    expect(fetchedFull()).toBe(1);
    expect(server.cardChanged("t2")).toBe(true);
  });

  it.each(["drop", "phx_error", "phx_close"])("stops listening when the board is left, after a %s, and listens again when it is reopened", async (how) => {
    await openBoard();
    if (how === "drop") server.current().drop();
    else server.endChannel(how);
    await wait(40_000);
    cleanup();
    await wait(1000);
    expect(server.cardChanged("t1")).toBe(false);
    expect(client.getChannels()).toHaveLength(0);
    mockRefreshBoard.mockClear();
    await openBoard();
    expect(server.cardChanged("t2")).toBe(true);
    await wait(1000);
    expect(mockRefreshBoard.mock.calls).toEqual([["idea-1", ["t2"]]]);
  });

  it("fetches nothing while hidden and catches up once when shown, after a drop in the background", async () => {
    await openBoard();
    setVisibility("hidden");
    server.current().drop();
    await wait(60_000);
    expect(mockRefreshBoard).not.toHaveBeenCalled();
    setVisibility("visible");
    await wait(0);
    expect(mockRefreshBoard.mock.calls).toEqual([["idea-1", undefined]]);
  });

  it("fetches a card that changed between the page being made and the connection being ready", async () => {
    changedSince = { data: [{ id: "t1" }], error: null };
    await openBoard();
    await wait(1000);
    expect(mockRefreshBoard.mock.calls).toEqual([["idea-1", ["t1"]]]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("idea_id=eq.idea-1");
    // Last activity is a separate time: a card whose agent only posted a note has no newer updated_at.
    expect(asked[0]).toContain("or=(updated_at.gte.2027-01-02T13:32:13.000Z,last_activity_at.gte.2027-01-02T13:32:13.000Z)");
  });

  it("fetches no cards on an ordinary load where nothing changed", async () => {
    await openBoard();
    await wait(10_000);
    expect(mockRefreshBoard).not.toHaveBeenCalled();
  });

  it("loads the board again when Back shows a copy of the page made earlier", async () => {
    await openBoard(11 * 60_000);
    await wait(1000);
    expect(mockRefreshBoard.mock.calls).toEqual([["idea-1", undefined]]);
    expect(asked).toHaveLength(0);
  });

  it("loads the board again when it can't tell what changed", async () => {
    changedSince = { data: null, error: { message: "no answer" } };
    await openBoard();
    await wait(1000);
    expect(mockRefreshBoard.mock.calls).toEqual([["idea-1", undefined]]);
  });

  it("asks again for a change whose fetch failed", async () => {
    await openBoard();
    mockRefreshBoard.mockResolvedValueOnce(false);
    server.cardChanged("t1");
    await wait(1000);
    expect(mockRefreshBoard).toHaveBeenCalledTimes(1);
    await wait(15_000);
    expect(mockRefreshBoard.mock.calls).toEqual([["idea-1", ["t1"]], ["idea-1", ["t1"]]]);
    await wait(60_000);
    expect(mockRefreshBoard).toHaveBeenCalledTimes(2);
  });
});
