import { execFileSync } from "node:child_process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { test, expect } from "@playwright/test";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { getTestUserId, createTestIdea, addCollaborator, cleanupIdeas } from "../fixtures/test-data";
import { createHash } from "node:crypto";
import { postTeamChatMessage } from "../../src/lib/team-chat/post";
import { recordChatPresence } from "../../src/lib/team-chat/read-state";
import { isAtOrAfter } from "../../src/lib/team-chat/timestamps";

// Chat-app tables and functions are private to the server, and a fault in the sending queue must
// never stop a chat message saving. Talks to the throwaway local database only (CI), no browser.

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const TABLES = ["chat_app_links", "chat_app_connect_codes", "chat_app_mutes", "chat_app_deliveries", "chat_app_inbound", "chat_app_state", "chat_app_setups", "team_chat_message_sessions"];
const FUNCTIONS: [string, Record<string, unknown>][] = [
  ["claim_chat_app_deliveries", { p_limit: 5, p_app: "telegram" }],
  ["consume_chat_app_code", { p_app: "telegram", p_code_hash: "x", p_external_id: "1", p_username: null, p_display_name: null }],
  ["ping_chat_app_delivery", {}],
  ["sweep_chat_app_deliveries", {}],
  ["enqueue_team_chat_app_posts", {}],
  ["chat_app_mute_new_project_idea", {}],
  ["chat_app_mute_new_project_collab", {}],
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

// Names, own sessions and the Telegram switches (migration 00230). Each test makes its own projects.
test.describe("names, own sessions and Telegram switches", () => {
  test.describe.configure({ mode: "serial" });
  const made: string[] = [];
  const mk = async () => {
    const id = (await createTestIdea(userA)).id;
    made.push(id);
    return id;
  };
  const reset = async () => {
    for (const t of ["chat_app_connect_codes", "chat_app_mutes", "chat_app_links", "chat_app_setups"] as const) {
      await supabaseAdmin.from(t).delete().eq("user_id", userA).eq("app", "telegram");
    }
  };
  const connect = async (board: string | null, tag: string, beforeStart?: () => Promise<void>) => {
    const code = `${tag}-${Date.now()}`.padEnd(43, "d");
    const hash = createHash("sha256").update(code).digest("hex");
    await supabaseAdmin.from("chat_app_connect_codes").upsert({
      user_id: userA, app: "telegram", code_hash: hash, idea_id: board,
      expires_at: new Date(Date.now() + 600_000).toISOString(), used_at: null, result: null,
    });
    if (beforeStart) await beforeStart();
    const r = await supabaseAdmin.rpc("consume_chat_app_code", { p_app: "telegram", p_code_hash: hash, p_external_id: `${tag}-${Date.now()}`, p_username: null, p_display_name: null });
    return (r.data as { outcome: string }[] | null)?.[0]?.outcome ?? r.error?.message;
  };
  const muted = async () => {
    const { data } = await supabaseAdmin.from("chat_app_mutes").select("idea_id").eq("user_id", userA).eq("app", "telegram");
    return new Set((data ?? []).map((m) => m.idea_id));
  };
  const disconnect = async () => {
    await supabaseAdmin.from("chat_app_links").delete().eq("user_id", userA).eq("app", "telegram");
  };

  test.beforeEach(reset);
  test.afterAll(async () => {
    await reset();
    await cleanupIdeas(made);
  });

  test("a signed-in user cannot set session_tool on a chat message", async () => {
    const c = await signedIn();
    const idea = await mk();
    await addCollaborator(idea, userB);
    const r = await c.from("team_chat_messages").insert({ idea_id: idea, author_id: userB, body: "x", posted_via: "ai_session", session_tool: "claude" } as never);
    expect(r.error).not.toBeNull();
  });

  // The live MCP route runs tools on the signed-in person's own client, so these go through
  // real row rules (no mock, no service role for the caller's client).
  test("a named post by a signed-in caller works through the server-only client, name set on insert, session private", async () => {
    const c = await signedIn();
    const idea = await mk();
    await addCollaborator(idea, userB);
    const sid = `sid-${Date.now()}`;
    const r = await postTeamChatMessage(c as never, {
      ideaId: idea, authorId: userB, body: "named", postedVia: "ai_session",
      session: { tool: "codex", sid, userId: userB }, serverClient: supabaseAdmin as never,
    });
    expect(r.message.session_tool).toBe("codex");
    const { data: row } = await supabaseAdmin.from("team_chat_messages").select("session_tool, author_id, posted_via").eq("id", r.message.id).single();
    expect(row).toEqual({ session_tool: "codex", author_id: userB, posted_via: "ai_session" });
    const { data: rec } = await supabaseAdmin.from("team_chat_message_sessions").select("sid, user_id").eq("message_id", r.message.id).single();
    expect(rec).toEqual({ sid, user_id: userB });
    // The caller still cannot read the private record.
    const seen = await c.from("team_chat_message_sessions").select("*").eq("message_id", r.message.id);
    expect(seen.error !== null || (seen.data ?? []).length === 0).toBe(true);
  });

  test("a signed-in caller who is not on the project is refused, with and without a session", async () => {
    const c = await signedIn();
    const idea = await mk(); // user B is not on this one
    for (const session of [undefined, { tool: "claude" as const, sid: "x", userId: userB }]) {
      await expect(
        postTeamChatMessage(c as never, {
          ideaId: idea, authorId: userB, body: "no", postedVia: "ai_session", session, serverClient: supabaseAdmin as never,
        })
      ).rejects.toThrow();
    }
    const { data } = await supabaseAdmin.from("team_chat_messages").select("id").eq("idea_id", idea).eq("body", "no");
    expect(data ?? []).toHaveLength(0);
  });

  test("with no server client a signed-in caller's post still saves, unnamed (it does not fail on the row rule)", async () => {
    const c = await signedIn();
    const idea = await mk();
    await addCollaborator(idea, userB);
    const r = await postTeamChatMessage(c as never, {
      ideaId: idea, authorId: userB, body: "plain", postedVia: "ai_session", session: { tool: "claude", sid: "z", userId: userB },
    });
    expect(r.message.session_tool).toBeNull();
  });

  test("my own session's post queues to my own Telegram; my own typing does not", async () => {
    const idea = await mk();
    await supabaseAdmin.from("chat_app_links").upsert({ user_id: userA, app: "telegram", external_id: `own-${Date.now()}` });
    const post = async (via: string) => {
      const { data } = await supabaseAdmin.from("team_chat_messages").insert({ idea_id: idea, author_id: userA, body: via, posted_via: via, ...(via === "ai_session" ? { session_tool: "claude" } : {}) }).select("id").single();
      const { data: rows } = await supabaseAdmin.from("chat_app_deliveries").select("user_id").eq("message_id", data!.id);
      return rows ?? [];
    };
    expect(await post("ai_session")).toEqual([{ user_id: userA }]);
    expect(await post("board")).toEqual([]);
    await supabaseAdmin.from("chat_app_mutes").upsert({ user_id: userA, app: "telegram", idea_id: idea });
    expect(await post("ai_session")).toEqual([]);
  });

  // A chat that missed a live event must not record the missed message as read, because a read
  // time at or after a message cancels its Telegram copy. These go through the signed-in
  // person's own client and the real row rules, as the site does.
  test("the read time is a loaded message's stored time, forward only, never a message not in the project", async () => {
    const c = await signedIn();
    const idea = await mk();
    const other = await mk(); // user B is not on this one
    await addCollaborator(idea, userB);
    const post = async (body: string, project = idea) => {
      const { data } = await supabaseAdmin.from("team_chat_messages").insert({ idea_id: project, author_id: userA, body, posted_via: "board" }).select("id, created_at").single();
      return data!;
    };
    const readAt = async () => {
      const { data } = await supabaseAdmin.from("team_chat_reads").select("last_read_at").eq("idea_id", idea).eq("user_id", userB).single();
      return data!.last_read_at as string;
    };
    await recordChatPresence(c as never, { ideaId: idea, userId: userB }); // first visit: row created
    const m1 = await post("one");
    const m2 = await post("two (the browser never got this one live)");
    const m3 = await post("three");
    const claim = (upTo: { id: string }, held: { id: string }[], floor?: { id: string }) => ({
      ideaId: idea,
      userId: userB,
      claim: { upToMessageId: upTo.id, heldIds: held.map((m) => m.id), floorId: floor?.id ?? null, mark: true },
    });

    // The gap rule: holding m1 and m3 but not m2 marks m1 read and stops, and says where.
    const gap = await recordChatPresence(c as never, claim(m3, [m1, m3]));
    expect(gap).toMatchObject({ readUpToId: m1.id, gap: true });
    const afterM1 = await readAt();
    expect(isAtOrAfter(afterM1, m1.created_at)).toBe(true);
    expect(isAtOrAfter(afterM1, m2.created_at)).toBe(false);

    // With m2 loaded too, the same claim goes all the way, to the stored microsecond.
    const full = await recordChatPresence(c as never, claim(m3, [m1, m2, m3]));
    expect(full).toMatchObject({ readUpToId: m3.id, gap: false });
    expect(isAtOrAfter(await readAt(), m3.created_at)).toBe(true);

    // Forward only: a tab that is behind reporting m1 changes nothing.
    await recordChatPresence(c as never, claim(m1, [m1]));
    expect(isAtOrAfter(await readAt(), m3.created_at)).toBe(true);

    // A message from a project the person is not on, or from another project, is refused.
    const foreign = await post("elsewhere", other);
    await expect(recordChatPresence(c as never, claim(foreign, [foreign]))).rejects.toThrow();
    await expect(recordChatPresence(c as never, { ...claim(foreign, [foreign]), ideaId: other })).rejects.toThrow();
  });

  test("S1: first connection from a board switches on only that project", async () => {
    const [a, b, c] = [await mk(), await mk(), await mk()];
    expect(await connect(b, "s1")).toBe("connected");
    const m = await muted();
    expect(m.has(b)).toBe(false);
    expect(m.has(a) && m.has(c)).toBe(true);
  });

  test("S2: first connection with no board switches everything off", async () => {
    const [a, b] = [await mk(), await mk()];
    expect(await connect(null, "s2")).toBe("connected");
    const m = await muted();
    expect(m.has(a) && m.has(b)).toBe(true);
  });

  test("S3 and S5: connecting again keeps the switches as they were, even all on", async () => {
    const [a, b] = [await mk(), await mk()];
    await connect(a, "s3a");
    await supabaseAdmin.from("chat_app_mutes").delete().eq("user_id", userA).eq("app", "telegram");
    await disconnect();
    expect(await connect(null, "s3b")).toBe("connected");
    const m = await muted();
    expect(m.has(a) || m.has(b)).toBe(false);
  });

  test("S4: connecting again from a board also switches that project on and changes no other", async () => {
    const [a, b] = [await mk(), await mk()];
    await connect(null, "s4a");
    await disconnect();
    expect(await connect(b, "s4b")).toBe("connected");
    const m = await muted();
    expect(m.has(b)).toBe(false);
    expect(m.has(a)).toBe(true);
  });

  test("S7: a refused connect changes no switch", async () => {
    const a = await mk();
    await connect(null, "s7a");
    await supabaseAdmin.from("chat_app_mutes").delete().eq("user_id", userA).eq("idea_id", a);
    const outcome = await connect(a, "s7b"); // already connected: refused
    expect(outcome).not.toBe("connected");
    expect((await muted()).has(a)).toBe(false);
  });

  test("a board the person is no longer on before pressing Start leaves everything off", async () => {
    const a = await mk();
    const other = (await createTestIdea(userB)).id;
    made.push(other);
    expect(await connect(other, "gone")).toBe("connected");
    expect((await muted()).has(a)).toBe(true);
  });

  test("S8: a project created or joined after connecting starts off; a never-connected person gets no rows", async () => {
    await connect(null, "s8");
    const created = await mk();
    const theirs = (await createTestIdea(userB)).id;
    made.push(theirs);
    await addCollaborator(theirs, userA);
    const m = await muted();
    expect(m.has(created) && m.has(theirs)).toBe(true);
    await reset();
    const later = await mk();
    expect((await muted()).has(later)).toBe(false);
  });

  test("the first connection is recorded once", async () => {
    await connect(null, "del");
    const { data } = await supabaseAdmin.from("chat_app_setups").select("user_id").eq("user_id", userA);
    expect(data).toHaveLength(1);
    await supabaseAdmin.from("chat_app_setups").delete().eq("user_id", userA);
  });

  test("a board deleted before pressing Start leaves everything off", async () => {
    const a = await mk();
    const gone = (await createTestIdea(userA)).id;
    expect(await connect(gone, "del-board", async () => { await cleanupIdeas([gone]); })).toBe("connected");
    expect((await muted()).has(a)).toBe(true);
  });

  // SQL run inside the CI database container; locally a missing container skips, in CI it fails.
  const container = "supabase_db_vibe-coding-ideas";
  const psql = (sql: string) =>
    execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql]).toString();
  const needContainer = () => {
    try {
      execFileSync("docker", ["inspect", container], { stdio: "ignore" });
    } catch {
      if (process.env.CI) throw new Error(`CI must have the database container ${container} to run this test`);
      test.skip(true, "no local database container to run SQL in");
    }
  };
  const dropBreaker = () => psql("DROP TRIGGER IF EXISTS zz_s6_break ON public.chat_app_mutes; DROP FUNCTION IF EXISTS public.zz_s6_break();");
  test.afterAll(async () => {
    try { needContainer(); await dropBreaker(); } catch { /* no container: nothing was added */ }
  });

  test("S6: if setting the switches fails, the person is not connected and the code still works", async () => {
    needContainer();
    await mk();
    const code = `s6-${Date.now()}`.padEnd(43, "d");
    const hash = createHash("sha256").update(code).digest("hex");
    await supabaseAdmin.from("chat_app_connect_codes").upsert({
      user_id: userA, app: "telegram", code_hash: hash, idea_id: null,
      expires_at: new Date(Date.now() + 600_000).toISOString(), used_at: null, result: null,
    });
    const args = { p_app: "telegram", p_code_hash: hash, p_external_id: `s6-${Date.now()}`, p_username: null, p_display_name: null };
    // A breaker that exists only for this test and is always removed afterwards.
    psql(`CREATE FUNCTION public.zz_s6_break() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.user_id = '${userA}' THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $f$;
      CREATE TRIGGER zz_s6_break BEFORE INSERT ON public.chat_app_mutes FOR EACH ROW EXECUTE FUNCTION public.zz_s6_break();`);
    try {
      const failed = await supabaseAdmin.rpc("consume_chat_app_code", args);
      expect(failed.error).not.toBeNull();
      const { data: links } = await supabaseAdmin.from("chat_app_links").select("user_id").eq("user_id", userA).eq("app", "telegram");
      const { data: setups } = await supabaseAdmin.from("chat_app_setups").select("user_id").eq("user_id", userA).eq("app", "telegram");
      const { data: codes } = await supabaseAdmin.from("chat_app_connect_codes").select("used_at").eq("code_hash", hash);
      expect(links).toEqual([]);
      expect(setups).toEqual([]);
      expect(codes?.[0]?.used_at).toBeNull();
    } finally {
      await dropBreaker();
    }
    const again = await supabaseAdmin.rpc("consume_chat_app_code", args);
    expect((again.data as { outcome: string }[] | null)?.[0]?.outcome).toBe("connected");
  });

  test("S10: deleting a person removes their connection record, switches and session rows", async () => {
    const email = `s10-${Date.now()}@vibecodes-test.local`;
    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({ email, password: "TestPassword123!", email_confirm: true });
    if (error || !created.user) throw new Error(error?.message ?? "no user");
    const uid = created.user.id;
    try {
      const idea = await mk();
      await supabaseAdmin.from("chat_app_setups").insert({ user_id: uid, app: "telegram" });
      await supabaseAdmin.from("chat_app_mutes").insert({ user_id: uid, app: "telegram", idea_id: idea });
      await supabaseAdmin.from("chat_app_links").insert({ user_id: uid, app: "telegram", external_id: `s10-${Date.now()}` });
      const { data: msg } = await supabaseAdmin.from("team_chat_messages").insert({ idea_id: idea, author_id: userA, body: "s10", posted_via: "ai_session", session_tool: "claude" }).select("id").single();
      await supabaseAdmin.from("team_chat_message_sessions").insert({ message_id: msg!.id, sid: "s10-sid", user_id: uid });
      const del = await supabaseAdmin.auth.admin.deleteUser(uid);
      expect(del.error).toBeNull();
      for (const t of ["chat_app_setups", "chat_app_mutes", "chat_app_links", "team_chat_message_sessions"] as const) {
        const { data } = await supabaseAdmin.from(t).select("user_id").eq("user_id", uid);
        expect(data, t).toEqual([]);
      }
    } finally {
      await supabaseAdmin.auth.admin.deleteUser(uid);
    }
  });
});
