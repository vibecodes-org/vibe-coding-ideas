import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "../context";
import { closeApprovalNotice, raiseApprovalNotice } from "./session-approvals";
import { buildSessionEnvValue } from "../../../terminal/shared/peer-message.mjs";

const ME = "00000000-0000-4000-a000-000000000001";
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256)).toString("base64");
const STEP = { id: "step-1", task_id: "task-1", idea_id: "idea-1", title: "Plan" };

type Row = Record<string, unknown>;
let sessions: Row[] = [];
let tasks: Row[] = [];
let upserts: Row[] = [];
let upsertOpts: unknown = null;
let updates: Array<{ values: Row; filters: Array<[string, unknown]> }> = [];
let failUpsert = false;

function ctx(): McpContext {
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    let updateValues: Row | null = null;
    const c: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "range", "neq", "or", "in", "not", "gt", "lt"]) c[m] = vi.fn(() => c);
    c.update = vi.fn((v: Row) => ((updateValues = v), c));
    c.eq = vi.fn((k: string, v: unknown) => (filters.push([k, v]), c));
    c.upsert = vi.fn(async (row: Row, opts: unknown) => {
      if (failUpsert) return { error: { message: "boom" } };
      upserts.push(row);
      upsertOpts = opts;
      return { error: null };
    });
    const rows = () => {
      if (table === "terminal_sessions") return sessions.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (table === "board_tasks") return tasks.filter((r) => filters.every(([k, v]) => r[k] === v));
      return [];
    };
    c.maybeSingle = vi.fn(async () => ({ data: rows()[0] ?? null, error: null }));
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
      if (updateValues) updates.push({ values: updateValues, filters });
      return Promise.resolve({ data: updateValues ? null : rows(), error: null }).then(res, rej);
    };
    return c;
  };
  return { supabase: { from } as unknown as McpContext["supabase"], userId: ME };
}

const mine = () => buildSessionEnvValue(Buffer.from(KEY, "base64"), "sid-1");

beforeEach(() => {
  process.env.TERMINAL_SESSION_SECRET = "test-secret";
  upserts = [];
  upsertOpts = null;
  updates = [];
  failUpsert = false;
  sessions = [
    {
      sid: "sid-1", user_id: ME, status: "active", idea_id: "idea-1", agent: "claude", display_name: "S",
      machine_label: "Mac", task_id: null, task_title: null, e2ee_session_key: KEY,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
  ];
  tasks = [{ id: "task-1", title: "Talk back", task_number: 688, idea_id: "idea-1" }];
});

describe("raiseApprovalNotice", () => {
  it("raises a waiting notice for the proven tab", async () => {
    const r = await raiseApprovalNotice(ctx(), STEP, mine());
    expect(r.shown).toBe(true);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      step_id: "step-1", sid: "sid-1", user_id: ME, task_number: 688, card_title: "Talk back", step_title: "Plan", status: "waiting",
    });
    expect(upsertOpts).toEqual({ onConflict: "step_id,user_id" });
  });

  it("shows nothing without a session value", async () => {
    expect((await raiseApprovalNotice(ctx(), STEP, undefined)).shown).toBe(false);
    expect(upserts).toHaveLength(0);
  });

  it("shows nothing for a wrong proof", async () => {
    expect((await raiseApprovalNotice(ctx(), STEP, "sid-1.wrongproof")).shown).toBe(false);
    expect(upserts).toHaveLength(0);
  });

  it("shows nothing when the tab is on another board", async () => {
    sessions[0].idea_id = "idea-2";
    expect((await raiseApprovalNotice(ctx(), STEP, mine())).shown).toBe(false);
    expect(upserts).toHaveLength(0);
  });

  it("shows nothing when the card isn't on the step's board", async () => {
    tasks[0].idea_id = "idea-2";
    expect((await raiseApprovalNotice(ctx(), STEP, mine())).shown).toBe(false);
  });

  it("never throws when the save fails", async () => {
    failUpsert = true;
    expect((await raiseApprovalNotice(ctx(), STEP, mine())).shown).toBe(false);
  });
});

describe("closeApprovalNotice", () => {
  it("only closes a notice that is still waiting", async () => {
    await closeApprovalNotice(ctx(), "step-1");
    expect(updates).toHaveLength(1);
    expect(updates[0].values.status).toBe("done");
    expect(updates[0].filters).toEqual([["step_id", "step-1"], ["status", "waiting"]]);
  });
});
