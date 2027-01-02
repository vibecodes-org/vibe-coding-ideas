import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Card 677c6ddf: marking a notification as read stopped reloading the page's data, and
// the Dashboard's Recent Activity kept its unread dots: after "Mark all read", and
// after opening one from the bell and pressing Back.

let ideaId = "";
test.afterEach(async () => {
  if (ideaId) await cleanupIdeas([ideaId]);
});

test("Recent Activity loses its unread dots when the bell marks them read", async ({ userBPage, adminPage }, testInfo) => {
  // "Mark all read" covers the whole account, and the two screen sizes run side by side.
  const onPhone = testInfo.project.name === "Mobile Chrome";
  const page = onPhone ? adminPage : userBPage;
  const [me, other] = await Promise.all([getTestUserId(onPhone ? "admin" : "userB"), getTestUserId("userA")]);
  ideaId = (await createTestIdea(me, { title: scopedTitle("Recent activity") })).id;
  const { tasks } = await createTestBoardWithTasks(ideaId, 3);
  const { error } = await supabaseAdmin.from("notifications").insert(
    tasks.map((task) => ({ user_id: me, actor_id: other, type: "comment_mention" as const, idea_id: ideaId, task_id: task.id }))
  );
  if (error) throw new Error(`Failed to create notifications: ${error.message}`);

  // Not getByRole: an open menu hides the page behind it from roles, and this would count 0.
  const dots = page.locator(`main a[href*="${ideaId}"] span.rounded-full.bg-primary`);
  const bell = page.locator('[data-testid="notification-bell"]:visible');
  await page.goto("/dashboard");
  await expect(dots).toHaveCount(3, { timeout: EXPECT_TIMEOUT });

  await bell.click({ timeout: EXPECT_TIMEOUT });
  await page.getByRole("menu").locator(`a[href*="${tasks[0].id}"]`).click({ timeout: EXPECT_TIMEOUT });
  await expect(page.getByRole("dialog").getByText("Task 1 description", { exact: true })).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(dots).toHaveCount(2, { timeout: EXPECT_TIMEOUT });

  await bell.click();
  await page.getByRole("button", { name: "Mark all read" }).click({ timeout: EXPECT_TIMEOUT });
  await expect(dots).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
  // And it was saved, not only hidden.
  await page.reload();
  await expect(page.getByRole("main").locator(`a[href*="${ideaId}"]`).first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await expect(dots).toHaveCount(0);
});
