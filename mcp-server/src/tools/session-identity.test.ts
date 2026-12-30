import { describe, it, expect, vi } from "vitest";
import { fakeSupabase, type FakeResult } from "../../../src/test/fake-supabase";
import { buildSessionEnvValue, buildChatPass } from "../../../terminal/shared/peer-message.mjs";
import type { McpContext } from "../context";

vi.mock("../../../src/lib/terminal/session-reap", () => ({ reapExpiredSessions: vi.fn() }));
vi.mock("../../../src/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { verifyCallingSession, chatHandoverBlocksApproval, CHAT_APPROVAL_REFUSAL, CHAT_APPROVAL_UNKNOWN_CALLER, CHAT_APPROVAL_UNCONFIRMED_CALLER } from "./session-identity";

const KEY_BYTES = Buffer.alloc(32, 7);
const KEY = KEY_BYTES.toString("base64");
const SID = "sid-one";
const OTHER = "sid-two";
const IDEA = "11111111-1111-4111-8111-111111111111";
const row = (sid: string) => ({ sid, display_name: null, task_title: null, agent: "codex", idea_id: IDEA, task_id: null, machine_label: null, e2ee_session_key: KEY, expires_at: "2099-01-01T00:00:00Z", user_id: "u1" });

let lastCalls: { table: string; filters: [string, unknown][] }[] = [];
function ctx(handovers: FakeResult = { data: [] }, sessions = [row(SID), row(OTHER)]): McpContext {
  const fake = fakeSupabase({ tables: { terminal_sessions: () => ({ data: sessions }), team_chat_handovers: (call) => {
    // The fake records filters without applying them, so apply the one that matters here.
    const only = call.filters.find(([k, v]) => k === "eq" && (v as unknown[])[0] === "target_sid")?.[1] as unknown[] | undefined;
    return only && Array.isArray(handovers.data) ? { ...handovers, data: (handovers.data as { target_sid: string }[]).filter((r) => r.target_sid === only[1]) } : handovers;
  } } });
  lastCalls = fake.calls;
  return { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "u1" };
}

describe("chat pass", () => {
  it("is refused by anything that does not allow it (every other tool)", async () => {
    const pass = buildChatPass(KEY_BYTES, SID);
    expect((await verifyCallingSession(ctx(), pass)).ok).toBe(false);
  });
  it("is accepted where allowed", async () => {
    const r = await verifyCallingSession(ctx(), buildChatPass(KEY_BYTES, SID), { allowChatPass: true });
    expect(r.ok && r.sender.sid).toBe(SID);
  });
  it("is refused once expired", async () => {
    const old = buildChatPass(KEY_BYTES, SID, Date.now() - 10 * 60_000);
    expect((await verifyCallingSession(ctx(), old, { allowChatPass: true })).ok).toBe(false);
  });
  it("is refused when its own lifetime is longer than two minutes, even with a correct proof", async () => {
    const long = buildChatPass(KEY_BYTES, SID, Date.now(), 60 * 60_000);
    expect((await verifyCallingSession(ctx(), long, { allowChatPass: true })).ok).toBe(false);
  });
  it("is refused for a different session id, a wrong key and a stretched expiry", async () => {
    const pass = buildChatPass(KEY_BYTES, SID);
    expect((await verifyCallingSession(ctx(), pass.replace(SID, OTHER), { allowChatPass: true })).ok).toBe(false);
    expect((await verifyCallingSession(ctx(), buildChatPass(Buffer.alloc(32, 9), SID), { allowChatPass: true })).ok).toBe(false);
    const [sid, rest] = [SID, pass.slice(SID.length + 1)];
    const parts = rest.split("-");
    const stretched = `${sid}.chatpass-${Number(parts[1]) + 3_600_000}-${parts.slice(2).join("-")}`;
    expect((await verifyCallingSession(ctx(), stretched, { allowChatPass: true })).ok).toBe(false);
  });
  it("the normal session value still works with and without the option", async () => {
    const v = buildSessionEnvValue(KEY_BYTES, SID);
    expect((await verifyCallingSession(ctx(), v)).ok).toBe(true);
    expect((await verifyCallingSession(ctx(), v, { allowChatPass: true })).ok).toBe(true);
  });
});

describe("approve_step guard after a chat hand-over", () => {
  it("allows approval when no session holds an unanswered chat message", async () => {
    expect(await chatHandoverBlocksApproval(ctx({ data: [] }), IDEA, undefined)).toBeNull();
  });
  it("only counts messages the person has not typed after (asks for owner_spoke_at empty, own rows, this project)", async () => {
    await chatHandoverBlocksApproval(ctx({ data: [] }), IDEA, undefined);
    const f = lastCalls.find((c) => c.table === "team_chat_handovers")!.filters;
    expect(f).toContainEqual(["is", ["owner_spoke_at", null]]);
    expect(f).toContainEqual(["eq", ["owner_id", "u1"]]);
    expect(f).toContainEqual(["eq", ["idea_id", IDEA]]);
    expect(f).toContainEqual(["in", ["state", ["handing", "passed", "unsure"]]]);
  });
  it("refuses when the caller is unknown and any session holds one", async () => {
    expect(await chatHandoverBlocksApproval(ctx({ data: [{ target_sid: OTHER }] }), IDEA, undefined)).toBe(CHAT_APPROVAL_UNKNOWN_CALLER);
  });
  it("refuses the session that holds one, but not a different known session", async () => {
    const c = ctx({ data: [{ target_sid: SID }] });
    expect(await chatHandoverBlocksApproval(c, IDEA, buildSessionEnvValue(KEY_BYTES, SID))).toBe(CHAT_APPROVAL_REFUSAL);
    expect(await chatHandoverBlocksApproval(c, IDEA, buildSessionEnvValue(KEY_BYTES, OTHER))).toBeNull();
  });
  it("asks for the identified caller's own rows directly (no arbitrary cap), so many other rows cannot hide it", async () => {
    const c = ctx({ data: [{ target_sid: SID }] });
    await chatHandoverBlocksApproval(c, IDEA, buildSessionEnvValue(KEY_BYTES, SID));
    const f = lastCalls.find((x) => x.table === "team_chat_handovers")!.filters;
    expect(f).toContainEqual(["eq", ["target_sid", SID]]);
    expect(f.some(([k]) => k === "limit")).toBe(false);
  });
  it("an unknown caller is blocked only by sessions that are still open, not by long-closed ones", async () => {
    // The only holder is a session that is no longer among the person's open sessions.
    expect(await chatHandoverBlocksApproval(ctx({ data: [{ target_sid: "closed-long-ago" }] }), IDEA, undefined)).toBeNull();
    expect(await chatHandoverBlocksApproval(ctx({ data: [{ target_sid: "closed-long-ago" }, { target_sid: OTHER }] }), IDEA, undefined)).toBe(CHAT_APPROVAL_UNKNOWN_CALLER);
  });
  it("uses the owner id when the connection acts for an owner", async () => {
    const fake = fakeSupabase({ tables: { terminal_sessions: () => ({ data: [row(SID)] }), team_chat_handovers: () => ({ data: [] }) } });
    const c = { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "bot", ownerUserId: "u1" } as unknown as McpContext;
    await chatHandoverBlocksApproval(c, IDEA, undefined);
    const f = fake.calls.find((x) => x.table === "team_chat_handovers")!.filters;
    expect(f).toContainEqual(["eq", ["owner_id", "u1"]]);
  });
  it("refuses when it cannot tell (never approves on a failed check)", async () => {
    const r = await chatHandoverBlocksApproval(ctx({ data: null, error: { message: "boom" } }), IDEA, undefined);
    expect(r).toMatch(/Can't check/);
    // The wording fits every tool that asks (approve, skip, update), not only approve.
    expect(r).not.toMatch(/approved/);
  });
  it("refuses when the caller's own session row can't be read", async () => {
    const c = convCtx({ conv: "c1", meError: true });
    expect(await chatHandoverBlocksApproval(c, IDEA, buildSessionEnvValue(KEY_BYTES, SID))).toMatch(/Can't check/);
  });
});

// A resumed session gets a new session id but keeps its conversation id.
const OLD = "sid-old-resumed-from";
function convCtx(o: { conv: string | null; meError?: boolean; unanswered?: string[] }): McpContext {
  const fake = fakeSupabase({
    tables: {
      terminal_sessions: (call) => {
        if (call.columns?.startsWith("agent, idea_id")) {
          return o.meError ? { data: null, error: { message: "boom" } } : { data: { agent: "codex", idea_id: IDEA, chat_conversation_id: o.conv } };
        }
        if (call.columns === "sid") return { data: [{ sid: OLD }, { sid: SID }] };
        return { data: [row(SID), row(OTHER)] };
      },
      team_chat_handovers: (call) => {
        const eq = call.filters.find(([k, v]) => k === "eq" && (v as unknown[])[0] === "target_sid")?.[1] as unknown[] | undefined;
        const inn = call.filters.find(([k, v]) => k === "in" && (v as unknown[])[0] === "target_sid")?.[1] as unknown[] | undefined;
        const all = (o.unanswered ?? [OLD]).map((t) => ({ target_sid: t }));
        if (eq) return { data: all.filter((r) => r.target_sid === eq[1]) };
        if (inn) return { data: all.filter((r) => (inn[1] as string[]).includes(r.target_sid)) };
        return { data: all };
      },
    },
  });
  lastCalls = fake.calls;
  return { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "u1" };
}

describe("approve_step guard follows a resumed conversation", () => {
  const from = () => buildSessionEnvValue(KEY_BYTES, SID);
  it("blocks the resumed session while its earlier session holds an unanswered message", async () => {
    expect(await chatHandoverBlocksApproval(convCtx({ conv: "c1" }), IDEA, from())).toBe(CHAT_APPROVAL_REFUSAL);
  });
  it("looks the earlier sessions up by the same person, project, tool and conversation", async () => {
    await chatHandoverBlocksApproval(convCtx({ conv: "c1" }), IDEA, from());
    const f = lastCalls.find((c) => c.table === "terminal_sessions" && c.filters.some(([k, v]) => k === "eq" && (v as unknown[])[0] === "chat_conversation_id"))!.filters;
    expect(f).toContainEqual(["eq", ["user_id", "u1"]]);
    expect(f).toContainEqual(["eq", ["idea_id", IDEA]]);
    expect(f).toContainEqual(["eq", ["agent", "codex"]]);
    expect(f).toContainEqual(["eq", ["chat_conversation_id", "c1"]]);
  });
  it("never matches on a missing or empty conversation id", async () => {
    for (const conv of [null, "", "   "]) {
      const c = convCtx({ conv });
      expect(await chatHandoverBlocksApproval(c, IDEA, from())).toBeNull();
      expect(lastCalls.some((x) => x.filters.some(([k, v]) => k === "eq" && (v as unknown[])[0] === "chat_conversation_id"))).toBe(false);
    }
  });
  it("still blocks on the session's own row when there is no conversation id", async () => {
    expect(await chatHandoverBlocksApproval(convCtx({ conv: null, unanswered: [SID] }), IDEA, from())).toBe(CHAT_APPROVAL_REFUSAL);
  });
});

// Round 3: a caller that can't be identified (approve_step, skip_step and update_step may all leave
// it out) after a resume. The old session that holds the message has ended; the resumed one is open.
describe("an unknown caller after a resume", () => {
  const ENDED = "sid-ended-holder";
  function resumedCtx(o: { holderConv: string | null; openConv: string | null; openAgent?: string; open?: boolean; readFails?: "holder" | "partner" } = { holderConv: "c1", openConv: "c1" }): McpContext {
    const open = o.open === false ? [] : [row(SID)];
    const fake = fakeSupabase({
      tables: {
        terminal_sessions: (call) => {
          const inCol = call.filters.find(([k]) => k === "in")?.[1] as unknown[] | undefined;
          if (inCol && inCol[0] === "sid") return o.readFails === "holder" ? { data: null, error: { message: "boom" } } : { data: [{ sid: ENDED, agent: "codex", chat_conversation_id: o.holderConv }] };
          if (inCol && inCol[0] === "chat_conversation_id") {
            return o.readFails === "partner" ? { data: null, error: { message: "boom" } } : { data: [{ sid: ENDED, agent: "codex", chat_conversation_id: o.holderConv }, { sid: SID, agent: o.openAgent ?? "codex", chat_conversation_id: o.openConv }] };
          }
          return { data: open };
        },
        team_chat_handovers: () => ({ data: [{ target_sid: ENDED }] }),
      },
    });
    lastCalls = fake.calls;
    return { supabase: fake.client as never, serverSupabase: fake.client as never, userId: "u1" };
  }
  it("is refused when an open session is the same conversation as the holder (fails before the fix)", async () => {
    expect(await chatHandoverBlocksApproval(resumedCtx(), IDEA, undefined)).toBe(CHAT_APPROVAL_UNKNOWN_CALLER);
  });
  it("is refused for an unproven session value too", async () => {
    expect(await chatHandoverBlocksApproval(resumedCtx(), IDEA, "sid-one.wrongproof")).toBe(CHAT_APPROVAL_UNCONFIRMED_CALLER);
  });
  it("is not refused when the open session has a different conversation, a different tool, or no conversation id", async () => {
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: "c1", openConv: "c2" }), IDEA, undefined)).toBeNull();
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: "c1", openConv: "c1", openAgent: "claude" }), IDEA, undefined)).toBeNull();
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: null, openConv: null }), IDEA, undefined)).toBeNull();
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: "  ", openConv: "  " }), IDEA, undefined)).toBeNull();
  });
  it("a long-closed holder with no open session at all does not block", async () => {
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: "c1", openConv: "c1", open: false }), IDEA, undefined)).toBeNull();
  });
  it("refuses when either lookup fails", async () => {
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: "c1", openConv: "c1", readFails: "holder" }), IDEA, undefined)).toMatch(/Can't check/);
    expect(await chatHandoverBlocksApproval(resumedCtx({ holderConv: "c1", openConv: "c1", readFails: "partner" }), IDEA, undefined)).toMatch(/Can't check/);
  });
  it("looks the partners up by the same person and project", async () => {
    await chatHandoverBlocksApproval(resumedCtx(), IDEA, undefined);
    const f = lastCalls.filter((c) => c.table === "terminal_sessions" && c.filters.some(([k]) => k === "in")).flatMap((c) => c.filters);
    expect(f).toContainEqual(["eq", ["user_id", "u1"]]);
    expect(f).toContainEqual(["eq", ["idea_id", IDEA]]);
  });
});
