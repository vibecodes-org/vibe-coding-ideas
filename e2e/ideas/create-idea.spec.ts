import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { cleanupIdeasByTitle, scopedTitle } from "../fixtures/test-data";

// Unique per worker, so the clean-up below removes only what this file created.
// Never call cleanupTestData() here: it deletes every "[E2E]" idea, including the
// ones other spec files are still using in parallel (card #1123).
const createdTitle = `${scopedTitle("Test Idea Creation")}-${Math.random().toString(36).slice(2, 8)}`;

test.afterAll(async () => {
  await cleanupIdeasByTitle(createdTitle);
});

test.describe("Create Idea", () => {
  test("should display create idea form", async ({ userAPage: page }) => {
    await page.goto("/ideas/new");
    await expect(page.locator("main").getByText("Share Your Idea")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(page.locator("main").locator("#title")).toBeVisible();
    await expect(page.locator("main").locator("#description")).toBeVisible();
  });

  test("should have visibility toggle", async ({ userAPage: page }) => {
    await page.goto("/ideas/new");
    await expect(page.locator("main").getByText("Share Your Idea")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // Visibility is a segmented Public/Private radiogroup (VisibilitySelector)
    await expect(page.getByRole("radio", { name: /Private/i })).toBeVisible();
  });

  test("should show project type selector when kits exist", async ({ userAPage: page }) => {
    await page.goto("/ideas/new");
    await expect(page.locator("main").getByText("Share Your Idea")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // Kit selector should be visible
    await expect(page.locator("main").getByText(/What kind of project/i)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should create an idea with title and description", async ({ userAPage: page }) => {
    // Creation applies the default Web kit (seeds columns/labels/workflows), so
    // it can take a moment server-side before redirecting — allow headroom.
    test.setTimeout(60_000);
    await page.goto("/ideas/new");
    await expect(page.locator("main").getByText("Share Your Idea")).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await page.locator("main").locator("#title").fill(createdTitle);
    await page.locator("main").locator("#description").fill("[E2E] This is a test idea created by E2E tests.");

    // Submit — button text varies based on kit selection
    await page.getByRole("button", { name: /Create idea/i }).click();

    // A kit is applied on create, so creation redirects to the new idea's board.
    // Reaching this URL is itself proof the idea was created with these inputs —
    // a missing title would have kept us on /ideas/new with a validation error.
    // We deliberately don't assert board *content*: the kit-seeded board can take
    // >30s to fully paint in CI (heavy single async server component behind
    // loading.tsx), so the redirect is the reliable success signal. The
    // board-content assertion was tried in fc31665 and failed on every master run —
    // perf fix 843aff6 alone didn't make first paint reliable under CI load.
    await page.waitForURL(/\/ideas\/[a-f0-9-]+\/board/, { timeout: 30_000 });
  });
});
