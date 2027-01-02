import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Card 677c6ddf: a board that stops responding must leave exactly one report,
// even with every save stuck, and ordinary use must leave none.

const TITLE = "Freeze recorder private words";
let ideaId: string;

test.beforeAll(async () => {
  const userId = await getTestUserId("userA");
  const idea = await createTestIdea(userId, { title: scopedTitle(TITLE) });
  ideaId = idea.id;
  await createTestBoardWithTasks(ideaId, 2);
});
test.afterAll(async () => {
  await cleanupIdeas([ideaId]);
});

/** Opens the board and collects the reports it sends. */
async function openBoard(page: Page, { savesStuck = false } = {}) {
  const reports: { status: Promise<number | undefined>; body: Record<string, unknown> }[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/client-freeze")) {
      // The test can end before the answer comes; only some tests look at it.
      reports.push({ body: r.postDataJSON(), status: r.response().then((res) => res?.status(), () => undefined) });
    }
  });
  if (savesStuck) {
    await page.route("**/*", (route) => (route.request().headers()["next-action"] ? undefined : route.fallback()));
  }
  await page.goto(`/ideas/${ideaId}/board`);
  await expect(page.locator("[data-testid^='column-']").first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  // The board is on screen before its buttons work. Only once the recorder is running can it see a click.
  await page.waitForFunction(() => sessionStorage.getItem("vc-board-freeze-beat"), null, { timeout: EXPECT_TIMEOUT });
  await page.waitForTimeout(2_000);
  return reports;
}

const addTask = (page: Page) => page.getByRole("main").getByRole("button", { name: "Add task", exact: true }).first();

for (const savesStuck of [false, true]) {
  const when = savesStuck ? " with every save stuck" : "";

  test(`a dead click leaves one report${when}`, async ({ userAPage: page }) => {
    const reports = await openBoard(page, { savesStuck });
    await page.evaluate(() => document.addEventListener("click", (e) => e.stopPropagation(), true));
    await addTask(page).click();
    await expect.poll(() => reports.length, { timeout: EXPECT_TIMEOUT }).toBe(1);
    expect(reports[0].body).toMatchObject({ kind: "dead_click", clickedTag: "button", clickSwallowed: true });
    expect(await reports[0].status).toBe(200);
    expect(JSON.stringify(reports[0].body)).not.toContain("private words");
    await page.waitForTimeout(4_000);
    expect(reports).toHaveLength(1);
  });

  test(`a locked-up page leaves one report${when}`, async ({ userAPage: page }) => {
    const reports = await openBoard(page, { savesStuck });
    await page.evaluate(() => {
      setTimeout(() => {
        const start = performance.now();
        while (performance.now() - start < 7_000);
      }, 0);
    });
    await expect.poll(() => reports.length, { timeout: EXPECT_TIMEOUT + 7_000 }).toBe(1);
    expect(reports[0].body).toMatchObject({ kind: "locked_up", focusNow: expect.any(String) });
    expect(await reports[0].status).toBe(200);
  });
}

test("a hard refresh just after a dead click still leaves the report", async ({ userAPage: page }) => {
  const reports = await openBoard(page);
  await page.evaluate(() => document.addEventListener("click", (e) => e.stopPropagation(), true));
  await addTask(page).click();
  await page.waitForTimeout(1_500);
  await page.reload();
  await expect.poll(() => reports.length, { timeout: EXPECT_TIMEOUT }).toBe(1);
  expect(reports[0].body).toMatchObject({ kind: "dead_click", reloadedWhileWaiting: true });
});

test("ordinary use leaves no report", async ({ userAPage: page }) => {
  const reports = await openBoard(page);
  await addTask(page).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(3_500);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: /Workflows/ }).click();
  await page.waitForTimeout(3_500);
  await page.getByRole("tab", { name: /^Board/ }).click();
  await page.waitForTimeout(8_500);
  expect(reports).toHaveLength(0);
});
