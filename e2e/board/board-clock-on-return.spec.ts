import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Card 2c4d2a6a: the clock behind "working" and "stale" stops when you leave a board. On return
// the cards used its old time for up to a minute, so a card that had gone stale said "working".

const MINUTE = 60_000;
const AWAY = 30 * MINUTE;

let ideaId: string;

test.beforeEach(async () => {
  const userA = await getTestUserId("userA");
  const idea = await createTestIdea(userA, { title: scopedTitle("Clock on return") });
  ideaId = idea.id;
  const { tasks } = await createTestBoardWithTasks(ideaId, 1);
  const taskId = tasks[0].id;
  const { data: run, error: runError } = await supabaseAdmin
    .from("workflow_runs")
    .insert({ task_id: taskId, status: "running", started_by: userA })
    .select("id")
    .single();
  if (runError) throw new Error(`Failed to create run: ${runError.message}`);
  const { error: stepError } = await supabaseAdmin.from("task_workflow_steps").insert({
    task_id: taskId,
    idea_id: ideaId,
    run_id: run.id,
    title: "Build",
    status: "in_progress",
    position: 1000,
    step_order: 1,
    started_at: new Date(Date.now() - 21.5 * 60 * MINUTE).toISOString(),
  });
  if (stepError) throw new Error(`Failed to create step: ${stepError.message}`);
  // 100 quiet minutes so far: working now, stale once the browser's clock is moved on 30.
  const { error: taskError } = await supabaseAdmin
    .from("board_tasks")
    .update({ last_activity_at: new Date(Date.now() - 100 * MINUTE).toISOString() })
    .eq("id", taskId);
  if (taskError) throw new Error(`Failed to date the card: ${taskError.message}`);
});
test.afterEach(async () => {
  await cleanupIdeas([ideaId]);
});

const working = (page: Page) => page.getByRole("main").getByText("Build · working 21h").first();
const stale = (page: Page) => page.getByRole("main").getByText("Build stale · 2h").first();

async function openBoard(page: Page) {
  await page.clock.install();
  await page.goto(`/ideas/${ideaId}/board`);
  await expect(working(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  // A link clicked in the board's first moments can be ignored, a separate fault that was there
  // before this card: wait as board-stuck-refresh.spec.ts does.
  await page.waitForFunction(() => sessionStorage.getItem("vc-board-freeze-beat"), null, { timeout: EXPECT_TIMEOUT });
  await page.waitForTimeout(2_000);
}

/** Notes every "working" label put on the page from now on, however briefly. */
async function watchForWorking(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seenWorking: string[] }).seenWorking = seen;
    new MutationObserver(() => {
      const found = document.querySelector("main")?.textContent?.match(/Build · working( \w+)?/);
      if (found) seen.push(found[0]);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}
const seenWorking = (page: Page) => page.evaluate(() => (window as unknown as { seenWorking: string[] }).seenWorking);

async function leaveFor30Minutes(page: Page) {
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: /Clock on return/ }).click();
  await expect(page).toHaveURL(new RegExp(`/ideas/${ideaId}$`), { timeout: EXPECT_TIMEOUT });
  await expect(working(page)).toHaveCount(0);
  await page.clock.fastForward(AWAY);
  await watchForWorking(page);
}

test("a card that went stale while you were away says so at once: through a link", async ({ userAPage: page }) => {
  await openBoard(page);
  await leaveFor30Minutes(page);
  await page.getByRole("main").locator(`a[href="/ideas/${ideaId}/board"]`).first().click();
  await expect(stale(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  expect(await seenWorking(page)).toEqual([]);
});

test("a card that went stale while you were away says so at once: through Back", async ({ userAPage: page }) => {
  await openBoard(page);
  await leaveFor30Minutes(page);
  await page.goBack();
  await expect(stale(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  expect(await seenWorking(page)).toEqual([]);
});

test("a board left open in a paused tab is right as soon as the tab is shown", async ({ userAPage: page }) => {
  await openBoard(page);
  // The time moves on without any timer running, as in a tab the browser has frozen.
  await page.clock.setSystemTime(Date.now() + AWAY);
  await expect(working(page)).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(stale(page)).toBeVisible({ timeout: 5_000 });
});
