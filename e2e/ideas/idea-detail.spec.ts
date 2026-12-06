import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { getTestUserId, createTestIdea, cleanupIdeas, scopedTitle } from "../fixtures/test-data";

let ideaId: string;
let ideaUrl: string;

test.beforeAll(async () => {
  const userId = await getTestUserId("userA");
  const idea = await createTestIdea(userId, {
    title: scopedTitle("Detail Test"),
    description: "[E2E] A detailed description for testing the idea detail page.",
  });
  ideaId = idea.id;
  ideaUrl = `/ideas/${ideaId}`;
});

test.afterAll(async () => {
  await cleanupIdeas([ideaId]);
});

test.describe("Idea Detail", () => {
  test("should display idea description", async ({ userAPage: page }) => {
    await page.goto(ideaUrl);
    await expect(page.locator("main").getByText("A detailed description for testing")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should display vote button", async ({ userAPage: page }) => {
    await page.goto(ideaUrl);
    await expect(page.locator("main").getByTestId("vote-button")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should be able to click vote button", async ({ userAPage: page }) => {
    await page.goto(ideaUrl);
    const voteButton = page.locator("main").getByTestId("vote-button");
    await expect(voteButton).toBeVisible({ timeout: EXPECT_TIMEOUT });

    // Click vote — should not error
    await voteButton.click();
    await page.waitForTimeout(500);

    // Button should still be visible after clicking
    await expect(voteButton).toBeVisible();
  });

  test("should display comment form", async ({ userAPage: page }) => {
    await page.goto(ideaUrl);
    await expect(page.locator("main").getByPlaceholder(/Add a comment/i)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should post a comment", async ({ userAPage: page }) => {
    await page.goto(ideaUrl);
    await expect(page.locator("main").getByPlaceholder(/Add a comment/i)).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await page.locator("main").getByPlaceholder(/Add a comment/i).fill("[E2E] Test comment from E2E tests");
    await page.locator("main").getByRole("button", { name: /Post/i }).click();

    await expect(page.locator("main").getByText("[E2E] Test comment from E2E tests")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });
});
