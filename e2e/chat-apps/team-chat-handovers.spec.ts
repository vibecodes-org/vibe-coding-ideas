import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { test, expect } from "@playwright/test";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { getTestUserId, createTestIdea, addCollaborator, cleanupIdeas } from "../fixtures/test-data";

// Hand-overs of chat messages to a person's own AI sessions. A signed-in person's own client,
// against the real row rules, on the throwaway local database (CI only). No browser.

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const FUNCTIONS: [string, Record<string, unknown>][] = [
  ["claim_team_chat_handover", { p_sid: "x" }],
  ["finish_team_chat_handover", { p_id: "00000000-0000-0000-0000-000000000000", p_claim_id: "00000000-0000-0000-0000-000000000000", p_result: "passed" }],
  ["choose_team_chat_handover", { p_id: "00000000-0000-0000-0000-000000000000", p_owner: "00000000-0000-0000-0000-000000000000", p_sid: "x" }],
  ["sweep_team_chat_handovers", {}],
];

let ideaId: string;
let otherIdeaId: string;
let userA: string;
let userB: string;
let messageId: string;
let handoverId: string;

test.beforeAll(async () => {
  userA = await getTestUserId("userA");
  userB = await getTestUserId("userB");
  ideaId = (await createTestIdea(userA)).id;
  otherIdeaId = (await createTestIdea(userA)).id;
  await addCollaborator(ideaId, userB);
  const { data: msg, error } = await supabaseAdmin
    .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "handover probe", posted_via: "board" }).select("id").single();
  expect(error).toBeNull();
  messageId = msg!.id;
  const { data: h, error: hErr } = await supabaseAdmin
    .from("team_chat_handovers")
    .insert({ message_id: messageId, idea_id: ideaId, owner_id: userA, tool: "claude", state: "waiting", target_sid: "probe-sid" })
    .select("id").single();
  expect(hErr).toBeNull();
  handoverId = h!.id;
});
test.afterAll(async () => {
  await cleanupIdeas([ideaId, otherIdeaId]);
});

async function signedIn(which: "A" | "B"): Promise<SupabaseClient> {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({
    email: process.env[`TEST_USER_${which}_EMAIL`] ?? `test-user-${which.toLowerCase()}@vibecodes-test.local`,
    password: process.env[`TEST_USER_${which}_PASSWORD`] ?? "TestPassword123!",
  });
  if (error) throw new Error(error.message);
  return c;
}

test.describe("hand-over rows", () => {
  test("the person who sent the message can read their own row", async () => {
    const a = await signedIn("A");
    const { data, error } = await a.from("team_chat_handovers").select("id, state").eq("id", handoverId);
    expect(error).toBeNull();
    expect(data).toEqual([{ id: handoverId, state: "waiting" }]);
  });

  test("a teammate on the same project cannot read it", async () => {
    const b = await signedIn("B");
    const { data } = await b.from("team_chat_handovers").select("id").eq("id", handoverId);
    expect(data ?? []).toEqual([]);
  });

  test("not even the owner can add, change or delete one from a browser", async () => {
    const a = await signedIn("A");
    const ins = await a.from("team_chat_handovers").insert({ message_id: messageId, idea_id: ideaId, owner_id: userA, tool: "codex", state: "waiting", target_sid: "x" });
    expect(ins.error).not.toBeNull();
    const upd = await a.from("team_chat_handovers").update({ state: "passed" }).eq("id", handoverId).select();
    expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
    const del = await a.from("team_chat_handovers").delete().eq("id", handoverId).select();
    expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", handoverId).single();
    expect(data?.state).toBe("waiting");
  });

  for (const who of ["A", "B"] as const) {
    for (const [fn, args] of FUNCTIONS) {
      test(`${fn}: signed-in ${who} cannot call it`, async () => {
        const r = await (await signedIn(who)).rpc(fn as never, args as never);
        expect(r.error).not.toBeNull();
      });
    }
  }
});

test.describe("replies", () => {
  test("a reply cannot point at a message of another project", async () => {
    const { data: other } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: otherIdeaId, author_id: userA, body: "other project", posted_via: "board" }).select("id").single();
    const { error } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "bad reply", posted_via: "board", reply_to_message_id: other!.id });
    expect(error).not.toBeNull();
  });

  test("a reply to a message of the same project saves", async () => {
    const { error } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "good reply", posted_via: "board", reply_to_message_id: messageId });
    expect(error).toBeNull();
  });
});

test.describe("deleting a message", () => {
  test("cancels the hand-over that is still waiting on it", async () => {
    const { data: msg } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "delete probe", posted_via: "board" }).select("id").single();
    const { data: h } = await supabaseAdmin
      .from("team_chat_handovers")
      .insert({ message_id: msg!.id, idea_id: ideaId, owner_id: userA, tool: "claude", state: "waiting", target_sid: "probe-sid" })
      .select("id").single();
    await supabaseAdmin.from("team_chat_messages").update({ deleted_at: new Date().toISOString() }).eq("id", msg!.id);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", h!.id).single();
    expect(data?.state).toBe("cancelled");
  });
});
