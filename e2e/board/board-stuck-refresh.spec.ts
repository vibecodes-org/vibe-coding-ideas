import type { Page, Route } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Card 677c6ddf: while a page refresh waited for its answer, no card would open,
// close or go into edit mode until the page was reloaded.

// The app's service worker passes page requests on by itself, out of `page.route`'s reach.
test.use({ serviceWorkers: "block" });

let ideaId: string;
let taskIds: string[];

test.beforeEach(async () => {
  const [userA, userB] = await Promise.all([getTestUserId("userA"), getTestUserId("userB")]);
  const idea = await createTestIdea(userA, { title: scopedTitle("Stuck refresh") });
  ideaId = idea.id;
  const { tasks } = await createTestBoardWithTasks(ideaId, 2);
  taskIds = tasks.map((t) => t.id);
  const { error } = await supabaseAdmin
    .from("notifications")
    .insert({ user_id: userA, actor_id: userB, type: "comment_mention", idea_id: ideaId, task_id: taskIds[0] });
  if (error) throw new Error(`Failed to create notification: ${error.message}`);
});
test.afterEach(async () => {
  await cleanupIdeas([ideaId]);
});

/** Opens the board. Page requests are counted; once `hold()` is called they get no answer. */
async function openBoard(page: Page) {
  const held: Route[] = [];
  let holding = false;
  let seen = 0;
  await page.route("**/*", (route) => {
    const headers = route.request().headers();
    const isPageRequest =
      headers["rsc"] && !headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"] && !headers["next-action"];
    if (!isPageRequest) return route.fallback();
    seen += 1;
    if (!holding) return route.fallback();
    held.push(route);
  });
  await page.goto(`/ideas/${ideaId}/board`);
  await expect(page.locator("[data-testid^='column-']").first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  // The board is on screen before its buttons work: wait for its first sign of life.
  await page.waitForFunction(() => sessionStorage.getItem("vc-board-freeze-beat"), null, { timeout: EXPECT_TIMEOUT });
  await page.waitForTimeout(2_000);
  return {
    seen: () => seen,
    /** A refresh, as adding a label or finishing an import does it, that gets no answer. */
    refreshUnanswered: async () => {
      holding = true;
      await page.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
      await expect.poll(() => held.length, { timeout: EXPECT_TIMEOUT }).toBe(1);
    },
    answer: async () => {
      holding = false;
      await Promise.all(held.splice(0).map((route) => route.continue()));
    },
  };
}

const card = (page: Page, n: number) => page.getByRole("main").getByText(`[E2E] Task ${n}`, { exact: true }).first();
const openCard = (page: Page, n: number) => page.getByRole("dialog").getByText(`Task ${n} description`, { exact: true });
const asksFor = (id: string | null) => (url: URL) => url.searchParams.get("taskId") === id;

async function editAndClose(page: Page) {
  await page.getByRole("dialog").getByText(/^Task \d description$/).click();
  await expect(page.getByRole("dialog").getByPlaceholder(/^Add a description/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(async () => {
    if (await page.getByRole("dialog").count()) await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: EXPECT_TIMEOUT });
}

test("cards open, edit and close while a page refresh gets no answer", async ({ userAPage: page }) => {
  const board = await openBoard(page);
  await board.refreshUnanswered();

  await card(page, 1).click();
  await expect(openCard(page, 1)).toBeVisible();
  await expect(page).toHaveURL(asksFor(taskIds[0]));
  await editAndClose(page);
  await expect(page).toHaveURL(asksFor(null));

  await card(page, 2).click();
  await expect(openCard(page, 2)).toBeVisible();
  // The answer, when it comes, leaves the open card and its address alone.
  await board.answer();
  await page.waitForTimeout(2_000);
  await expect(openCard(page, 2)).toBeVisible();
  await expect(page).toHaveURL(asksFor(taskIds[1]));
  await page.reload();
  await expect(openCard(page, 2)).toBeVisible({ timeout: EXPECT_TIMEOUT });
});

test("a card closed while a refresh is waiting stays closed when the answer comes", async ({ userAPage: page }) => {
  const board = await openBoard(page);
  await card(page, 1).click();
  await expect(openCard(page, 1)).toBeVisible();
  await board.refreshUnanswered();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await board.answer();
  await page.waitForTimeout(2_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(asksFor(null));
});

test("a notification opens its card without reloading the page's data, and the board keeps working", async ({ userAPage: page }) => {
  const board = await openBoard(page);
  const before = board.seen();
  await page.locator('[data-testid="notification-bell"]:visible').click();
  await page.locator(`a[href*="${ideaId}"]`, { hasText: /mentioned you/i }).first().click();
  await expect(openCard(page, 1)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  // Marking it as read used to send a second page request about 0.6 s later.
  await page.waitForTimeout(3_000);
  expect(board.seen() - before).toBe(1);

  await board.refreshUnanswered();
  await editAndClose(page);
  await card(page, 2).click();
  await expect(openCard(page, 2)).toBeVisible();
});
