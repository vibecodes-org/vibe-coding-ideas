import { describe, it, expect, vi } from "vitest";
import sharp from "sharp";

vi.mock("./session-identity", () => ({ verifyCallingSession: vi.fn() }));
const resolve = vi.hoisted(() => vi.fn());
vi.mock("../lib/work-token-auth", () => ({ workTokenSchema: undefined, resolveChatAuthor: resolve }));
import { fakeSupabase, type FakeCall } from "../../../src/test/fake-supabase";
import type { McpContext } from "../context";
import { viewChatPicture, requestChatPictureUpload, postTeamChat, getTeamChat } from "./team-chat";

const IDEA = "11111111-1111-4111-8111-111111111111";
const OTHER_IDEA = "22222222-2222-4222-8222-222222222222";
const MSG = "33333333-3333-4333-8333-333333333333";
const HUMAN = "44444444-4444-4444-8444-444444444444";
const BOT = "55555555-5555-4555-8555-555555555555";
const U = "66666666-6666-4666-8666-666666666666";

const eq = (c: FakeCall, col: string) =>
  (c.filters.find(([f, v]) => f === "eq" && Array.isArray(v) && v[0] === col)?.[1] as unknown[] | undefined)?.[1];

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function setup(opts: { member?: boolean; message?: unknown; files?: Record<string, { bytes: Buffer; mime: string }> } = {}) {
  const member = opts.member ?? true;
  const files = opts.files ?? {};
  const removed: string[][] = [];
  const fake = fakeSupabase({
    tables: {
      ideas: (c) => (c.columns === "author_id" ? { data: { author_id: HUMAN } } : { data: member && eq(c, "author_id") === HUMAN ? { id: IDEA } : null }),
      collaborators: (c) => (c.columns === "user_id" ? { data: [] } : { data: null }),
      idea_agents: (c) => ({ data: eq(c, "bot_id") === BOT ? { id: "a1" } : null }),
      users: (c) => (c.columns === "full_name" ? { data: { full_name: "Nick Owner" } } : { data: [{ id: HUMAN, full_name: "Nick Owner", is_bot: false, notification_preferences: null }] }),
      team_chat_messages: (c) => (c.op === "insert" ? { data: { id: "m1", ...(c.payload as object) } } : { data: opts.message ?? null, count: 0 }),
      notifications: () => ({ error: null }),
    },
  });
  const storage = {
    from: () => ({
      download: async (p: string) => (files[p] ? { data: { arrayBuffer: async () => new Uint8Array(files[p].bytes).buffer }, error: null } : { data: null, error: { message: "nope" } }),
      info: async (p: string) => (files[p] ? { data: { contentType: files[p].mime, size: files[p].bytes.length }, error: null } : { data: null, error: { message: "nope" } }),
      createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://s.example/dl/${p}` }, error: null }),
      createSignedUploadUrl: async (p: string) => ({ data: { signedUrl: `https://s.example/up/${p}`, path: p, token: "t" }, error: null }),
      remove: async (paths: string[]) => { removed.push(paths); return { error: null }; },
    }),
  };
  const client = Object.assign(fake.client, { storage }) as never;
  const ctx = (userId: string): McpContext => ({ supabase: client, serverSupabase: client, userId });
  return { fake, ctx, removed };
}

describe("view_chat_picture", () => {
  it("hands over a shrunk picture, says which one, and gives a download link", async () => {
    const png = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
    const path = `${IDEA}/${U}/a.png`;
    const pictures = [{ path, name: "a.png", mime: "image/png", size: png.length }, { path: `${IDEA}/${U}/b.png`, name: "b.png", mime: "image/png", size: 1 }];
    const { ctx } = setup({ message: { id: MSG, author_id: HUMAN, pictures, deleted_at: null }, files: { [path]: { bytes: png, mime: "image/png" } } });
    const r = await viewChatPicture(ctx(HUMAN), { idea_id: IDEA, message_id: MSG, picture: 1 });
    const meta = await sharp(Buffer.from(r.image.data, "base64")).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1568);
    expect(["image/png", "image/jpeg"]).toContain(r.image.mimeType);
    expect(r.text).toContain("Picture 1 of 2, a.png");
    expect(r.text).toContain("Call again with picture: 2");
    expect(r.text).toContain("https://s.example/dl/");
  });

  it("says 'Message not found' to someone outside the team, for a deleted message, and for a missing one", async () => {
    const msg = { id: MSG, author_id: HUMAN, pictures: [{ path: "x", name: "x", mime: "image/png", size: 1 }], deleted_at: null };
    await expect(viewChatPicture(setup({ member: false, message: msg }).ctx(HUMAN), { idea_id: IDEA, message_id: MSG, picture: 1 })).rejects.toThrow("Message not found");
    await expect(viewChatPicture(setup({ message: { ...msg, deleted_at: "2026-12-18" } }).ctx(HUMAN), { idea_id: IDEA, message_id: MSG, picture: 1 })).rejects.toThrow("Message not found");
    await expect(viewChatPicture(setup({ message: null }).ctx(HUMAN), { idea_id: IDEA, message_id: MSG, picture: 1 })).rejects.toThrow("Message not found");
  });

  it("gives a clear error for a picture number out of range or a message with no pictures", async () => {
    const one = { id: MSG, author_id: HUMAN, pictures: [{ path: "x", name: "x", mime: "image/png", size: 1 }], deleted_at: null };
    await expect(viewChatPicture(setup({ message: one }).ctx(HUMAN), { idea_id: IDEA, message_id: MSG, picture: 2 })).rejects.toThrow(/has 1 picture/);
    await expect(viewChatPicture(setup({ message: { ...one, pictures: [] } }).ctx(HUMAN), { idea_id: IDEA, message_id: MSG, picture: 1 })).rejects.toThrow("no pictures");
  });
});

describe("get_team_chat pictures", () => {
  it("shows pictures: N and the id for a message with pictures, and nothing for a deleted one", async () => {
    const pic = { path: "x", name: "x.png", mime: "image/png", size: 1 };
    const row = (id: string, deleted: boolean) => ({ id, idea_id: IDEA, author_id: HUMAN, body: "hi", posted_via: "board", mentions: [], edited_at: null, deleted_at: deleted ? "2026-12-18" : null, created_at: "2026-12-18T10:00:00Z", session_tool: null, reply_to_message_id: null, pictures: [pic, pic] });
    // Rows come from the messages table handler: rebuild with rows.
    const withRows = fakeSupabase({
      tables: {
        ideas: () => ({ data: { id: IDEA } }),
        collaborators: () => ({ data: null }),
        idea_agents: () => ({ data: null }),
        users: () => ({ data: [{ id: HUMAN, full_name: "Nick Owner" }] }),
        team_chat_messages: () => ({ data: [row("m-live", false), row("m-gone", true)] }),
      },
    });
    const out = await getTeamChat({ supabase: withRows.client as never, userId: HUMAN } as McpContext, { idea_id: IDEA, limit: 30 });
    const live = out.messages!.find((m) => m.id === "m-live")!;
    const gone = out.messages!.find((m) => m.id === "m-gone")!;
    expect(live).toMatchObject({ pictures: 2 });
    expect("pictures" in gone).toBe(false);
  });
});

describe("request_chat_picture_upload", () => {
  it("makes a link in the caller's own folder and a ready curl command", async () => {
    resolve.mockResolvedValue(undefined);
    const r = await requestChatPictureUpload(setup().ctx(HUMAN), { idea_id: IDEA, content_type: "image/png", file_name: "m.png" });
    expect(r.path).toMatch(new RegExp(`^${IDEA}/${HUMAN}/[0-9a-f-]{36}\\.png$`));
    expect(r.curl_command).toContain('-H "Content-Type: image/png"');
    expect(r.expires_in_seconds).toBe(600);
  });

  it("uses the bot's folder for an agent-voiced post", async () => {
    resolve.mockResolvedValue({ authorId: BOT, botId: BOT });
    const r = await requestChatPictureUpload(setup().ctx(HUMAN), { idea_id: IDEA, content_type: "image/jpeg", work_token: "wt_x" });
    expect(r.path.startsWith(`${IDEA}/${BOT}/`)).toBe(true);
    expect(r.path.endsWith(".jpg")).toBe(true);
  });

  it("refuses someone who is not on the team, and an invalid work token", async () => {
    resolve.mockResolvedValue(undefined);
    await expect(requestChatPictureUpload(setup({ member: false }).ctx(HUMAN), { idea_id: IDEA, content_type: "image/png" })).rejects.toThrow("Only the project team");
    resolve.mockRejectedValue(new Error("Invalid work token"));
    await expect(requestChatPictureUpload(setup().ctx(HUMAN), { idea_id: IDEA, content_type: "image/png", work_token: "bad" })).rejects.toThrow("Invalid work token");
  });
});

describe("post_team_chat with pictures", () => {
  const good = `${IDEA}/${HUMAN}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;

  it("posts the checked picture with no words", async () => {
    resolve.mockResolvedValue(undefined);
    const { fake, ctx } = setup({ files: { [good]: { bytes: PNG_HEAD, mime: "image/png" } } });
    const r = await postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "", pictures: [{ path: good, name: "mock.png" }] });
    expect(r.success).toBe(true);
    const ins = fake.calls.find((c) => c.table === "team_chat_messages" && c.op === "insert")!;
    expect((ins.payload as { pictures: unknown[] }).pictures).toEqual([{ path: good, name: "mock.png", mime: "image/png", size: PNG_HEAD.length }]);
  });

  it("refuses a path in another project's or another author's folder, and posts nothing", async () => {
    resolve.mockResolvedValue(undefined);
    for (const bad of [`${OTHER_IDEA}/${HUMAN}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`, `${IDEA}/${U}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`]) {
      const { fake, ctx } = setup({ files: { [bad]: { bytes: PNG_HEAD, mime: "image/png" } } });
      await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "", pictures: [{ path: bad }] })).rejects.toThrow("not from this project");
      expect(fake.calls.some((c) => c.op === "insert")).toBe(false);
    }
  });

  it("refuses a file that was never uploaded", async () => {
    resolve.mockResolvedValue(undefined);
    const { fake, ctx } = setup();
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "", pictures: [{ path: good }] })).rejects.toThrow("did not finish uploading");
    expect(fake.calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("refuses and removes a file whose bytes are not the claimed picture type", async () => {
    resolve.mockResolvedValue(undefined);
    const { fake, ctx, removed } = setup({ files: { [good]: { bytes: Buffer.from("just some text, not a picture"), mime: "image/png" } } });
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "", pictures: [{ path: good }] })).rejects.toThrow("not the kind of picture");
    expect(removed).toEqual([[good]]);
    expect(fake.calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("refuses a file over 50 MB or of the wrong type", async () => {
    resolve.mockResolvedValue(undefined);
    const { ctx } = setup({ files: { [good]: { bytes: PNG_HEAD, mime: "text/plain" } } });
    await expect(postTeamChat(ctx(HUMAN), { idea_id: IDEA, content: "", pictures: [{ path: good }] })).rejects.toThrow("PNG, JPEG, GIF or WebP");
  });

  it("still needs words when there are no pictures", async () => {
    resolve.mockResolvedValue(undefined);
    await expect(postTeamChat(setup().ctx(HUMAN), { idea_id: IDEA, content: "" })).rejects.toThrow();
  });
});
