import { describe, it, expect } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { hurryTelegramAnswer } from "./telegram-answer";

const msg = { id: "m1", created_at: "2026-12-18T05:38:10Z" };

function setup(o: { sid?: string | null; asked?: boolean; pending?: number; failUpdate?: boolean; failPing?: boolean } = {}) {
  return fakeSupabase({
    tables: {
      team_chat_message_sessions: () => ({ data: o.sid === null ? null : { sid: o.sid ?? "s1" } }),
      team_chat_handovers: () => ({ data: [{ message_id: "t1" }] }),
      team_chat_messages: () => ({ data: o.asked === false ? [] : [{ id: "t1" }] }),
      chat_app_deliveries: (c: FakeCall) =>
        o.failUpdate ? { data: null, error: { message: "db down" } } : { data: c.op === "update" ? Array.from({ length: o.pending ?? 1 }, (_, i) => ({ id: `d${i}` })) : null },
    },
    rpc: () => (o.failPing ? { data: null, error: { message: "no" } } : { data: null, error: null }),
  });
}

describe("hurryTelegramAnswer", () => {
  it("makes the answer's copy due now and wakes the sender", async () => {
    const f = setup();
    expect(await hurryTelegramAnswer(f.client, msg, "u1")).toBe(true);
    const u = f.writesTo("chat_app_deliveries", "update")[0];
    expect(u.filters).toEqual(expect.arrayContaining([["eq", ["message_id", "m1"]], ["eq", ["user_id", "u1"]], ["eq", ["state", "pending"]], ["eq", ["kind", "post"]]]));
    expect(f.rpcCalls.map((r) => r.name)).toEqual(["ping_chat_app_delivery"]);
  });
  it.each([
    ["the post has no session", { sid: null }],
    ["the session was not passed their Telegram message", { asked: false }],
  ])("leaves the copy alone when %s", async (_n, o) => {
    const f = setup(o);
    expect(await hurryTelegramAnswer(f.client, msg, "u1")).toBe(false);
    expect(f.writesTo("chat_app_deliveries", "update")).toHaveLength(0);
    expect(f.rpcCalls).toHaveLength(0);
  });
  it("does not wake the sender when there is no copy waiting", async () => {
    const f = setup({ pending: 0 });
    expect(await hurryTelegramAnswer(f.client, msg, "u1")).toBe(false);
    expect(f.rpcCalls).toHaveLength(0);
  });
  it("never throws when a write fails", async () => {
    expect(await hurryTelegramAnswer(setup({ failUpdate: true }).client, msg, "u1")).toBe(false);
    expect(await hurryTelegramAnswer(setup({ failPing: true }).client, msg, "u1")).toBe(false);
  });
});
