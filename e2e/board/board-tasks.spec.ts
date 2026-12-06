import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { getTestUserId, createTestIdea, createTestBoardWithTasks, cleanupIdeas, scopedTitle } from "../fixtures/test-data";

let ideaId: string;
let boardUrl: string;

test.beforeAll(async () => {
  const userId = await getTestUserId("userA");
  const idea = await createTestIdea(userId, { title: scopedTitle("Board Tasks") });
  ideaId = idea.id;
  boardUrl = `/ideas/${ideaId}/board`;
  await createTestBoardWithTasks(ideaId, 3);
});

test.afterAll(async () => {
  await cleanupIdeas([ideaId]);
});

test.describe("Board Tasks", () => {
  test("should display existing tasks on the board", async ({ userAPage: page }) => {
    await page.goto(boardUrl);
    await expect(page.locator("[data-testid^='task-card-']").first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(page.locator("main").getByText("[E2E] Task 1")).toBeVisible();
    await expect(page.locator("main").getByText("[E2E] Task 2")).toBeVisible();
  });

  test("should create a new task via Add task button", async ({ userAPage: page }) => {
    await page.goto(boardUrl);
    await expect(page.locator("[data-testid^='column-']").first()).toBeVisible({ timeout: EXPECT_TIMEOUT });

    // Exact match: PR #211 added a column-header quick-add-to-top icon button
    // whose aria-label ("Add task to top of <column>") substring-matches the
    // loose locator below, and sits earlier in the DOM — `.first()` picked it
    // instead of this bottom "Add task" button that opens the full dialog.
    await page.getByRole("button", { name: "Add task", exact: true }).first().click();
    const newTitle = scopedTitle("New Task");
    await page.getByPlaceholder("Task title").fill(newTitle);
    await page.getByRole("button", { name: "Create" }).click();

    await expect(page.locator("main").getByText(newTitle)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should open task detail dialog on click", async ({ userAPage: page }) => {
    await page.goto(boardUrl);
    await expect(page.locator("main").getByText("[E2E] Task 1")).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await page.locator("main").getByText("[E2E] Task 1").click();
    await expect(page.getByRole("tab", { name: "Details" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(page.getByRole("tab", { name: "Comments" })).toBeVisible();
  });

  test("should view task description in detail dialog", async ({ userAPage: page }) => {
    await page.goto(boardUrl);
    await expect(page.locator("main").getByText("[E2E] Task 1")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.locator("main").getByText("[E2E] Task 1").click();
    await expect(page.getByRole("tab", { name: "Details" })).toBeVisible({ timeout: EXPECT_TIMEOUT });

    // The task description should be visible inside the dialog
    const dialog = page.getByLabel("Task Details");
    await expect(dialog.getByText("Task 1 description")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should archive a task", async ({ userAPage: page }) => {
    await page.goto(boardUrl);
    await expect(page.locator("main").getByText("[E2E] Task 2")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.locator("main").getByText("[E2E] Task 2").click();

    // Wait for dialog to open, then archive
    await expect(page.getByRole("button", { name: "Archive" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.getByRole("button", { name: "Archive" }).click();

    // The dialog does not close by itself on archive: it flips to "Unarchive"
    // (optimistic), and the board drops the card only when the realtime event
    // arrives, which is not dependable on the throwaway local stack. So prove the
    // archive was saved in the database, then reload and check the board.
    await expect(page.getByRole("button", { name: "Unarchive" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect
      .poll(
        async () => {
          const { data } = await supabaseAdmin
            .from("board_tasks")
            .select("archived")
            .eq("idea_id", ideaId)
            .eq("title", "[E2E] Task 2")
            .maybeSingle();
          return data?.archived;
        },
        { timeout: EXPECT_TIMEOUT }
      )
      .toBe(true);

    await page.goto(boardUrl);
    await expect(page.locator("main").getByText("[E2E] Task 1")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(page.locator("main").getByText("[E2E] Task 2")).not.toBeVisible();
  });

  // TODO: delete task test needs investigation — the "Are you sure?" confirmation
  // button selector is unreliable in CI
});
