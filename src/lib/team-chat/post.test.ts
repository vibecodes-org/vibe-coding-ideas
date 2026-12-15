import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { fakeSupabase, type FakeCall, type FakeResult } from "@/test/fake-supabase";
import { postTeamChatMessage, AI_POST_LIMIT, AI_RATE_LIMIT_MESSAGE } from "./post";

const IDEA = "idea-1";
const OWNER = "owner-1";
const ANN = "ann-1";
const BOT = "bot-1";
const OUTSIDER = "outsider-1";

const eq = (c: FakeCall, col: string) =>
  (c.filters.find(([f, v]) => f === "eq" && Array.isArray(v) && v[0] === col)?.[1] as unknown[] | undefined)?.[1];

function setup(opts: { aiCount?: number; annPrefs?: Record<string, boolean> | null; notifError?: boolean; sessError?: boolean } = {}) {
  const fake = fakeSupabase({
    tables: {
      ideas: (c: FakeCall) =>
        c.columns === "author_id" ? { data: { author_id: OWNER } } : { data: eq(c, "author_id") === OWNER ? { id: IDEA } : null },
      collaborators: (c: FakeCall) =>
        c.columns === "user_id" ? { data: [{ user_id: ANN }] } : { data: eq(c, "user_id") === ANN ? { id: "c1" } : null },
      idea_agents: (c: FakeCall) =>
        c.columns === "bot_id" ? { data: [{ bot_id: BOT }] } : { data: eq(c, "bot_id") === BOT ? { id: "a1" } : null },
      users: () => ({
        data: [
          { id: OWNER, full_name: "Nick Owner", is_bot: false, notification_preferences: null },
          { id: ANN, full_name: "Ann Lee", is_bot: false, notification_preferences: opts.annPrefs ?? null },
          { id: BOT, full_name: "Atlas", is_bot: true, notification_preferences: null },
        ],
      }),
      team_chat_messages: (c: FakeCall) =>
        c.op === "insert"
          ? { data: { id: "m1", ...(c.payload as object) } }
          : ({ data: null, count: opts.aiCount ?? 0 } as FakeResult),
      notifications: () => ({ error: opts.notifError ? { message: "denied" } : null }),
      team_chat_message_sessions: () => ({ error: opts.sessError ? { message: "denied" } : null }),
    },
  });
  return { fake, client: fake.client as unknown as SupabaseClient<Database> };
}

const inserts = (calls: FakeCall[], table: string) => calls.filter((c) => c.table === table && c.op === "insert");

describe("postTeamChatMessage", () => {
  it("posts a board message and notifies a mentioned collaborator once", async () => {
    const { fake, client } = setup();
    const r = await postTeamChatMessage(client, {
      ideaId: IDEA, authorId: OWNER, body: "hello @Ann Lee", postedVia: "board",
    });
    expect(r.mentionedCount).toBe(1);
    const notifs = inserts(fake.calls, "notifications");
    expect(notifs).toHaveLength(1);
    expect(notifs[0].payload).toEqual([
      expect.objectContaining({ user_id: ANN, actor_id: OWNER, type: "team_chat_mention", idea_id: IDEA, team_chat_message_id: "m1" }),
    ]);
  });

  it("creates nothing when the switch is off, for self mentions, or for people not on the team", async () => {
    const off = setup({ annPrefs: { team_chat_mentions: false } });
    await postTeamChatMessage(off.client, { ideaId: IDEA, authorId: OWNER, body: "@Ann Lee hi", postedVia: "board" });
    expect(inserts(off.fake.calls, "notifications")).toHaveLength(0);

    const self = setup();
    await postTeamChatMessage(self.client, { ideaId: IDEA, authorId: OWNER, body: "@Nick Owner @Zed Nobody", postedVia: "board" });
    expect(inserts(self.fake.calls, "notifications")).toHaveLength(0);
  });

  it("notifies an agent mention on the agent's own user record", async () => {
    const { fake, client } = setup();
    await postTeamChatMessage(client, { ideaId: IDEA, authorId: OWNER, body: "@Atlas can you look?", postedVia: "board" });
    expect((inserts(fake.calls, "notifications")[0].payload as { user_id: string }[])[0].user_id).toBe(BOT);
  });

  it("refuses a caller who is not on the team", async () => {
    const { client } = setup();
    await expect(
      postTeamChatMessage(client, { ideaId: IDEA, authorId: OUTSIDER, body: "hi", postedVia: "board" })
    ).rejects.toThrow("Only the project team");
  });

  it("allows the 10th AI post in five minutes and refuses the 11th", async () => {
    const ok = setup({ aiCount: AI_POST_LIMIT - 1 });
    await expect(
      postTeamChatMessage(ok.client, { ideaId: IDEA, authorId: OWNER, body: "ping", postedVia: "ai_session" })
    ).resolves.toBeTruthy();
    const full = setup({ aiCount: AI_POST_LIMIT });
    await expect(
      postTeamChatMessage(full.client, { ideaId: IDEA, authorId: OWNER, body: "ping", postedVia: "agent" })
    ).rejects.toThrow(AI_RATE_LIMIT_MESSAGE);
  });

  it("does not rate limit board messages", async () => {
    const { client } = setup({ aiCount: 99 });
    await expect(
      postTeamChatMessage(client, { ideaId: IDEA, authorId: OWNER, body: "ping", postedVia: "board" })
    ).resolves.toBeTruthy();
  });

  it("refuses a 4001-character message", async () => {
    const { client } = setup();
    await expect(
      postTeamChatMessage(client, { ideaId: IDEA, authorId: OWNER, body: "a".repeat(4001), postedVia: "board" })
    ).rejects.toThrow("4000");
  });

  it("reports (not hides) a failed mention notification", async () => {
    const { client } = setup({ notifError: true });
    const r = await postTeamChatMessage(client, { ideaId: IDEA, authorId: OWNER, body: "@Ann Lee", postedVia: "board" });
    expect(r.notifyFailed).toBe(true);
  });

  it("sets the tool name and records the session id privately for a proven session post", async () => {
    const { fake, client } = setup();
    await postTeamChatMessage(client, {
      ideaId: IDEA, authorId: OWNER, body: "done", postedVia: "ai_session",
      session: { tool: "codex", sid: "sid-secret", userId: OWNER },
    });
    const msg = inserts(fake.calls, "team_chat_messages")[0].payload as Record<string, unknown>;
    expect(msg.session_tool).toBe("codex");
    expect(JSON.stringify(msg)).not.toContain("sid-secret");
    expect(inserts(fake.calls, "team_chat_message_sessions")[0].payload).toEqual({
      message_id: "m1", sid: "sid-secret", user_id: OWNER,
    });
  });

  it("an agent post keeps no tool name but still records the session", async () => {
    const { fake, client } = setup();
    await postTeamChatMessage(client, {
      ideaId: IDEA, authorId: BOT, callerId: OWNER, body: "done", postedVia: "agent",
      session: { tool: "claude", sid: "s1", userId: OWNER },
    });
    const msg = inserts(fake.calls, "team_chat_messages")[0].payload as Record<string, unknown>;
    expect(msg.session_tool).toBeUndefined();
    expect(inserts(fake.calls, "team_chat_message_sessions")).toHaveLength(1);
  });

  it("keeps the post when the session record cannot be written", async () => {
    const { client } = setup({ sessError: true });
    const r = await postTeamChatMessage(client, {
      ideaId: IDEA, authorId: OWNER, body: "done", postedVia: "ai_session",
      session: { tool: "claude", sid: "s1", userId: OWNER },
    });
    expect(r.message.id).toBe("m1");
  });

  it("without a session sets no tool name", async () => {
    const { fake, client } = setup();
    await postTeamChatMessage(client, { ideaId: IDEA, authorId: OWNER, body: "x", postedVia: "ai_session" });
    expect((inserts(fake.calls, "team_chat_messages")[0].payload as Record<string, unknown>).session_tool).toBeUndefined();
    expect(inserts(fake.calls, "team_chat_message_sessions")).toHaveLength(0);
  });
});
