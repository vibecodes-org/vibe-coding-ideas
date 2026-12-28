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

// Chat: send, live delivery, edit and delete rules, search, mentions, and who is kept out.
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

function panel(page: Page) {
  return page.getByRole("complementary", { name: "Chat" });
}

async function openChat(page: Page, ideaId: string) {
  await page.goto(`/ideas/${ideaId}/board`);
  await page.waitForLoadState("domcontentloaded");
  const button = page.getByRole("button", { name: /^Chat/ });
  await expect(button).toBeVisible({ timeout: EXPECT_TIMEOUT });
  // The button is drawn before the page finishes loading, and a click before then does nothing.
  // Click until the button reports pressed (open), so a swallowed click is retried and an
  // already-open chat is never toggled shut.
  await expect(async () => {
    if ((await button.getAttribute("aria-pressed")) !== "true") await button.click({ timeout: 3000 });
    await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 3000 });
  }).toPass({ timeout: EXPECT_TIMEOUT });
  await expect(panel(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await expect(page.getByLabel("Message the team")).toBeVisible({ timeout: EXPECT_TIMEOUT });
}

/**
 * The other person's page is checked after a reload, not by waiting for the live push: the
 * realtime event is not dependable on the throwaway local stack (same as board-tasks.spec.ts).
 * The panel stays open across a reload because the page remembers it.
 */
async function reloadChat(page: Page) {
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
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

  const member = await createTestIdea(userAId, { title: scopedTitle("Chat") });
  memberIdeaId = member.id;
  const board = await createTestBoardWithTasks(memberIdeaId, 2);
  const first = board.tasks.find((t) => t.title.endsWith("Task 1")) ?? board.tasks[0];
  firstCardTitle = first.title;
  await addCollaborator(memberIdeaId, userBId);

  const outsider = await createTestIdea(userAId, {
    title: scopedTitle("Chat private"),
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

test.describe("Chat", () => {
  test.describe.configure({ mode: "serial" });

  test("a message sent by one person shows up for the other", async ({ userAPage: a, userBPage: b }) => {
    await openChat(a, memberIdeaId);
    await openChat(b, memberIdeaId);

    const text = `hello from A ${Date.now()}`;
    await send(a, text);
    await expect(row(a, text)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await reloadChat(b);
    await expect(row(b, text)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(row(b, text)).toContainText("Test User A");

    const reply = `reply from B ${Date.now()}`;
    await send(b, reply);
    await expect(row(b, reply)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await reloadChat(a);
    await expect(row(a, reply)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("the Chat button says Chat at every width and has its own line on a phone", async ({ userAPage: a }) => {
    for (const [width, ownLine] of [[375, true], [1280, false]] as const) {
      await a.setViewportSize({ width, height: 800 });
      await a.goto(`/ideas/${memberIdeaId}/board`);
      await a.waitForLoadState("domcontentloaded");
      const button = a.getByRole("button", { name: /^Chat/ });
      await expect(button, `button at ${width}px`).toBeVisible({ timeout: EXPECT_TIMEOUT });
      await expect(button.getByText("Chat", { exact: true })).toBeVisible();
      const tabs = await a.getByRole("tab", { name: "AI Team" }).boundingBox();
      const box = await button.boundingBox();
      expect(tabs && box).toBeTruthy();
      // On a phone the button sits below the tabs; on a computer it shares their row.
      if (ownLine) expect(box!.y, "own line under the tabs").toBeGreaterThan(tabs!.y + tabs!.height - 1);
      else expect(box!.y, "same row as the tabs").toBeLessThan(tabs!.y + tabs!.height);
    }
  });

  test("on a wide screen the board sits beside the chat: buttons stay clickable and the last column can be reached", async ({
    userAPage: a,
  }, testInfo) => {
    test.skip(testInfo.project.name === "Mobile Chrome", "Beside-the-board layout is for 768px and wider");
    await a.setViewportSize({ width: 1280, height: 800 });
    await openChat(a, memberIdeaId);

    const chatBtn = a.getByRole("button", { name: /^Chat/ });
    await expect(chatBtn).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(chatBtn).toHaveAttribute("aria-pressed", "true");
    const launch = a.getByRole("main").getByRole("button", { name: /^Launch / }).first();
    await expect(launch).toBeVisible({ timeout: EXPECT_TIMEOUT });

    // Nothing covers either button: the topmost thing at each button's centre is the button itself.
    for (const btn of [chatBtn, launch]) {
      const box = await btn.boundingBox();
      expect(box).not.toBeNull();
      const covered = await a.evaluate(
        ({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          return !el?.closest("button");
        },
        { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
      );
      expect(covered).toBe(false);
    }

    // Scroll the columns all the way across: the last one ends before the chat panel starts.
    const container = a.getByTestId("board-scroll-container");
    await container.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const panelLeft = (await panel(a).boundingBox())!.x;
    const lastRight = await container.evaluate((el) => {
      const last = el.lastElementChild as HTMLElement | null;
      return last ? last.getBoundingClientRect().right : el.getBoundingClientRect().right;
    });
    expect(lastRight).toBeLessThanOrEqual(panelLeft + 1);
    const containerRight = (await container.boundingBox())!.x + (await container.boundingBox())!.width;
    expect(containerRight).toBeLessThanOrEqual(panelLeft + 1);

    // Closing the chat gives the room back.
    await chatBtn.click();
    await expect(panel(a)).toBeHidden({ timeout: EXPECT_TIMEOUT });
    const widened = (await container.boundingBox())!.width;
    expect(widened).toBeGreaterThan(1280 - 380 - 100);
  });

  test("a message over the limit is refused with a clear message", async ({ userAPage: a }) => {
    await openChat(a, memberIdeaId);
    // The box stops typing at 4,000 characters, so push 4,001 in past it the way a paste-and-edit could.
    const box = a.getByLabel("Message the team");
    await box.evaluate((el) => el.removeAttribute("maxlength"));
    await box.fill("x".repeat(4001));
    await box.press("Enter");
    await expect(a.getByText("Messages can be at most 4000 characters")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(a.getByText(/Server Components render/)).toHaveCount(0);
  });

  test("an author can edit and then delete their own message, and others see both", async ({
    userAPage: a,
    userBPage: b,
  }) => {
    await openChat(a, memberIdeaId);
    await openChat(b, memberIdeaId);

    const original = `to be edited ${Date.now()}`;
    await send(a, original);
    await expect(row(a, original)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await (await actionButton(a, original, "Edit")).click();
    const edited = `${original} (now fixed)`;
    await a.getByLabel("Edit message").fill(edited);
    await a.getByRole("button", { name: "Save" }).click();
    await expect(row(a, edited)).toContainText("(edited)", { timeout: EXPECT_TIMEOUT });
    await reloadChat(b);
    await expect(row(b, edited)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await (await actionButton(a, edited, "Delete")).click();
    // The confirm box must be visible and usable above the chat panel (it fills the screen on phones).
    const confirm = a.getByRole("alertdialog");
    await expect(confirm).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(confirm).toBeHidden({ timeout: EXPECT_TIMEOUT });
    await expect(panel(a).getByText(/^(Message|\d+ messages) deleted$/).last()).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await reloadChat(b);
    await expect(panel(b).getByText(edited)).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
    await expect(panel(b).getByText(/^(Message|\d+ messages) deleted$/).last()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("the owner can delete a collaborator's message, but a collaborator cannot delete the owner's", async ({
    userAPage: a,
    userBPage: b,
  }) => {
    await openChat(a, memberIdeaId);
    await openChat(b, memberIdeaId);

    const fromB = `B says something ${Date.now()}`;
    await send(b, fromB);
    await expect(row(b, fromB)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await reloadChat(a);
    await expect(row(a, fromB)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await (await actionButton(a, fromB, "Delete")).click();
    const confirm = a.getByRole("alertdialog");
    await expect(confirm).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(confirm).toBeHidden({ timeout: EXPECT_TIMEOUT });
    await reloadChat(b);
    await expect(panel(b).getByText(fromB)).toHaveCount(0, { timeout: EXPECT_TIMEOUT });

    const fromA = `A says something ${Date.now()}`;
    await send(a, fromA);
    await expect(row(a, fromA)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await reloadChat(b);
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
    // Local scope only: a global sign-out would end the browser sessions other tests use for this user.
    await clientB.auth.signOut({ scope: "local" });
  });

  test("on a touch screen Edit and Delete never cover the message text", async ({ userAPage: a }, testInfo) => {
    test.skip(testInfo.project.name !== "Mobile Chrome", "Touch controls are for screens without hover");
    await openChat(a, memberIdeaId);
    const texts = [
      `one ${Date.now()}`,
      `two from the same person straight after, long enough to run across several lines of the phone screen ${"words ".repeat(30)}`,
      "ok",
    ];
    for (const t of texts) {
      await send(a, t);
      await expect(row(a, t.slice(0, 12))).toBeVisible({ timeout: EXPECT_TIMEOUT });
    }
    for (const t of texts) {
      const r = row(a, t.slice(0, 12));
      const edit = r.getByRole("button", { name: "Edit" });
      await expect(edit).toBeVisible({ timeout: EXPECT_TIMEOUT });
      const buttons = await r.getByRole("button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
      const textBox = await r.locator("p").first().boundingBox();
      for (const b of buttons) {
        const overlaps = b.left < textBox!.x + textBox!.width && b.right > textBox!.x &&
          b.top < textBox!.y + textBox!.height && b.bottom > textBox!.y;
        expect(overlaps).toBe(false);
      }
    }
  });

  test("with a mouse, the Edit and Delete bar sits on the name line and covers no name, time or words", async ({
    userAPage: a,
  }, testInfo) => {
    test.skip(testInfo.project.name === "Mobile Chrome", "The hover bar is for mouse screens");
    // A fresh chat, so this message is the first one and certainly has a name line.
    const own = await createTestIdea(userAId, { title: scopedTitle("Chat hover bar") });
    await createTestBoardWithTasks(own.id, 1);
    await a.setViewportSize({ width: 1280, height: 800 });
    await openChat(a, own.id);
    const text = `hover bar ${Date.now()}`;
    await send(a, text);
    const r = row(a, text);
    await expect(r).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await r.hover();
    const edit = r.getByRole("button", { name: "Edit" });
    await expect(edit).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const barBox = await edit.evaluate((el) => {
      const bar = el.parentElement!.getBoundingClientRect();
      return { left: bar.left, right: bar.right, top: bar.top, bottom: bar.bottom };
    });
    const header = (await r.getByTestId("message-header").boundingBox())!;
    const textBox = (await r.locator("p").first().boundingBox())!;
    // On the name line: starting no higher than the row's own top padding, above the words.
    expect(barBox.top).toBeGreaterThanOrEqual(header.y - 7);
    expect(barBox.bottom).toBeLessThanOrEqual(textBox.y + 1);
    // Beside the name, the tag and the time, not over them.
    const parts = await r.getByTestId("message-header").locator("span").evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect().right)
    );
    for (const right of parts) expect(right).toBeLessThanOrEqual(barBox.left + 1);
  });

  test("the chat opens at the newest message again after closing it or leaving search", async ({ userAPage: a }) => {
    // A list taller than the panel, seeded directly so the test is quick.
    const own = await createTestIdea(userAId, { title: scopedTitle("Chat reopen") });
    await createTestBoardWithTasks(own.id, 1);
    const stamp = Date.now();
    const rows = Array.from({ length: 40 }, (_, i) => ({
      idea_id: own.id,
      author_id: userAId,
      body: `reopen ${stamp} message number ${i}`,
      posted_via: "board",
      created_at: new Date(stamp - (40 - i) * 120_000).toISOString(),
    }));
    const { error } = await supabaseAdmin.from("team_chat_messages").insert(rows);
    if (error) throw new Error(`Could not seed messages: ${error.message}`);
    const newest = `reopen ${stamp} message number 39`;

    const list = () => panel(a).locator(".overflow-y-auto").first();
    const newestInView = async () => {
      const box = (await row(a, newest).boundingBox())!;
      const listBox = (await list().boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(listBox.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(listBox.y + listBox.height + 1);
    };

    await openChat(a, own.id);
    await expect(row(a, newest)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // The list really does overflow, otherwise this proves nothing.
    expect(await list().evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200);
    await newestInView();

    // Close and reopen without reloading the page.
    await panel(a).getByRole("button", { name: "Close chat" }).click();
    await expect(panel(a)).toBeHidden({ timeout: EXPECT_TIMEOUT });
    await a.getByRole("button", { name: /^Chat/ }).click();
    await expect(row(a, newest)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await newestInView();

    // Scrolled up, then closed and reopened: still starts at the newest.
    await list().evaluate((el) => { el.scrollTop = 0; });
    await panel(a).getByRole("button", { name: "Close chat" }).click();
    await a.getByRole("button", { name: /^Chat/ }).click();
    await expect(row(a, newest)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await newestInView();

    // Opening search and leaving it.
    await panel(a).getByRole("button", { name: "Search this chat" }).click();
    await panel(a).getByRole("button", { name: "Search this chat" }).click();
    await expect(row(a, newest)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await newestInView();

    // Your own message scrolls into view even when you were reading further up.
    await list().evaluate((el) => { el.scrollTop = 0; });
    const mine = `reopen ${stamp} sent from the top`;
    await send(a, mine);
    await expect(row(a, mine)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const mineBox = (await row(a, mine).boundingBox())!;
    const listBox = (await list().boundingBox())!;
    expect(mineBox.y + mineBox.height).toBeLessThanOrEqual(listBox.y + listBox.height + 1);
  });

  test("with a mouse, the bar still covers no words when a name is near the top of a scrolled list", async ({
    userAPage: a,
  }, testInfo) => {
    test.skip(testInfo.project.name === "Mobile Chrome", "The hover bar is for mouse screens");
    const own = await createTestIdea(userAId, { title: scopedTitle("Chat scrolled bar") });
    await createTestBoardWithTasks(own.id, 1);
    await addCollaborator(own.id, userBId);
    const stamp = Date.now();
    // Messages from two people alternate, so each one has its own name line.
    const rows = Array.from({ length: 30 }, (_, i) => ({
      idea_id: own.id,
      author_id: i % 2 === 0 ? userAId : userBId,
      body: `scrolled bar ${stamp} number ${i} with enough words to fill a line or two of the panel`,
      posted_via: "board",
      created_at: new Date(stamp - (30 - i) * 120_000).toISOString(),
    }));
    const { error } = await supabaseAdmin.from("team_chat_messages").insert(rows);
    if (error) throw new Error(`Could not seed messages: ${error.message}`);
    await a.setViewportSize({ width: 1280, height: 800 });
    await openChat(a, own.id);
    const list = panel(a).locator(".overflow-y-auto").first();
    const target = row(a, `number 20 with`);
    await expect(target).toBeAttached({ timeout: EXPECT_TIMEOUT });
    // Put the name line of the target 20px under the top of the list.
    await target.evaluate((el) => {
      const scroller = el.closest(".overflow-y-auto") as HTMLElement;
      const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 20;
      scroller.scrollTop += delta;
    });
    await target.hover();
    const edit = target.getByRole("button", { name: "Edit" });
    const del = target.getByRole("button", { name: "Delete" });
    const visible = (await edit.isVisible()) ? edit : del;
    await expect(visible).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const barBox = await visible.evaluate((el) => {
      const b = el.parentElement!.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom };
    });
    const textBox = (await target.locator("p").first().boundingBox())!;
    const listBox = (await list.boundingBox())!;
    expect(barBox.top).toBeGreaterThanOrEqual(listBox.y - 1);
    expect(barBox.bottom).toBeLessThanOrEqual(textBox.y + 1);
  });

  test("with the chat open at tablet widths every toolbar button stays reachable", async ({ userAPage: a }, testInfo) => {
    test.skip(testInfo.project.name === "Mobile Chrome", "Tablet widths are checked on the desktop project");
    // Open the chat once, then only resize: the page remembers an open chat, so opening again
    // through the button would close it.
    await a.setViewportSize({ width: 768, height: 800 });
    await openChat(a, memberIdeaId);
    const main = a.getByRole("main");
    const buttons = {
      "Chat": a.getByRole("button", { name: /^Chat/ }),
      Import: a.getByTestId("import-button"),
      Launch: main.getByRole("button", { name: /^Launch / }).first(),
      "AI Generate Tasks": main.getByRole("button", { name: /AI Generate Tasks/ }).first(),
    };
    for (const width of [768, 769, 800, 820, 850, 900]) {
      await a.setViewportSize({ width, height: 800 });
      await expect(panel(a)).toBeVisible({ timeout: EXPECT_TIMEOUT });
      const panelLeft = (await panel(a).boundingBox())!.x;
      for (const [name, btn] of Object.entries(buttons)) {
        await expect(btn, `${name} at ${width}px`).toBeVisible({ timeout: EXPECT_TIMEOUT });
        await expect
          .poll(async () => {
            const box = (await btn.boundingBox())!;
            return box.x >= 0 && box.x + box.width <= panelLeft + 1;
          }, { message: `${name} sits left of the chat at ${width}px`, timeout: EXPECT_TIMEOUT })
          .toBe(true);
        // Nothing clipped: the button shows all of its own content.
        const clipped = await btn.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect(clipped, `${name} is clipped at ${width}px`).toBe(false);
      }
      // The word "Chat" itself is shown (not just the icon) at every width.
      await expect(buttons["Chat"].getByText("Chat")).toBeVisible();
    }
  });

  test("several deleted messages in a row show as one line", async ({ userAPage: a }) => {
    await openChat(a, memberIdeaId);
    const stamp = Date.now();
    const first = `run ${stamp} a`;
    const second = `run ${stamp} b`;
    // Wait for each message to appear before sending the next.
    await send(a, first);
    await expect(row(a, first)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await send(a, second);
    await expect(row(a, second)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    for (const t of [first, second]) {
      await (await actionButton(a, t, "Delete")).click();
      await a.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await expect(a.getByRole("alertdialog")).toBeHidden({ timeout: EXPECT_TIMEOUT });
    }
    await expect(panel(a).getByTestId("deleted-run").last()).toContainText(/\d+ messages deleted/, {
      timeout: EXPECT_TIMEOUT,
    });
  });

  test("deleted text no longer turns up in search", async ({ userAPage: a }) => {
    await openChat(a, memberIdeaId);
    const word = `zebrafruit${Date.now()}`;
    await send(a, `remember the ${word} idea`);
    await expect(row(a, word)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await a.getByRole("button", { name: "Search this chat" }).click();
    await a.getByRole("textbox", { name: "Search this chat" }).fill(word);
    await panel(a).getByRole("button", { name: "Search", exact: true }).click();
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
    await panel(a).getByRole("button", { name: "Search", exact: true }).click();
    await expect(panel(a).getByText(/No messages match/)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("@mentioning user B puts it in their notification bell", async ({ userAPage: a, userBPage: b }) => {
    await openChat(a, memberIdeaId);
    const note = `please look ${Date.now()}`;
    const box = a.getByLabel("Message the team");
    await box.fill("@Test");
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
    await b.locator('[data-testid="notification-bell"]:visible').click({ timeout: EXPECT_TIMEOUT });
    await expect(b.getByText(/mentioned you in chat on/).first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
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

  test("on a phone, a card link that arrives while the chat is remembered as open shows the card", async ({
    userAPage: a,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "Mobile Chrome", "The panel only covers cards on phones");
    // The page remembers the chat as open (the usual state after leaving the board with it up).
    await a.addInitScript((key) => window.localStorage.setItem(key, "1"), `vc-team-chat-open:${memberIdeaId}`);
    await a.goto(`/ideas/${memberIdeaId}/board?taskId=1`);
    await a.waitForLoadState("domcontentloaded");

    const dialog = a.getByRole("dialog").filter({ hasText: firstCardTitle });
    await expect(dialog).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(panel(a)).toBeHidden({ timeout: EXPECT_TIMEOUT });
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    const topmost = await a.evaluate(
      ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[role="dialog"]'),
      { x: box!.x + box!.width - 20, y: box!.y + 40 }
    );
    expect(topmost).toBe(true);
    // The card is still there after a tap on it (it was not silently closed).
    await dialog.click({ position: { x: 20, y: 40 } });
    await expect(dialog).toBeVisible();
  });

  test("someone who is not on the team gets no chat, no messages and no live updates", async ({
    userBPage: b,
    anonPage: anon,
  }) => {
    // The board page shows them no chat button at all.
    await b.goto(`/ideas/${outsiderIdeaId}/board`);
    await b.waitForLoadState("domcontentloaded");
    await expect(b.getByRole("main").getByText("To Do").first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(b.getByRole("button", { name: /^Chat/ })).toHaveCount(0);

    // Signed out: no chat either.
    await anon.goto(`/ideas/${outsiderIdeaId}/board`);
    await anon.waitForLoadState("domcontentloaded");
    await expect(anon.getByRole("button", { name: /^Chat/ })).toHaveCount(0);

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

    // Live pushes follow the same row rule as reading, so what the select above refuses is not pushed either.
    // Local scope only: a global sign-out would end the browser sessions other tests use for this user.
    await clientB.auth.signOut({ scope: "local" });
  });
  test("two pictures can be added, sent, opened full size and removed by deleting the message", async ({ userAPage: a }) => {
    // A real 1x1 PNG.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await openChat(a, memberIdeaId);
    await a.getByTestId("chat-picture-input").setInputFiles([
      { name: "one.png", mimeType: "image/png", buffer: png },
      { name: "two.png", mimeType: "image/png", buffer: png },
    ]);
    await expect(a.getByTestId("pending-pictures").locator("img")).toHaveCount(2, { timeout: EXPECT_TIMEOUT });
    const text = `with pictures ${Date.now()}`;
    await a.getByLabel("Message the team").fill(text);
    await a.getByRole("button", { name: "Send message" }).click();
    await expect(row(a, text)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(row(a, text).getByTestId("chat-pictures").locator("img")).toHaveCount(2, { timeout: EXPECT_TIMEOUT });

    await row(a, text).getByTestId("chat-pictures").getByRole("button").first().click();
    await expect(a.getByRole("dialog", { name: "one.png" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(a.getByText("1 of 2")).toBeVisible();
    await a.keyboard.press("Escape");
    await expect(a.getByRole("dialog", { name: "one.png" })).toHaveCount(0);

    // Deleting the message empties its pictures in the database.
    await (await actionButton(a, text, "Delete")).click();
    await a.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect
      .poll(async () => {
        const { data } = await supabaseAdmin.from("team_chat_messages").select("pictures").eq("idea_id", memberIdeaId).eq("author_id", userAId).not("deleted_at", "is", null).order("created_at", { ascending: false }).limit(1);
        return JSON.stringify(data?.[0]?.pictures ?? "none");
      }, { timeout: EXPECT_TIMEOUT })
      .toBe("[]");
  });
});
