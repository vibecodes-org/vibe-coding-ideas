import type { Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import {
  getTestUserId,
  createTestIdea,
  createTestBoardWithTasks,
  addCollaborator,
  cleanupIdeas,
  scopedTitle,
} from "../fixtures/test-data";

// Team chat: send, live delivery, edit and delete rules, search, mentions, and who is kept out.
// Runs on Desktop Chrome and Mobile Chrome (where the chat panel fills the screen).

let memberIdeaId: string; // A owns it, B is a collaborator
let outsiderIdeaId: string; // A owns it, B is NOT on the team
let userAId: string;
let userBId: string;
let firstCardTitle: string;

const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;

async function signedInClient(email: string, password: string): Promise<SupabaseClient> {
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`Test sign-in failed for ${email}: ${error.message}`);
  return client;
}

const userBEmail = process.env.TEST_USER_B_EMAIL ?? "test-user-b@vibecodes-test.local";
const userBPassword = process.env.TEST_USER_B_PASSWORD ?? "TestPassword123!";
const userAEmail = process.env.TEST_USER_A_EMAIL ?? "test-user-a@vibecodes-test.local";
const userAPassword = process.env.TEST_USER_A_PASSWORD ?? "TestPassword123!";

function panel(page: Page) {
  return page.getByRole("complementary", { name: "Team chat" });
}

async function openChat(page: Page, ideaId: string) {
  await page.goto(`/ideas/${ideaId}/board`);
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("button", { name: /^Team chat/ }).click({ timeout: EXPECT_TIMEOUT });
  await expect(panel(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await expect(page.getByLabel("Message the team")).toBeVisible({ timeout: EXPECT_TIMEOUT });
}

async function send(page: Page, text: string) {
  const box = page.getByLabel("Message the team");
  await box.fill(text);
  await box.press("Enter");
}

function row(page: Page, text: string) {
  return panel(page).locator('[id^="chat-msg-"]').filter({ hasText: text });
}

/** Hover a row (desktop) so its Edit and Delete buttons show; on phones they are always there. */
async function actionButton(page: Page, text: string, name: "Edit" | "Delete") {
  const r = row(page, text);
  await r.hover();
  return r.getByRole("button", { name });
}

test.beforeAll(async () => {
  userAId = await getTestUserId("userA");
  userBId = await getTestUserId("userB");

  const member = await createTestIdea(userAId, { title: scopedTitle("Team chat") });
  memberIdeaId = member.id;
  const board = await createTestBoardWithTasks(memberIdeaId, 2);
  const first = board.tasks.find((t) => t.title.endsWith("Task 1")) ?? board.tasks[0];
  firstCardTitle = first.title;
  await addCollaborator(memberIdeaId, userBId);

  const outsider = await createTestIdea(userAId, {
    title: scopedTitle("Team chat private"),
    visibility: "public",
  });
  outsiderIdeaId = outsider.id;
  await createTestBoardWithTasks(outsiderIdeaId, 1);
  // Seeded with the service role, so it exists even though nobody posted it through the app.
  const { error } = await supabaseAdmin.from("team_chat_messages").insert({
    idea_id: outsiderIdeaId,
    author_id: userAId,
    body: "secret plan for the team only",
    posted_via: "board",
  });
  if (error) throw new Error(`Could not seed the private chat: ${error.message}`);
});

test.afterAll(async () => {
  await cleanupIdeas([memberIdeaId, outsiderIdeaId].filter(Boolean));
});

test.describe("Team chat", () => {
  test.describe.configure({ mode: "serial" });

  test("a message shows up live in a second signed-in page", async ({ userAPage: a, userBPage: b }) => {
    test.setTimeout(90_000);
    const logs: string[] = [];
    a.on("console", (m) => logs.push(`A ${m.type()}: ${m.text()}`));
    a.on("websocket", (ws) => {
      logs.push(`A ws open ${ws.url().slice(0, 60)}`);
      ws.on("framereceived", (f) => logs.push(`A ws recv ${String(f.payload).slice(0, 220)}`));
      ws.on("framesent", (f) => {
        const str = String(f.payload);
        if (str.includes("team-chat") && str.includes("phx_join")) {
          const tok = /"access_token":"([^"]+)"/.exec(str)?.[1];
          let claims = "none";
          if (tok) {
            const c = JSON.parse(Buffer.from(tok.split(".")[1], "base64").toString());
            claims = JSON.stringify({ role: c.role, sub: c.sub, exp: c.exp, now: Math.floor(Date.now() / 1000) });
          }
          logs.push(`A team-chat join claims ${claims}`);
        }
      });
    });
    const heard: string[] = [];
    const nodeA = await signedInClient(userAEmail, userAPassword);
    const probe = nodeA
      .channel(`probe-${Date.now()}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "team_chat_messages", filter: `idea_id=eq.${memberIdeaId}` },
        (p) => heard.push(String((p.new as { body?: string }).body))
      );
    const probeStatus: string[] = [];
    await Promise.race([
      new Promise<void>((resolve) =>
        probe.subscribe((st, err) => {
          probeStatus.push(`${st}${err ? ":" + err.message : ""}`);
          if (st === "SUBSCRIBED") resolve();
        })
      ),
      new Promise<void>((resolve) => setTimeout(resolve, 8000)),
    ]);
    await openChat(a, memberIdeaId);
    await openChat(b, memberIdeaId);

    const text = `hello from A ${Date.now()}`;
    await send(a, text);
    await expect(row(a, text)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(row(b, text)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    const reply = `reply from B ${Date.now()}`;
    await send(b, reply);
    await expect(row(b, reply)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(row(a, reply), `node A probe ${JSON.stringify(probeStatus)} heard: ${JSON.stringify(heard)}\n` + logs.filter((l) => l.includes("claims")).join("\n")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("an author can edit and then delete their own message, and others see both", async ({
    userAPage: a,
    userBPage: b,
  }) => {
    await openChat(a, memberIdeaId);
    await openChat(b, memberIdeaId);

    const original = `to be edited ${Date.now()}`;
    await send(a, original);
    await expect(row(b, original)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await (await actionButton(a, original, "Edit")).click();
    const edited = `${original} (now fixed)`;
    await a.getByLabel("Edit message").fill(edited);
    await a.getByRole("button", { name: "Save" }).click();
    await expect(row(a, edited)).toContainText("(edited)", { timeout: EXPECT_TIMEOUT });
    await expect(row(b, edited)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await (await actionButton(a, edited, "Delete")).click();
    // The confirm box must be visible and usable above the chat panel (it fills the screen on phones).
    const confirm = a.getByRole("alertdialog");
    await expect(confirm).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(confirm).toBeHidden({ timeout: EXPECT_TIMEOUT });
    await expect(panel(a).getByText("Message deleted").last()).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(panel(b).getByText(edited)).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
    await expect(panel(b).getByText("Message deleted").last()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("the owner can delete a collaborator's message, but a collaborator cannot delete the owner's", async ({
    userAPage: a,
    userBPage: b,
  }) => {
    await openChat(a, memberIdeaId);
    await openChat(b, memberIdeaId);

    const fromB = `B says something ${Date.now()}`;
    await send(b, fromB);
    await expect(row(a, fromB)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await (await actionButton(a, fromB, "Delete")).click();
    const confirm = a.getByRole("alertdialog");
    await expect(confirm).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(panel(b).getByText(fromB)).toHaveCount(0, { timeout: EXPECT_TIMEOUT });

    const fromA = `A says something ${Date.now()}`;
    await send(a, fromA);
    await expect(row(b, fromA)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // No Delete button on someone else's message...
    await row(b, fromA).hover();
    await expect(row(b, fromA).getByRole("button", { name: "Delete" })).toHaveCount(0);

    // ...and the database refuses it too, even if the button were forced.
    const { data: msg } = await supabaseAdmin
      .from("team_chat_messages")
      .select("id")
      .eq("idea_id", memberIdeaId)
      .eq("body", fromA)
      .single();
    const clientB = await signedInClient(userBEmail, userBPassword);
    const { error } = await clientB.rpc("delete_team_chat_message", { p_id: msg!.id });
    expect(error).not.toBeNull();
    const { data: still } = await supabaseAdmin
      .from("team_chat_messages")
      .select("deleted_at, body")
      .eq("id", msg!.id)
      .single();
    expect(still!.deleted_at).toBeNull();
    expect(still!.body).toBe(fromA);
    await clientB.auth.signOut();
  });

  test("deleted text no longer turns up in search", async ({ userAPage: a }) => {
    await openChat(a, memberIdeaId);
    const word = `zebrafruit${Date.now()}`;
    await send(a, `remember the ${word} idea`);
    await expect(row(a, word)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await a.getByRole("button", { name: "Search this chat" }).click();
    await a.getByRole("textbox", { name: "Search this chat" }).fill(word);
    await a.getByRole("button", { name: "Search", exact: true }).click();
    await expect(panel(a).getByText(word).first()).toBeVisible({ timeout: EXPECT_TIMEOUT });

    // Close search, delete the message, search again.
    await a.getByRole("button", { name: "Close", exact: true }).click();
    await (await actionButton(a, word, "Delete")).click();
    const confirm = a.getByRole("alertdialog");
    await expect(confirm).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(confirm).toBeHidden({ timeout: EXPECT_TIMEOUT });

    await a.getByRole("button", { name: "Search this chat" }).click();
    await a.getByRole("textbox", { name: "Search this chat" }).fill(word);
    await a.getByRole("button", { name: "Search", exact: true }).click();
    await expect(panel(a).getByText(/No messages match/)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("@mentioning user B puts it in their notification bell", async ({ userAPage: a, userBPage: b }) => {
    await openChat(a, memberIdeaId);
    const note = `please look ${Date.now()}`;
    const box = a.getByLabel("Message the team");
    await box.fill("@Test User B");
    // Pick the person from the @ list, then finish the sentence.
    await panel(a).getByRole("button", { name: /Test User B/ }).click({ timeout: EXPECT_TIMEOUT });
    await box.pressSequentially(note);
    await box.press("Enter");
    await expect(row(a, note)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await expect
      .poll(
        async () => {
          const { data } = await supabaseAdmin
            .from("notifications")
            .select("id")
            .eq("user_id", userBId)
            .eq("idea_id", memberIdeaId)
            .eq("type", "team_chat_mention");
          return data?.length ?? 0;
        },
        { timeout: EXPECT_TIMEOUT }
      )
      .toBeGreaterThan(0);

    await b.goto("/dashboard");
    await b.waitForLoadState("domcontentloaded");
    await b.locator('[data-testid="notification-bell"]').click({ timeout: EXPECT_TIMEOUT });
    await expect(b.getByText(/mentioned you in team chat on/).first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("a #number link opens that card, with the card window usable above the chat", async ({
    userAPage: a,
  }, testInfo) => {
    await openChat(a, memberIdeaId);
    await send(a, "have a look at #1 please");
    const link = panel(a).getByRole("link", { name: /^#1/ }).last();
    await expect(link).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await link.click();

    const dialog = a.getByRole("dialog").filter({ hasText: firstCardTitle });
    await expect(dialog).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // Not stuck behind the chat: the dialog's own controls take clicks.
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    const topmost = await a.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return !!el?.closest('[role="dialog"]');
      },
      { x: box!.x + box!.width - 20, y: box!.y + 40 }
    );
    expect(topmost).toBe(true);
    if (testInfo.project.name === "Mobile Chrome") {
      // On a phone the chat gets out of the way when a card link is tapped.
      await expect(panel(a)).toBeHidden();
    }
  });

  test("someone who is not on the team gets no chat, no messages and no live updates", async ({
    userBPage: b,
    anonPage: anon,
  }) => {
    // The board page shows them no chat button at all.
    await b.goto(`/ideas/${outsiderIdeaId}/board`);
    await b.waitForLoadState("domcontentloaded");
    await expect(b.getByRole("main").getByText("To Do").first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(b.getByRole("button", { name: /^Team chat/ })).toHaveCount(0);

    // Signed out: no chat either.
    await anon.goto(`/ideas/${outsiderIdeaId}/board`);
    await anon.waitForLoadState("domcontentloaded");
    await expect(anon.getByRole("button", { name: /^Team chat/ })).toHaveCount(0);

    // The database itself says no, even to someone who asks directly.
    const clientB = await signedInClient(userBEmail, userBPassword);
    const read = await clientB.from("team_chat_messages").select("id, body").eq("idea_id", outsiderIdeaId);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);

    const post = await clientB
      .from("team_chat_messages")
      .insert({ idea_id: outsiderIdeaId, author_id: userBId, body: "let me in", posted_via: "board" });
    expect(post.error).not.toBeNull();

    const search = await clientB.rpc("search_team_chat", { p_idea_id: outsiderIdeaId, p_query: "secret" });
    expect(search.data ?? []).toEqual([]);

    const anonClient = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    const anonRead = await anonClient.from("team_chat_messages").select("id").eq("idea_id", outsiderIdeaId);
    expect(anonRead.data ?? []).toEqual([]);

    // Live updates: a team member hears a new message; the outsider hears nothing.
    const clientA = await signedInClient(userAEmail, userAPassword);
    const heardBy: Record<string, number> = { a: 0, b: 0 };
    const listen = (name: "a" | "b", client: SupabaseClient) =>
      new Promise<ReturnType<SupabaseClient["channel"]>>((resolve, reject) => {
        const ch = client
          .channel(`e2e-chat-${name}-${Date.now()}`)
          .on(
            "postgres_changes",
            { event: "INSERT", schema: "public", table: "team_chat_messages", filter: `idea_id=eq.${outsiderIdeaId}` },
            () => {
              heardBy[name] += 1;
            }
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") resolve(ch);
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") reject(new Error(`${name}: ${status}`));
          });
      });
    const [chA, chB] = await Promise.all([listen("a", clientA), listen("b", clientB)]);
    const { error: liveError } = await supabaseAdmin.from("team_chat_messages").insert({
      idea_id: outsiderIdeaId,
      author_id: userAId,
      body: "live message for the team",
      posted_via: "board",
    });
    expect(liveError).toBeNull();
    await expect.poll(() => heardBy.a, { timeout: EXPECT_TIMEOUT }).toBe(1);
    await new Promise((r) => setTimeout(r, 2000));
    expect(heardBy.b).toBe(0);

    await clientA.removeChannel(chA);
    await clientB.removeChannel(chB);
    await clientA.auth.signOut();
    await clientB.auth.signOut();
  });
});
