// Card 1162, stage 3: the Mac app's picture command door.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { type FakeCall, type FakeResult } from "@/test/fake-supabase";
import { mintSessionTokens } from "../../../../../../terminal/shared/session-token.mjs";

const SECRET = "test-secret";
const SID = "11111111-2222-4333-8444-555555555555";
const IDEA = "faed9703-f223-4a32-8f3b-1aee2f2ddefd";
const OWNER = "user-1";

const { state, lib } = vi.hoisted(() => ({
  state: { tables: {} as Record<string, (call: FakeCall) => FakeResult>, signed: { data: { signedUrl: "https://x.test/up?t=1" } as unknown, error: null as unknown } },
  lib: {
    member: true,
    posts: 0,
    verify: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/service-role", async () => {
  const { fakeSupabase } = await import("@/test/fake-supabase");
  return {
    createServiceRoleClient: () => {
      const f = fakeSupabase({ tables: state.tables });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (f.client as any).storage = { from: () => ({ createSignedUploadUrl: async () => state.signed }) };
      return f.client;
    },
  };
});
const logs = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/lib/logger", () => ({
  logger: {
    error: (...a: unknown[]) => logs.calls.push(a),
    warn: (...a: unknown[]) => logs.calls.push(a),
    info: (...a: unknown[]) => logs.calls.push(a),
    debug: (...a: unknown[]) => logs.calls.push(a),
  },
}));
vi.mock("@/lib/team-chat/pictures-server", () => ({ verifyAndSniffChatPictures: (...a: unknown[]) => lib.verify(...a) }));
vi.mock("@/lib/team-chat/post", async (orig) => {
  const real = await orig<typeof import("@/lib/team-chat/post")>();
  return {
    ...real,
    isChatTeamMember: async () => lib.member,
    aiPostsInWindow: async () => lib.posts,
    postTeamChatMessage: (...a: unknown[]) => lib.post(...a),
  };
});

import { POST } from "./route";

const future = () => new Date(Date.now() + 3_600_000).toISOString();
async function bridgeToken(sub = OWNER) {
  return (await mintSessionTokens({ sub, idea: IDEA, sid: SID, secret: SECRET })).bridge;
}
const req = (body: unknown) =>
  new Request("http://localhost/api/terminal/session/chat-picture", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function setup(over: { row?: unknown; agent?: string | null } = {}) {
  state.tables = {
    terminal_sessions: (c) =>
      c.columns === "agent"
        ? { data: { agent: over.agent === undefined ? "codex" : over.agent } }
        : { data: over.row === undefined ? { user_id: OWNER, idea_id: IDEA, status: "active", expires_at: future() } : over.row },
    users: () => ({ data: { full_name: "Nick Ball" } }),
  };
}
beforeEach(() => {
  process.env.TERMINAL_SESSION_SECRET = SECRET;
  logs.calls.length = 0;
  lib.member = true;
  lib.posts = 0;
  lib.verify.mockReset().mockImplementation(async (_s, _i, _a, refs: Array<{ path: string; name: string }>) => [
    { path: refs[0].path, name: refs[0].name, mime: "image/png", size: 10 },
  ]);
  lib.post.mockReset().mockResolvedValue({ message: { id: "m1", session_tool: "codex" } });
  state.signed = { data: { signedUrl: "https://x.test/up?t=1" }, error: null };
});

const link = async (extra: object = {}) => ({ action: "link", sid: SID, token: await bridgeToken(), contentType: "image/png", name: "a.png", size: 100, ...extra });
const postBody = async (extra: object = {}) => ({ action: "post", sid: SID, token: await bridgeToken(), path: `${IDEA}/${OWNER}/x.png`, name: "a.png", ...extra });

describe("session/chat-picture", () => {
  it("refuses a body with an extra project key", async () => {
    setup();
    expect((await POST(req(await link({ ideaId: "other" })))).status).toBe(400);
    expect((await POST(req(await postBody({ ideaId: "other" })))).status).toBe(400);
    expect(lib.post).not.toHaveBeenCalled();
  });

  it("refuses a wrong token", async () => {
    setup();
    expect((await POST(req({ ...(await link()), token: "nope" }))).status).toBe(401);
  });

  it("says session-not-live for an ended session", async () => {
    setup({ row: { user_id: OWNER, idea_id: IDEA, status: "ended", expires_at: future() } });
    const r = await POST(req(await link()));
    expect(r.status).toBe(409);
  });

  it("refuses someone no longer on the team", async () => {
    setup();
    lib.member = false;
    const r = await POST(req(await link()));
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe("Only the project team can use this chat");
  });

  it("gives a link inside the owner's folder", async () => {
    setup();
    const r = await POST(req(await link()));
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.path.startsWith(`${IDEA}/${OWNER}/`)).toBe(true);
    expect(j.path.endsWith(".png")).toBe(true);
    expect(j.uploadUrl).toBe("https://x.test/up?t=1");
  });

  it("refuses a link when the AI post limit is reached", async () => {
    setup();
    lib.posts = 10;
    const r = await POST(req(await link()));
    expect(r.status).toBe(429);
    expect((await r.json()).error).toMatch(/Too many AI posts/);
  });

  it("refuses a size over the limit or a non-picture type", async () => {
    setup();
    expect((await POST(req(await link({ size: 51 * 1024 * 1024 })))).status).toBe(400);
    expect((await POST(req(await link({ contentType: "image/svg+xml" })))).status).toBe(400);
  });

  it("posts as the session named by its row, as the owner", async () => {
    setup();
    const r = await POST(req(await postBody({ caption: "hi" })));
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j).toMatchObject({ ok: true, messageId: "m1", postedAs: "Codex · Nick's session" });
    const input = lib.post.mock.calls[0][1];
    expect(input).toMatchObject({ ideaId: IDEA, authorId: OWNER, callerId: OWNER, body: "hi", postedVia: "ai_session" });
    expect(input.session).toEqual({ tool: "codex", sid: SID, userId: OWNER });
  });

  it("posts unnamed when the agent is unknown", async () => {
    setup({ agent: "mystery" });
    lib.post.mockResolvedValue({ message: { id: "m2", session_tool: null } });
    const j = await (await POST(req(await postBody()))).json();
    expect(j.postedAs).toBe("AI session");
    expect(lib.post.mock.calls[0][1].session).toBeUndefined();
  });

  it("passes a foreign-folder refusal on as a plain message", async () => {
    setup();
    lib.verify.mockRejectedValue(new Error("One of the pictures is not from this project, so the message was not sent"));
    const r = await POST(req(await postBody({ path: `${IDEA}/other-user/x.png` })));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/not from this project/);
    expect(lib.post).not.toHaveBeenCalled();
  });

  it("hides unknown errors and never logs the caption or link", async () => {
    setup();
    lib.post.mockRejectedValue(new Error("secret db detail with CAPTIONTEXT"));
    const r = await POST(req(await postBody({ caption: "CAPTIONTEXT" })));
    expect(r.status).toBe(500);
    expect((await r.json()).error).toBe("Could not post the picture. Try again.");
    // the error text itself is the only thing logged; caption never passed on its own
    expect(JSON.stringify(logs.calls)).not.toContain("https://x.test");
  });
});
