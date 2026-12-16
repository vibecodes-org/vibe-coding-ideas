import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { test, expect } from "@playwright/test";
import ws from "ws";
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

const ZERO = "00000000-0000-0000-0000-000000000000";

test.describe("nobody signed in", () => {
  function anon(): SupabaseClient {
    return createClient(URL_, ANON, { auth: { persistSession: false } });
  }
  test("cannot read, add, change or delete a hand-over row", async () => {
    const c = anon();
    const sel = await c.from("team_chat_handovers").select("id").eq("id", handoverId);
    expect(sel.error !== null || (sel.data ?? []).length === 0).toBe(true);
    const ins = await c.from("team_chat_handovers").insert({ message_id: messageId, idea_id: ideaId, owner_id: userA, tool: "codex", state: "waiting", target_sid: "x" });
    expect(ins.error).not.toBeNull();
    const upd = await c.from("team_chat_handovers").update({ state: "passed" }).eq("id", handoverId).select();
    expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", handoverId).single();
    expect(data?.state).toBe("waiting");
  });
  for (const [fn, args] of FUNCTIONS) {
    test(`${fn}: cannot call it`, async () => {
      const r = await anon().rpc(fn as never, args as never);
      expect(r.error).not.toBeNull();
    });
  }
});

test.describe("a message typed straight into the chat", () => {
  test("naming a tool creates no hand-over (routing happens on the server, not in the database)", async () => {
    const a = await signedIn("A");
    const { data, error } = await a
      .from("team_chat_messages")
      .insert({ idea_id: ideaId, author_id: userA, body: "@Claude please look at this", posted_via: "board" })
      .select("id")
      .single();
    expect(error).toBeNull();
    const { data: rows } = await supabaseAdmin.from("team_chat_handovers").select("id").eq("message_id", data!.id);
    expect(rows ?? []).toEqual([]);
  });
});

test.describe("replies through a signed-in person's own access", () => {
  test("a reply cannot point at a message of another project", async () => {
    const { data: other } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: otherIdeaId, author_id: userA, body: "other project 2", posted_via: "board" }).select("id").single();
    const a = await signedIn("A");
    const { error } = await a
      .from("team_chat_messages")
      .insert({ idea_id: ideaId, author_id: userA, body: "bad reply 2", posted_via: "board", reply_to_message_id: other!.id });
    expect(error).not.toBeNull();
  });
  test("a teammate can reply to a message of the same project", async () => {
    const b = await signedIn("B");
    const { error } = await b
      .from("team_chat_messages")
      .insert({ idea_id: ideaId, author_id: userB, body: "teammate reply", posted_via: "board", reply_to_message_id: messageId });
    expect(error).toBeNull();
  });
});

test.describe("live updates", () => {
  // CI runs Node 20, which has no built-in WebSocket, so the live client is given one from `ws`.
  async function liveClient(who: "A" | "B"): Promise<SupabaseClient> {
    const c = createClient(URL_, ANON, { auth: { persistSession: false }, realtime: { transport: ws as never } });
    const { data, error } = await c.auth.signInWithPassword({
      email: process.env[`TEST_USER_${who}_EMAIL`] ?? `test-user-${who.toLowerCase()}@vibecodes-test.local`,
      password: process.env[`TEST_USER_${who}_PASSWORD`] ?? "TestPassword123!",
    });
    if (error) throw new Error(error.message);
    c.realtime.setAuth(data.session!.access_token);
    return c;
  }

  test("the owner hears about their own hand-over, the teammate hears nothing (and can hear the project chat)", async () => {
    const { data: msg } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "live probe", posted_via: "board" }).select("id").single();
    const { data: h } = await supabaseAdmin
      .from("team_chat_handovers")
      .insert({ message_id: msg!.id, idea_id: ideaId, owner_id: userA, tool: "codex", state: "waiting", target_sid: "live-sid" })
      .select("id").single();
    const heard = { A: 0, B: 0, BChat: 0 };
    const clients: SupabaseClient[] = [];
    function join(c: SupabaseClient, name: string, wire: (ch: ReturnType<SupabaseClient["channel"]>) => void) {
      return new Promise<void>((resolve, reject) => {
        const ch = c.channel(`${name}-${h!.id}`);
        wire(ch);
        const t = setTimeout(() => reject(new Error(`${name}: live channel did not connect in 15 s`)), 15000);
        ch.subscribe((status, err) => {
          if (status === "SUBSCRIBED") { clearTimeout(t); resolve(); }
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            clearTimeout(t);
            reject(new Error(`${name}: live channel ${status}${err ? ` (${err.message})` : ""}`));
          }
        });
      });
    }
    const handoverFilter = { event: "UPDATE", schema: "public", table: "team_chat_handovers", filter: `id=eq.${h!.id}` } as const;
    const chatFilter = { event: "INSERT", schema: "public", table: "team_chat_messages", filter: `idea_id=eq.${ideaId}` } as const;
    try {
      const a = await liveClient("A");
      const b = await liveClient("B");
      clients.push(a, b);
      await join(a, "handover-A", (ch) => ch.on("postgres_changes", handoverFilter, () => { heard.A += 1; }));
      await join(b, "handover-B", (ch) => ch.on("postgres_changes", handoverFilter, () => { heard.B += 1; }));
      // Proof that the teammate's connection works: it must receive a chat message it is allowed to see.
      await join(b, "chat-B", (ch) => ch.on("postgres_changes", chatFilter, () => { heard.BChat += 1; }));
      await supabaseAdmin.from("team_chat_handovers").update({ state: "cancelled" }).eq("id", h!.id);
      await supabaseAdmin.from("team_chat_messages").insert({ idea_id: ideaId, author_id: userA, body: "live probe 2", posted_via: "board" });
      const until = Date.now() + 10000;
      while ((heard.A === 0 || heard.BChat === 0) && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
      await new Promise((r) => setTimeout(r, 1500));
      expect(heard.BChat).toBeGreaterThan(0);
      expect(heard.A).toBeGreaterThan(0);
      expect(heard.B).toBe(0);
    } finally {
      for (const c of clients) await c.removeAllChannels();
    }
  });
});

test.describe("claiming a waiting message", () => {
  let n = 0;
  async function setup(opts: { ownerIsMember?: boolean; sessionStatus?: "active" | "ended"; expired?: boolean; deleted?: boolean } = {}) {
    n += 1;
    const sid = `claim-sid-${Date.now()}-${n}`;
    let project = ideaId;
    if (opts.ownerIsMember === false) {
      // A project owned by the teammate, where the hand-over's owner (person A) is not a member.
      project = (await createTestIdea(userB)).id;
      createdIdeas.push(project);
    }
    const { error: sErr } = await supabaseAdmin.from("terminal_sessions").insert({
      sid, user_id: userA, idea_id: project, agent: "claude", status: opts.sessionStatus ?? "active",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      chat_state: "ready", chat_app_version: "0.4.16", chat_ready_at: new Date().toISOString(),
    });
    expect(sErr).toBeNull();
    const { data: msg } = await supabaseAdmin
      .from("team_chat_messages").insert({ idea_id: project, author_id: userA, body: "claim probe", posted_via: "board", deleted_at: opts.deleted ? new Date().toISOString() : null }).select("id").single();
    const { data: h, error: hErr } = await supabaseAdmin.from("team_chat_handovers").insert({
      message_id: msg!.id, idea_id: project, owner_id: userA, tool: "claude", state: "waiting", target_sid: sid,
      expires_at: new Date(Date.now() + (opts.expired ? -60_000 : 3600_000)).toISOString(),
    }).select("id").single();
    expect(hErr).toBeNull();
    return { sid, id: h!.id };
  }
  const createdIdeas: string[] = [];
  test.afterAll(async () => {
    if (createdIdeas.length) await cleanupIdeas(createdIdeas);
  });

  test("two claims at the same moment: exactly one wins", async () => {
    const { sid, id } = await setup();
    const results = await Promise.all([
      supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid }),
      supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid }),
    ]);
    for (const r of results) expect(r.error).toBeNull();
    const winners = results.filter((r) => ((r.data as unknown[]) ?? []).length > 0);
    expect(winners.length).toBe(1);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", id).single();
    expect(data?.state).toBe("handing");
  });

  test("a message that was deleted cannot be claimed", async () => {
    const { sid, id } = await setup({ deleted: true });
    const r = await supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid });
    expect(r.error).toBeNull();
    expect((r.data as unknown[]) ?? []).toEqual([]);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", id).single();
    expect(data?.state).not.toBe("handing");
  });

  test("an expired hand-over cannot be claimed", async () => {
    const { sid, id } = await setup({ expired: true });
    const r = await supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid });
    expect((r.data as unknown[]) ?? []).toEqual([]);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", id).single();
    expect(data?.state).not.toBe("handing");
  });

  test("a person who has left the project cannot be handed its messages", async () => {
    const { sid, id } = await setup({ ownerIsMember: false });
    const r = await supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid });
    expect((r.data as unknown[]) ?? []).toEqual([]);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", id).single();
    expect(data?.state).toBe("waiting");
  });

  test("a session that has ended cannot claim", async () => {
    const { sid, id } = await setup({ sessionStatus: "ended" });
    const r = await supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid });
    expect((r.data as unknown[]) ?? []).toEqual([]);
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", id).single();
    expect(data?.state).toBe("waiting");
  });

  test("a claim reported with the wrong claim id changes nothing", async () => {
    const { sid, id } = await setup();
    const c = await supabaseAdmin.rpc("claim_team_chat_handover", { p_sid: sid });
    expect(((c.data as unknown[]) ?? []).length).toBe(1);
    await supabaseAdmin.rpc("finish_team_chat_handover", { p_id: id, p_claim_id: ZERO, p_result: "passed" });
    const { data } = await supabaseAdmin.from("team_chat_handovers").select("state").eq("id", id).single();
    expect(data?.state).toBe("handing");
  });
});

test.describe("the unread number (the site's own query, through a signed-in person's access)", () => {
  // The same filter as getTeamChatSummary in src/actions/team-chat.ts.
  async function unreadFor(who: "A" | "B", me: string, since: string): Promise<number> {
    const c = await signedIn(who);
    const { count, error } = await c
      .from("team_chat_messages")
      .select("id", { count: "exact", head: true })
      .eq("idea_id", ideaId)
      .is("deleted_at", null)
      .like("body", "own % probe") // only this test's two messages, whatever else runs at the same time
      .or(`author_id.neq.${me},posted_via.in.(ai_session,telegram)`)
      .gt("created_at", since);
    expect(error).toBeNull();
    return count ?? 0;
  }

  test("my own Telegram message counts for me, my own website message does not, a teammate sees both", async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const ins = await supabaseAdmin.from("team_chat_messages").insert([
      { idea_id: ideaId, author_id: userA, body: "own telegram probe", posted_via: "telegram" },
      { idea_id: ideaId, author_id: userA, body: "own website probe", posted_via: "board" },
    ]);
    expect(ins.error).toBeNull();
    expect(await unreadFor("A", userA, since)).toBe(1);
    expect(await unreadFor("B", userB, since)).toBe(2);
  });
});

