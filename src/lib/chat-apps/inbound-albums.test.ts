import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { handleTelegramUpdate, type TelegramUpdate } from "./inbound";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/team-chat/post", () => ({ postTeamChatMessage: post }));
const savePics = vi.hoisted(() => vi.fn());
vi.mock("./telegram/inbound-pictures", async (orig) => ({ ...(await orig<typeof import("./telegram/inbound-pictures")>()), saveTelegramPictures: savePics }));
vi.mock("@/lib/team-chat/handover", () => ({ routeChatToSessions: vi.fn().mockResolvedValue([]) }));

const P1 = "11111111-1111-1111-1111-111111111111";
const P2 = "22222222-2222-2222-2222-222222222222";

type Row = Record<string, unknown>;

/**
 * A small working copy of the incoming-messages table: unique update ids, one leader per album
 * (the real database's unique index), filters that really filter, and the one-step "add a picture"
 * function. Everything else is a plain fixed answer.
 */
function world(projects: { id: string; title: string }[]) {
  const rows: Row[] = [];
  let n = 0;
  const matches = (r: Row, fs: [string, unknown][]) =>
    fs.every(([op, a]) => {
      if (op === "eq") return r[(a as string[])[0]] === (a as unknown[])[1];
      if (op === "gt" || op === "gte") return String(r[(a as string[])[0]] ?? "") >= String((a as string[])[1]);
      return true;
    });
  const base = fakeSupabase({
    tables: {
      chat_app_links: () => ({ data: { user_id: "u1", external_id: "7", blocked_at: null } }),
      ideas: () => ({ data: projects }),
      collaborators: () => ({ data: [] }),
      chat_app_mutes: () => ({ data: [] }),
      chat_app_deliveries: () => ({ data: null }),
      users: () => ({ data: { full_name: "Ann" } }),
    },
  });
  function table() {
    const call: FakeCall = { table: "chat_app_inbound", op: "select", filters: [] };
    let wantSelect = false;
    const chain: Record<string, unknown> = {};
    const run = (): { data?: unknown; error?: { message: string; code?: string } | null } => {
      if (call.op === "insert") {
        const p = call.payload as Row;
        if (rows.some((r) => r.update_id === p.update_id)) return { data: null, error: { message: "duplicate key chat_app_inbound_app_update_id_key", code: "23505" } };
        if (p.album_leader && rows.some((r) => r.album_leader && r.user_id === p.user_id && r.media_group_id === p.media_group_id)) {
          return { data: null, error: { message: "duplicate key value violates unique constraint chat_app_inbound_album_leader_idx", code: "23505" } };
        }
        const row: Row = { id: `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`, chat_message_id: `cm${n}`, state: "received", pictures: [], album_leader: false, body: null, idea_id: null, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3600_000).toISOString(), ...p };
        rows.push(row);
        return { data: row };
      }
      const hit = rows.filter((r) => matches(r, call.filters));
      if (call.op === "update") {
        for (const r of hit) Object.assign(r, call.payload);
        return { data: wantSelect ? (hit[0] ?? null) : null };
      }
      return { data: hit };
    };
    for (const op of ["select", "insert", "update"] as const) {
      chain[op] = (payload?: unknown) => {
        if (op === "select") wantSelect = true;
        else {
          call.op = op;
          call.payload = payload;
        }
        return chain;
      };
    }
    for (const f of ["eq", "gt", "gte", "or", "order", "limit", "in", "is", "neq"]) chain[f] = (...a: unknown[]) => (call.filters.push([f, a.length > 1 ? a : a[0]]), chain);
    const one = () => {
      const r = run();
      return Array.isArray(r.data) ? { ...r, data: r.data[0] ?? null } : r;
    };
    chain.maybeSingle = () => Promise.resolve(one());
    chain.single = chain.maybeSingle;
    chain.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej);
    return chain;
  }
  const client = {
    from: (t: string) => (t === "chat_app_inbound" ? table() : base.client.from(t as never)),
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name !== "append_inbound_album_picture") return base.client.rpc(name as never, args as never);
      const r = rows.find((x) => x.id === args.p_leader)!;
      const pics = r.pictures as { file_id: string }[];
      const ref = args.p_ref as { file_id: string };
      if (r.state !== "received" && r.state !== "awaiting_project") return Promise.resolve({ data: "closed", error: null });
      if (pics.some((p) => p.file_id === ref.file_id)) return Promise.resolve({ data: "appended", error: null });
      if (pics.length >= (args.p_max as number)) return Promise.resolve({ data: "full", error: null });
      r.pictures = [...pics, ref];
      return Promise.resolve({ data: "appended", error: null });
    },
    storage: base.client.storage,
  } as never;
  return { client, rows };
}

const photoUpdate = (id: number, fileId: string, caption?: string): TelegramUpdate => ({
  update_id: id,
  message: { message_id: id, from: { id: 7, first_name: "Ann" }, chat: { id: 7, type: "private" }, photo: [{ file_id: fileId, file_size: 100 }], media_group_id: "G1", ...(caption ? { caption } : {}) },
});
const press = (data: string, id: number) => ({ update_id: id, callback_query: { id: "cb", from: { id: 7 }, message: { message_id: 3, chat: { id: 7, type: "private" } }, data } }) as TelegramUpdate;
const mkCall = () => vi.fn(async (method: string, _args?: unknown) => (method === "sendMessage" ? { kind: "ok" as const, result: { message_id: 3 } } : { kind: "ok" as const, result: true }));
const sentText = (c: ReturnType<typeof mkCall>) => c.mock.calls.filter((x) => x[0] === "sendMessage").map((x) => (x[1] as { text: string }).text);
const posted = () => post.mock.calls.map((c) => c[1] as { ideaId: string; body: string; pictures: { name: string }[] });

beforeEach(() => {
  post.mockReset().mockResolvedValue({});
  let k = 0;
  savePics.mockReset().mockImplementation(async (_d, _c, _i, _u, refs: { file_id: string }[]) => refs.map((r) => ({ path: `i/u/${r.file_id}.jpg`, name: `${r.file_id}.jpg`, mime: "image/jpeg", size: ++k })));
});

describe("an album sent to the bot", () => {
  it("with one project on, posts one message per picture, the words on the first", async () => {
    const w = world([{ id: P1, title: "One" }]);
    const call = mkCall();
    await handleTelegramUpdate(w.client, photoUpdate(1, "a", "the roof"), call as never);
    await handleTelegramUpdate(w.client, photoUpdate(2, "b"), call as never);
    await handleTelegramUpdate(w.client, photoUpdate(3, "c"), call as never);
    expect(posted().map((p) => [p.ideaId, p.body, p.pictures.map((x) => x.name)])).toEqual([
      [P1, "the roof", ["a.jpg"]],
      [P1, "", ["b.jpg"]],
      [P1, "", ["c.jpg"]],
    ]);
  });

  it("with several projects on, asks once, then posts one message per picture after the answer", async () => {
    const w = world([{ id: P1, title: "One" }, { id: P2, title: "Two" }]);
    const call = mkCall();
    await handleTelegramUpdate(w.client, photoUpdate(1, "a", "the roof"), call as never);
    await handleTelegramUpdate(w.client, photoUpdate(2, "b"), call as never);
    await handleTelegramUpdate(w.client, photoUpdate(3, "c"), call as never);
    expect(sentText(call)).toEqual(["Which project is this for?"]);
    expect(post).not.toHaveBeenCalled();
    const leader = w.rows.find((r) => r.album_leader)!;
    expect((leader.pictures as unknown[]).length).toBe(3);
    await handleTelegramUpdate(w.client, press(`p:${leader.id}:${P2.slice(0, 8)}`, 9), call as never);
    expect(posted().map((p) => [p.ideaId, p.body, p.pictures.map((x) => x.name)])).toEqual([
      [P2, "the roof", ["a.jpg"]],
      [P2, "", ["b.jpg"]],
      [P2, "", ["c.jpg"]],
    ]);
    expect(sentText(call).at(-1)).toBeDefined();
    expect(call.mock.calls.some((c) => c[0] === "editMessageText" && String((c[1] as { text: string }).text).includes("with 3 pictures"))).toBe(true);
  });

  it("a picture that arrives while the first is still being handled joins it and asks nothing of its own", async () => {
    const w = world([{ id: P1, title: "One" }, { id: P2, title: "Two" }]);
    const call = mkCall();
    // All three updates start together; the database lets only one become the leader.
    await Promise.all([1, 2, 3].map((i) => handleTelegramUpdate(w.client, photoUpdate(i, `f${i}`), call as never)));
    expect(sentText(call)).toEqual(["Which project is this for?"]);
    expect(w.rows.filter((r) => r.album_leader)).toHaveLength(1);
    const leader = w.rows.find((r) => r.album_leader)!;
    expect((leader.pictures as { file_id: string }[]).map((p) => p.file_id).sort()).toEqual(["f1", "f2", "f3"]);
  });

  it("two later pictures landing together are both kept", async () => {
    const w = world([{ id: P1, title: "One" }, { id: P2, title: "Two" }]);
    const call = mkCall();
    await handleTelegramUpdate(w.client, photoUpdate(1, "a"), call as never);
    await Promise.all([handleTelegramUpdate(w.client, photoUpdate(2, "b"), call as never), handleTelegramUpdate(w.client, photoUpdate(3, "c"), call as never)]);
    const leader = w.rows.find((r) => r.album_leader)!;
    expect((leader.pictures as { file_id: string }[]).map((p) => p.file_id).sort()).toEqual(["a", "b", "c"]);
  });

  it("a picture that arrives after the project was chosen is posted to that project on its own", async () => {
    const w = world([{ id: P1, title: "One" }, { id: P2, title: "Two" }]);
    const call = mkCall();
    await handleTelegramUpdate(w.client, photoUpdate(1, "a"), call as never);
    const leader = w.rows.find((r) => r.album_leader)!;
    await handleTelegramUpdate(w.client, press(`p:${leader.id}:${P1.slice(0, 8)}`, 9), call as never);
    expect(posted()).toHaveLength(1);
    await handleTelegramUpdate(w.client, photoUpdate(2, "late"), call as never);
    expect(posted().map((p) => [p.ideaId, p.pictures.map((x) => x.name)])).toEqual([[P1, ["a.jpg"]], [P1, ["late.jpg"]]]);
  });

  it("the same update delivered twice adds nothing twice", async () => {
    const w = world([{ id: P1, title: "One" }, { id: P2, title: "Two" }]);
    const call = mkCall();
    await handleTelegramUpdate(w.client, photoUpdate(1, "a"), call as never);
    await handleTelegramUpdate(w.client, photoUpdate(2, "b"), call as never);
    await handleTelegramUpdate(w.client, photoUpdate(2, "b"), call as never);
    const leader = w.rows.find((r) => r.album_leader)!;
    expect((leader.pictures as unknown[]).length).toBe(2);
  });

  it("keeps at most 10 pictures in one album", async () => {
    const w = world([{ id: P1, title: "One" }, { id: P2, title: "Two" }]);
    const call = mkCall();
    for (let i = 1; i <= 12; i++) await handleTelegramUpdate(w.client, photoUpdate(i, `f${i}`), call as never);
    expect((w.rows.find((r) => r.album_leader)!.pictures as unknown[]).length).toBe(10);
  });
});
