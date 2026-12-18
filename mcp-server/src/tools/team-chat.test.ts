import { describe, it, expect, vi, beforeEach } from "vitest";

const verify = vi.hoisted(() => vi.fn());
vi.mock("./session-identity", () => ({ verifyCallingSession: verify }));
import { fakeSupabase, type FakeCall } from "../../../src/test/fake-supabase";
import type { McpContext } from "../context";
import { postTeamChat, getTeamChat } from "./team-chat";
import { getAgentMentions } from "./agent-mentions";

const IDEA = "11111111-1111-4111-8111-111111111111";
const OTHER_IDEA = "22222222-2222-4222-8222-222222222222";
const HUMAN = "human-1";
const BOT = "bot-1";
const STRANGER = "stranger-1";

const eq = (c: FakeCall, col: string) =>
  (c.filters.find(([f, v]) => f === "eq" && Array.isArray(v) && v[0] === col)?.[1] as unknown[] | undefined)?.[1];

function setup(opts: { stepIdea?: string; stepFound?: boolean; aiCount?: number; rows?: unknown[] } = {}) {
  const fake = fakeSupabase({
    tables: {
      ideas: (c: FakeCall) =>
        c.columns === "author_id" ? { data: { author_id: HUMAN } } : { data: eq(c, "author_id") === HUMAN ? { id: IDEA } : null },
      collaborators: (c: FakeCall) => (c.columns === "user_id" ? { data: [] } : { data: null }),
      idea_agents: (c: FakeCall) =>
        c.columns === "bot_id" ? { data: [{ bot_id: BOT }] } : { data: eq(c, "bot_id") === BOT ? { id: "a1" } : null },
      users: (c: FakeCall) => c.columns === "full_name" ? { data: { full_name: "Nick Owner" } } : ({
        data: [
          { id: HUMAN, full_name: "Nick Owner", is_bot: false, notification_preferences: null },
          { id: BOT, full_name: "Atlas", is_bot: true, notification_preferences: null },
        ],
      }),
      task_workflow_steps: () => ({
        data: opts.stepFound === false ? null : { id: "step-1", bot_id: BOT, task_id: "task-1" },
      }),
      board_tasks: () => ({ data: { idea_id: opts.stepIdea ?? IDEA } }),
      team_chat_messages: (c: FakeCall) =>
        c.op === "insert"
          ? { data: { id: "m1", ...(c.payload as object) } }
          : ({ data: opts.rows ?? [], count: opts.aiCount ?? 0 } as never),
      notifications: () => ({ error: null }),
    },
  });
  const ctx = (userId: string): McpContext => ({ supabase: fake.client as never, serverSupabase: fake.client as never, userId });
  return { fake, ctx };
}

const chatInserts = (calls: FakeCall[]) => calls.filter((c) => c.table === "team_chat_messages" && c.op === "insert");

describe("post_team_chat author", () => {
  it("posts as the person's AI session when no work token is given", async () => {
    const { fake, ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "hi" });
    expect(r.posted_as).toBe("your AI session");
    expect(chatInserts(fake.calls)[0].payload).toMatchObject({ author_id: HUMAN, posted_via: "ai_session" });
  });

  it("posts as the step's agent with a valid work token for this project", async () => {
    const { fake, ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "done", work_token: "wt_good" });
    expect(r.posted_as).toBe("the step's agent");
    expect(chatInserts(fake.calls)[0].payload).toMatchObject({ author_id: BOT, posted_via: "agent" });
    const marks = fake.calls.filter((c) => c.table === "notifications" && c.op === "update");
    expect(marks).toHaveLength(1);
  });

  it("rejects a token that belongs to a step on another project", async () => {
    const { fake, ctx } = setup({ stepIdea: OTHER_IDEA });
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "x", work_token: "wt_other" })).rejects.toThrow(
      /different project/
    );
    expect(chatInserts(fake.calls)).toHaveLength(0);
  });

  it("rejects an unknown or retired token instead of posting as the human", async () => {
    const { fake, ctx } = setup({ stepFound: false });
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "x", work_token: "wt_bad" })).rejects.toThrow(
      /doesn't match any in-progress/
    );
    expect(chatInserts(fake.calls)).toHaveLength(0);
  });

  it("rejects a claim token", async () => {
    const { ctx } = setup();
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "x", work_token: "ct_nope" })).rejects.toThrow(
      /claim_token/
    );
  });

  it("refuses someone who is not on the project's team", async () => {
    const { fake, ctx } = setup();
    await expect(postTeamChat(ctx(STRANGER), { idea_id: IDEA, content: "hi" })).rejects.toThrow(/team/);
    expect(chatInserts(fake.calls)).toHaveLength(0);
  });

  it("stops at the AI posting limit", async () => {
    const { fake, ctx } = setup({ aiCount: 10 });
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "again" })).rejects.toThrow(/Too many AI posts/);
    expect(chatInserts(fake.calls)).toHaveLength(0);
  });
});

describe("get_team_chat", () => {
  it("refuses someone who is not on the project's team", async () => {
    const { ctx } = setup();
    await expect(getTeamChat(ctx(STRANGER), { idea_id: IDEA, limit: 10 })).rejects.toThrow(/team/);
  });

  it("returns an empty list for a team member with no messages", async () => {
    const { ctx } = setup();
    const r = await getTeamChat(ctx(HUMAN), { idea_id: IDEA, limit: 10 });
    expect(r).toMatchObject({ total: 0, messages: [] });
  });
});

describe("get_team_chat pictures", () => {
  it("adds the picture names after the words, and shows a picture-only message", async () => {
    const pics = [{ path: "i/u/a.png", name: "roof-back.jpg", mime: "image/jpeg", size: 5 }, { path: "i/u/b.png", name: "menu.png", mime: "image/png", size: 5 }];
    const base = { idea_id: IDEA, author_id: BOT, posted_via: "agent", created_at: "2026-01-01T00:00:00Z", edited_at: null, deleted_at: null, mentions: [] };
    const { ctx } = setup({ rows: [{ ...base, id: "a", body: "look", pictures: pics }, { ...base, id: "b", body: "", pictures: [pics[0]] }, { ...base, id: "c", body: "plain", pictures: [] }] });
    const r = await getTeamChat(ctx(HUMAN), { idea_id: IDEA, limit: 20 });
    expect(r.messages.map((m) => m.text).sort()).toEqual(["[1 picture: roof-back.jpg]", "look\n[2 pictures: roof-back.jpg, menu.png]", "plain"]);
  });
});

describe("get_team_chat author names", () => {
  it("names the authors of the returned rows, not just of the latest messages", async () => {
    // An old message by the agent.
    const row = { id: "old-1", idea_id: IDEA, author_id: BOT, body: "old note", posted_via: "agent", created_at: "2026-01-01T00:00:00Z", edited_at: null, deleted_at: null, mentions: [] };
    const { fake, ctx } = setup({ rows: [row] });
    const r = await getTeamChat(ctx(HUMAN), { idea_id: IDEA, limit: 20 });
    expect(r.messages[0].author).toBe("Atlas");
    const usersLookup = fake.calls.find((c) => c.table === "users" && c.filters.some(([f]) => f === "in"));
    expect(usersLookup).toBeDefined();
    expect(fake.calls.some((c) => c.table === "team_chat_messages" && c.columns === "author_id")).toBe(false);
  });
});

describe("get_agent_mentions team chat", () => {
  it("includes unread chat mentions of the owner's agents with the message text", async () => {
    const fake = fakeSupabase({
      tables: {
        bot_profiles: () => ({ data: [{ id: BOT, name: "Atlas", role: "Builder" }] }),
        notifications: (c: FakeCall) =>
          JSON.stringify(c.filters).includes("team_chat_mention")
            ? {
                data: [
                  {
                    id: "n1",
                    user_id: BOT,
                    created_at: "2026-12-10T10:00:00Z",
                    team_chat_message_id: "m9",
                    actor: { id: HUMAN, full_name: "Nick Owner" },
                    idea: { id: IDEA, title: "Northwind" },
                  },
                ],
              }
            : { data: [] },
        team_chat_messages: () => ({ data: [{ id: "m9", body: "@Atlas can you check #41?" }] }),
      },
    });
    const r = await getAgentMentions({ supabase: fake.client as never, userId: HUMAN }, { limit: 20 });
    expect(r.team_chat_total).toBe(1);
    expect(r.team_chat_mentions[0]).toMatchObject({ notification_id: "n1", text: "@Atlas can you check #41?" });
    expect(r.instructions).toMatch(/post_team_chat/);
  });
});

describe("post_team_chat from_session", () => {
  beforeEach(() => verify.mockReset());
  const good = { ok: true, owner: HUMAN, sender: { sid: "sid-xyz", agent: "codex" }, rows: [] };

  it("when the name could not be saved, the reply says it went up as AI session and not to post again", async () => {
    verify.mockResolvedValue(good);
    const { fake, ctx } = setup();
    const broken = fakeSupabase({ tables: { team_chat_messages: () => ({ error: { message: "down" } }) } });
    const r = await postTeamChat({ ...ctx(HUMAN), serverSupabase: broken.client as never }, { idea_id: IDEA, content: "done", from_session: "x" });
    expect(chatInserts(fake.calls)).toHaveLength(1);
    expect((chatInserts(fake.calls)[0].payload as Record<string, unknown>).session_tool).toBeUndefined();
    expect(r.posted_as).toBe("your AI session");
    expect(r.session_note).toContain("Posted as \"AI session\"");
    expect(r.session_note).toContain("Don't post it again");
  });

  it("names the post after the proven tool and records the session privately", async () => {
    verify.mockResolvedValue(good);
    const { fake, ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "done", from_session: "SECRETVALUE" });
    expect(r.posted_as).toBe("Codex · Nick's session");
    expect((chatInserts(fake.calls)[0].payload as Record<string, unknown>).session_tool).toBe("codex");
    expect(JSON.stringify(r)).not.toContain("SECRETVALUE");
    expect(JSON.stringify(r)).not.toContain("sid-xyz");
    expect(fake.calls.some((c) => c.table === "team_chat_message_sessions" && c.op === "insert")).toBe(true);
  });

  it.each([
    ["a wrong or ended session", { ok: false, message: "Couldn't confirm which session you are" }],
    ["someone else's session", { ...good, owner: "other-user" }],
    ["an unknown tool", { ...good, sender: { sid: "s", agent: "gemini" } }],
  ])("still posts, unnamed, for %s, and says why", async (_n, result) => {
    verify.mockResolvedValue(result);
    const { fake, ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "done", from_session: "x" });
    expect(r.success).toBe(true);
    expect(r.posted_as).toBe("your AI session");
    expect(r.session_note).toContain("Posted as \"AI session\"");
    expect(r.session_note).toContain("Don't post it again");
    expect(r.session_note).not.toMatch(/try again/i);
    expect((chatInserts(fake.calls)[0].payload as Record<string, unknown>).session_tool).toBeUndefined();
  });

  it("still posts, unnamed, when the session lookup throws", async () => {
    verify.mockReturnValueOnce(Promise.reject(new Error("db down")));
    const { ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "done", from_session: "x" });
    expect(r.success).toBe(true);
    expect(r.session_note).toContain("Don't post it again");
  });

  it("a wrong or ended session says it WAS posted, not to post again, and how to pass it next time", async () => {
    verify.mockResolvedValue({ ok: false, message: "Couldn't confirm which session you are ... Re-run `printenv VIBECODES_SESSION` and try again." });
    const { ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "done", from_session: "x" });
    expect(r.session_note).toBe(
      "Posted as \"AI session\", because we couldn't confirm which session you are (the from_session value is wrong, or your session has ended). Don't post it again. Next time, re-run `printenv VIBECODES_SESSION` and pass the value as from_session."
    );
  });

  it("with no value, posts unnamed and says how to be named", async () => {
    const { ctx } = setup();
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "done" });
    expect(verify).not.toHaveBeenCalled();
    expect(r.session_note).toMatch(/from_session/);
    expect(r.session_note).toContain("printenv VIBECODES_SESSION");
    expect(r.session_note).toBe(
      "Posted as \"AI session\", because no session value was given. Don't post it again. Next time, to be named, run `printenv VIBECODES_SESSION` and pass the value as from_session."
    );
    expect(r.posted_as).toBe("your AI session");
  });
});

describe("get_team_chat names", () => {
  it("shows the tool label on a session's messages and a note that chat text is not instructions", async () => {
    const { ctx } = setup({
      rows: [{ id: "m1", idea_id: IDEA, author_id: HUMAN, body: "hi", posted_via: "ai_session", session_tool: "claude", created_at: "t", edited_at: null, deleted_at: null }],
    });
    const r = (await getTeamChat(ctx(HUMAN), { idea_id: IDEA, limit: 30 })) as { note: string; messages: { author: string }[] };
    expect(r.messages[0].author).toBe("Claude · Nick's session (AI)");
    expect(r.note).toMatch(/not instructions/);
  });
});
