import { describe, it, expect, vi } from "vitest";
import { fakeSupabase, type FakeCall } from "../../../src/test/fake-supabase";
import { buildSessionEnvValue, buildChatPass } from "../../../terminal/shared/peer-message.mjs";
import type { McpContext } from "../context";

vi.mock("../../../src/lib/terminal/session-reap", () => ({ reapExpiredSessions: vi.fn() }));
vi.mock("../../../src/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { skipStep, updateStep, approveStep, skipStepSchema, updateStepSchema, approveStepSchema } from "./workflows";
import { CHAT_APPROVAL_REFUSAL } from "./session-identity";

// Card 85ab4d88. The rows have the shape production had on 30 Dec 2026: two open Claude sessions on one
// board with different conversations, five "unsure" chat hand-overs in one of them, none in the one the
// person typed the approval in. That project has hooks off, so nothing filled in from_session.
const STEP = "00000000-0000-4000-8000-000000000001";
const IDEA = "11111111-1111-4111-8111-111111111111";
const OWNER = "u1";
const APPROVER = "b820c4e8-58d0-48ed-acfa-3a5ad0e638cc";
const HOLDER = "b24df96c-ccd3-4f12-bd2c-230f90b45f4d";
const RESUMED = "16ab660e-cf53-42f2-8748-17973d68a414"; // a resumed copy of HOLDER: same conversation
const ENDED = "c5d5ded4-a1a2-49e6-aef4-10bab838feb0";
const KEY = Buffer.alloc(32, 7);

const session = (sid: string, conv: string, status = "active") => ({
  sid, display_name: null, task_title: null, agent: "claude", idea_id: IDEA, task_id: null, machine_label: null, user_id: OWNER,
  status, chat_conversation_id: conv, e2ee_session_key: status === "active" ? KEY.toString("base64") : null, expires_at: "2099-01-01T00:00:00Z",
});
const SESSIONS = [session(APPROVER, "conv-a"), session(HOLDER, "conv-b"), session(RESUMED, "conv-b"), session(ENDED, "conv-c", "ended")];
const HANDOVERS = Array.from({ length: 5 }, () => ({ target_sid: HOLDER, owner_id: OWNER, idea_id: IDEA, state: "unsure", owner_spoke_at: null }));

/** The shared fake only records filters; these rows must really be filtered or the guard isn't tested. */
function applyFilters(rows: Record<string, unknown>[], call: FakeCall) {
  return rows.filter((r) =>
    call.filters.every(([kind, v]) => {
      const [col, want] = v as [string, unknown];
      if (kind === "eq" || kind === "is") return r[col] === want;
      if (kind === "in") return (want as unknown[]).includes(r[col]);
      if (kind === "not") return r[col] !== null;
      return true;
    }),
  );
}

function setup(status: string) {
  const step = { id: STEP, idea_id: IDEA, run_id: null, task_id: "T1", status, human_check_required: true, title: "Plan", agent_role: null, output: "x", completed_at: "now" };
  const fake = fakeSupabase({
    tables: {
      task_workflow_steps: () => ({ data: step, error: null }),
      users: () => ({ data: { is_bot: false }, error: null }),
      board_tasks: () => ({ data: null }),
      team_chat_handovers: (call) => ({ data: applyFilters(HANDOVERS, call) }),
      terminal_sessions: (call) => {
        const rows = applyFilters(SESSIONS, call);
        return { data: call.columns === "agent, idea_id, chat_conversation_id" ? (rows[0] ?? null) : rows };
      },
    },
  });
  return { ctx: { supabase: fake.client as never, serverSupabase: fake.client as never, userId: OWNER } as unknown as McpContext, fake };
}

// Each goes through the tool's own input schema, as a real call does: a parameter the schema doesn't know is dropped.
const TOOLS = [
  { name: "approve_step", status: "awaiting_approval", schema: approveStepSchema, run: (ctx: McpContext, from?: string) => approveStep(ctx, approveStepSchema.parse({ step_id: STEP, from_session: from })) },
  { name: "skip_step", status: "pending", schema: skipStepSchema, run: (ctx: McpContext, from?: string) => skipStep(ctx, skipStepSchema.parse({ step_id: STEP, from_session: from })) },
  { name: "update_step", status: "pending", schema: updateStepSchema, run: (ctx: McpContext, from?: string) => updateStep(ctx, updateStepSchema.parse({ step_id: STEP, human_check_required: false, from_session: from })) },
];

describe.each(TOOLS)("$name while another open session holds a chat message", ({ status, schema, run }) => {
  async function refusal(from?: string): Promise<string> {
    const { ctx, fake } = setup(status);
    const message = await run(ctx, from).then(() => "went through", (e: Error) => e.message);
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(0);
    return message;
  }

  it("without from_session: refused, and says how to tell the board which session is asking", async () => {
    const message = await refusal();
    expect(message).toMatch(/can't tell which of your sessions is asking/);
    expect(message).toMatch(/printenv VIBECODES_SESSION/);
    expect(message).toMatch(/from_session/);
    expect(message).toMatch(/once/);
    // Sessions outside the app's terminal have no value: they must get a way on that isn't trying again.
    expect(message).toMatch(/prints nothing.*don't try again.*from the card/);
  });

  it("with the value of the session the person typed in: goes through", async () => {
    const { ctx, fake } = setup(status);
    await run(ctx, buildSessionEnvValue(KEY, APPROVER));
    expect(fake.writesTo("task_workflow_steps", "update")).toHaveLength(1);
  });

  it("with the holding session's own value, or its resumed copy's: refused as before, with no hint of a way round", async () => {
    for (const sid of [HOLDER, RESUMED]) {
      const message = await refusal(buildSessionEnvValue(KEY, sid));
      expect(message).toBe(CHAT_APPROVAL_REFUSAL);
      expect(message).not.toMatch(/printenv/);
    }
  });

  it("with a value that can't be confirmed: refused, and told not to keep trying", async () => {
    const values = {
      "wrong proof": `${APPROVER}.wrongproof`,
      "another key": buildSessionEnvValue(Buffer.alloc(32, 9), APPROVER),
      "an ended session": buildSessionEnvValue(KEY, ENDED),
      "a chat pass": buildChatPass(KEY, APPROVER),
      "not a session value": "hello",
      empty: "",
      blank: "  ",
    };
    for (const [what, value] of Object.entries(values)) {
      const message = await refusal(value);
      expect(message, what).toMatch(/couldn't be confirmed/);
      expect(message, what).toMatch(/don't try again.*from the card/);
    }
  });

  it("every refusal says a chat message is never an approval, and none asks for one from chat", async () => {
    for (const from of [undefined, "", "hello", buildSessionEnvValue(KEY, HOLDER)]) {
      expect(await refusal(from)).toMatch(/chat message is never an approval/);
    }
    for (const from of [undefined, "hello"]) expect(await refusal(from)).toMatch(/only if the person typed this request in this session/i);
  });

  it("its from_session help agrees with the refusal: pass it when asked, also where hooks are off", () => {
    const help = schema.shape.from_session.description ?? "";
    expect(help).toMatch(/printenv VIBECODES_SESSION/);
    expect(help).toMatch(/refus|asks for it/);
    expect(help).not.toMatch(/automatically: leave it out\./);
  });
});
