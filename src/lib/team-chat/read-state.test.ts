import { describe, it, expect } from "vitest";
import { recordChatPresence, tsKey, MAX_HELD_IDS } from "./read-state";
import { fakeChatDb, type FakeMessage } from "./fake-chat-db";

const IDEA = "idea";
const msg = (n: number, created_at?: string, idea = IDEA): FakeMessage => ({
  id: `m${String(n).padStart(4, "0")}`,
  idea_id: idea,
  created_at: created_at ?? `2026-12-10T10:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.${String(n).padStart(6, "0")}+00:00`,
});
const ids = (ms: FakeMessage[]) => ms.map((m) => m.id);
const BASE = "2026-12-09T00:00:00+00:00";

function setup(messages: FakeMessage[], lastRead: string | null = BASE) {
  const db = fakeChatDb({ messages, lastRead });
  const read = () => db.state.reads[0].last_read_at;
  const run = (claim: Parameters<typeof recordChatPresence>[1]["claim"]) =>
    recordChatPresence(db.client, { ideaId: IDEA, userId: "me", claim });
  return { db, read, run };
}

describe("tsKey", () => {
  it("orders stored times with different fraction lengths", () => {
    expect(tsKey("2026-12-15T21:11:15.47+00:00")).toBeLessThan(tsKey("2026-12-15T21:11:15.470512+00:00"));
    expect(tsKey("2026-12-15T21:11:15+00:00")).toBeLessThan(tsKey("2026-12-15T21:11:15.000001+00:00"));
    expect(tsKey("2026-12-15T21:11:15.470512+00:00")).toBe(tsKey("2026-12-15T21:11:15.470512+00:00"));
  });
});

describe("recordChatPresence read rule", () => {
  const five = [0, 1, 2, 3, 4].map((n) => msg(n));

  it("marks read up to the newest held message when nothing is missing, to the stored microsecond", async () => {
    const { read, run } = setup(five);
    const r = await run({ upToMessageId: "m0004", heldIds: ids(five), mark: true });
    expect(r).toEqual({ readUpToId: "m0004", gap: false, missingAt: null });
    expect(read()).toBe(five[4].created_at);
  });

  it("stops before the first message the browser does not hold, and says so", async () => {
    const { read, run } = setup(five);
    const held = ["m0000", "m0001", "m0003", "m0004"];
    const r = await run({ upToMessageId: "m0004", heldIds: held, mark: true });
    expect(r).toEqual({ readUpToId: "m0001", gap: true, missingAt: five[2].created_at });
    expect(read()).toBe(five[1].created_at);
  });

  it("marks nothing when the very first unread message is missing", async () => {
    const { read, run } = setup(five);
    const r = await run({ upToMessageId: "m0004", heldIds: ["m0004"], mark: true });
    expect(r).toMatchObject({ readUpToId: null, gap: true });
    expect(read()).toBe(BASE);
  });

  it("does not pass a missing message that shares its stored time with a held one", async () => {
    const same = "2026-12-10T10:00:01.500000+00:00";
    const ms = [msg(0), { ...msg(1, same) }, { ...msg(2, same) }, msg(3)];
    const { read, run } = setup(ms);
    // m0002 is missing and sorts after the held m0001 with the same time, so the read time must
    // step back before the tie, to m0000.
    const r = await run({ upToMessageId: "m0003", heldIds: ["m0000", "m0001", "m0003"], mark: true });
    expect(r.gap).toBe(true);
    expect(r.readUpToId).toBe("m0000");
    expect(read()).toBe(ms[0].created_at);
  });

  it("with mark false it reports the gap and moves nothing", async () => {
    const { read, run } = setup(five);
    const r = await run({ upToMessageId: "m0004", heldIds: ["m0000", "m0004"], mark: false });
    expect(r).toMatchObject({ readUpToId: null, gap: true });
    expect(read()).toBe(BASE);
  });

  it("checks only from the floor up: an unread backlog older than the first page still clears", async () => {
    const backlog = Array.from({ length: 120 }, (_, i) => msg(i));
    const heldMs = backlog.slice(-50);
    const { read, run } = setup(backlog);
    const r = await run({ upToMessageId: "m0119", heldIds: ids(heldMs), floorId: "m0070", mark: true });
    expect(r).toMatchObject({ readUpToId: "m0119", gap: false });
    expect(read()).toBe(backlog[119].created_at);
  });

  it("without a floor the whole unread stretch must be held", async () => {
    const backlog = Array.from({ length: 120 }, (_, i) => msg(i));
    const { read, run } = setup(backlog);
    const r = await run({ upToMessageId: "m0119", heldIds: ids(backlog.slice(-50)), mark: true });
    expect(r.gap).toBe(true);
    expect(read()).toBe(BASE);
  });

  it("only moves forward: an older claim from a tab that is behind changes nothing", async () => {
    const { read, run } = setup(five, five[3].created_at);
    const r = await run({ upToMessageId: "m0002", heldIds: ids(five.slice(0, 3)), mark: true });
    expect(r).toMatchObject({ readUpToId: null, gap: false });
    expect(read()).toBe(five[3].created_at);
  });

  it("a message newer than the held newest is not covered", async () => {
    const { read, run } = setup(five);
    await run({ upToMessageId: "m0002", heldIds: ids(five.slice(0, 3)), mark: true });
    expect(read()).toBe(five[2].created_at);
  });

  it("refuses a newest message that is not among the held ids, too many ids, and a message of another project", async () => {
    const { run } = setup([...five, msg(9, undefined, "other")]);
    await expect(run({ upToMessageId: "m0004", heldIds: ["m0001"], mark: true })).rejects.toThrow(/one you hold/);
    const many = Array.from({ length: MAX_HELD_IDS + 1 }, (_, i) => `x${i}`);
    await expect(run({ upToMessageId: "x0", heldIds: many, mark: true })).rejects.toThrow(/too many/);
    await expect(run({ upToMessageId: "m0009", heldIds: ["m0009"], mark: true })).rejects.toThrow(/not in this chat/);
    await expect(run({ upToMessageId: "m0004", heldIds: ["m0004"], floorId: "m0009", mark: true })).rejects.toThrow(/not in this chat/);
  });

  it("a claim with no ids saves presence only", async () => {
    const { db, read, run } = setup(five);
    expect(await run(undefined)).toEqual({ readUpToId: null, gap: false, missingAt: null });
    expect(read()).toBe(BASE);
    expect(db.state.log.some((l) => l.op === "update")).toBe(false);
  });

  it("saves with a forward-only filter, so a tab that is behind cannot move the read time back", async () => {
    const { db, run } = setup(five);
    await run({ upToMessageId: "m0004", heldIds: ids(five), mark: true });
    const update = db.state.log.find((l) => l.table === "team_chat_reads" && l.op === "update");
    expect(update?.filters).toContain("lt:last_read_at");
  });

  it("reads at most one page more than the id cap", async () => {
    const lots = Array.from({ length: 500 }, (_, i) => msg(i));
    const { db, run } = setup(lots);
    const r = await run({ upToMessageId: "m0499", heldIds: ids(lots.slice(-MAX_HELD_IDS)), mark: true });
    // The first row after the read time is not held, so this is a gap, found within the cap.
    expect(r).toMatchObject({ gap: true, readUpToId: null });
    const reads = db.state.log.filter((l) => l.table === "team_chat_messages" && l.filters.includes("gt:created_at"));
    expect(reads).toHaveLength(1);
    expect(reads[0].returned).toBe(MAX_HELD_IDS + 1);
  });
});
