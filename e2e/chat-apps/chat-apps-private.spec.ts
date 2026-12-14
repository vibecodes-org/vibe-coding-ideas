import { execFileSync } from "node:child_process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { test, expect } from "@playwright/test";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { getTestUserId, createTestIdea, addCollaborator, cleanupIdeas } from "../fixtures/test-data";
import { createHash } from "node:crypto";

// Chat-app tables and functions are private to the server, and a fault in the sending queue must
// never stop a chat message saving. Talks to the throwaway local database only (CI), no browser.

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const TABLES = ["chat_app_links", "chat_app_connect_codes", "chat_app_mutes", "chat_app_deliveries", "chat_app_inbound", "chat_app_state"];
const FUNCTIONS: [string, Record<string, unknown>][] = [
  ["claim_chat_app_deliveries", { p_limit: 5, p_app: "telegram" }],
  ["consume_chat_app_code", { p_app: "telegram", p_code_hash: "x", p_external_id: "1", p_username: null, p_display_name: null }],
  ["ping_chat_app_delivery", {}],
  ["sweep_chat_app_deliveries", {}],
  ["enqueue_team_chat_app_posts", {}],
  ["enqueue_team_chat_app_removals", {}],
];

let ideaId: string;
let userA: string;
let userB: string;

test.beforeAll(async () => {
  userA = await getTestUserId("userA");
  userB = await getTestUserId("userB");
  ideaId = (await createTestIdea(userA)).id;
  await addCollaborator(ideaId, userB);
});
test.afterAll(async () => {
  await supabaseAdmin.from("chat_app_links").delete().in("user_id", [userA, userB]).eq("app", "telegram");
  await cleanupIdeas([ideaId]);
});

async function signedIn(): Promise<SupabaseClient> {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({
    email: process.env.TEST_USER_B_EMAIL ?? "test-user-b@vibecodes-test.local",
    password: process.env.TEST_USER_B_PASSWORD ?? "TestPassword123!",
  });
  if (error) throw new Error(error.message);
  return c;
}
const anon = () => createClient(URL_, ANON, { auth: { persistSession: false } });

for (const who of ["signed out", "signed in"] as const) {
  test.describe(`${who} callers are refused`, () => {
    for (const t of TABLES) {
      test(`${t}: no read, write, change or delete`, async () => {
        const c = who === "signed in" ? await signedIn() : anon();
        const read = await c.from(t as never).select("*").limit(1);
        // Either an error, or nothing: never a row, and never the table's data.
        expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
        const ins = await c.from(t as never).insert({ app: "telegram" } as never);
        expect(ins.error).not.toBeNull();
        const upd = await c.from(t as never).update({ app: "telegram" } as never).eq("app", "telegram").select();
        expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
        const del = await c.from(t as never).delete().eq("app", "telegram").select();
        expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
      });
    }
    for (const [fn, args] of FUNCTIONS) {
      test(`${fn}: cannot be called`, async () => {
        const c = who === "signed in" ? await signedIn() : anon();
        const r = await c.rpc(fn as never, args as never);
        expect(r.error).not.toBeNull();
      });
    }
  });
}

test.describe("sending queue", () => {
  test("a message queues a copy for each connected team member except its author", async () => {
    for (const [uid, ext] of [[userA, "9001"], [userB, "9002"]] as const) {
      await supabaseAdmin.from("chat_app_links").upsert({ user_id: uid, app: "telegram", external_id: `${ext}-${Date.now()}` });
    }
    const { data: msg, error } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "queue probe", posted_via: "board" }).select("id").single();
    expect(error).toBeNull();
    const { data: rows } = await supabaseAdmin.from("chat_app_deliveries").select("user_id, kind").eq("message_id", msg!.id);
    expect(rows).toEqual([{ user_id: userB, kind: "post" }]);
  });

  test("a project switched off queues nothing", async () => {
    await supabaseAdmin.from("chat_app_mutes").upsert({ user_id: userB, app: "telegram", idea_id: ideaId });
    const { data: msg } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "muted probe", posted_via: "board" }).select("id").single();
    const { data: rows } = await supabaseAdmin.from("chat_app_deliveries").select("id").eq("message_id", msg!.id);
    expect(rows).toEqual([]);
    await supabaseAdmin.from("chat_app_mutes").delete().eq("user_id", userB).eq("idea_id", ideaId);
  });

  test("two workers claiming at once take one send once", async () => {
    await supabaseAdmin.from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "claim probe", posted_via: "board" });
    const [a, b] = await Promise.all([
      supabaseAdmin.rpc("claim_chat_app_deliveries", { p_limit: 5, p_app: "telegram" }),
      supabaseAdmin.rpc("claim_chat_app_deliveries", { p_limit: 5, p_app: "telegram" }),
    ]);
    const mine = [...(a.data ?? []), ...(b.data ?? [])].filter((r: { user_id: string }) => r.user_id === userB);
    // Each person's oldest waiting send is handed to exactly one worker.
    expect(mine).toHaveLength(1);
  });

  test("one connect code used by two Telegram accounts at once connects only one", async () => {
    const code = "c".repeat(43);
    const hash = createHash("sha256").update(code).digest("hex");
    await supabaseAdmin.from("chat_app_links").delete().eq("user_id", userA).eq("app", "telegram");
    await supabaseAdmin.from("chat_app_connect_codes").upsert({ user_id: userA, app: "telegram", code_hash: hash, expires_at: new Date(Date.now() + 600_000).toISOString(), used_at: null, result: null });
    const call = (ext: string) => supabaseAdmin.rpc("consume_chat_app_code", { p_app: "telegram", p_code_hash: hash, p_external_id: ext, p_username: null, p_display_name: null });
    const [x, y] = await Promise.all([call(`race-1-${Date.now()}`), call(`race-2-${Date.now()}`)]);
    const results = [x, y].map((r) => (r.data as { outcome: string }[])[0].outcome).sort();
    expect(results.filter((r) => r === "connected")).toHaveLength(1);
    const { data: links } = await supabaseAdmin.from("chat_app_links").select("user_id").eq("user_id", userA).eq("app", "telegram");
    expect(links).toHaveLength(1);
  });
});

test.describe("a broken queue never stops a chat message saving", () => {
  test("the message is saved even when the queue table is missing", async () => {
    // Needs the database container the CI job starts. Locally a missing container skips the test;
    // in CI it must fail, so a silent skip can never pass for proof.
    const container = `supabase_db_vibe-coding-ideas`;
    try {
      execFileSync("docker", ["inspect", container], { stdio: "ignore" });
    } catch {
      if (process.env.CI) throw new Error(`CI must have the database container ${container} to run this test`);
      test.skip(true, "no local database container to run SQL in");
    }
    const sql = `
      BEGIN;
      ALTER TABLE public.chat_app_deliveries RENAME TO chat_app_deliveries_broken;
      INSERT INTO public.team_chat_messages (idea_id, author_id, body, posted_via) VALUES ('${ideaId}', '${userA}', 'broken queue probe', 'board');
      SELECT count(*) FROM public.team_chat_messages WHERE idea_id = '${ideaId}' AND body = 'broken queue probe';
      ROLLBACK;`;
    const out = execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql]).toString();
    expect(out).toMatch(/(^|\n)1(\n|$)/);
  });
});
