import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";

test.describe("Members", () => {
  test("should display Members page", async ({ userAPage: page }) => {
    await page.goto("/members");
    await expect(page.getByRole("heading", { name: "Members" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should have search input", async ({ userAPage: page }) => {
    await page.goto("/members");
    await expect(page.getByPlaceholder("Search members...")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should have sort dropdown", async ({ userAPage: page }) => {
    await page.goto("/members");
    await expect(page.getByLabel("Sort members")).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should display member cards", async ({ userAPage: page }) => {
    await page.goto("/members");
    await expect(page.getByRole("heading", { name: "Members" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // Should show at least the current user
    await expect(page.getByText(/ideas.*collabs|Joined/i).first()).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("should not show test users", async ({ userAPage: page }) => {
    await page.goto("/members");
    await expect(page.getByRole("heading", { name: "Members" })).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // Test users should be filtered out
    await expect(page.getByText("test-user-a@vibecodes-test.local")).not.toBeVisible();
    await expect(page.getByText("test-fresh@vibecodes-test.local")).not.toBeVisible();
  });

  test("finds a name with commas, brackets and symbols as typed", async ({ userAPage: page }) => {
    // Its own address, because the page leaves out @vibecodes-test.local.
    const word = `zq${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    const name = `${word}, (50% a_b) Tester`;
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: `${word}@members-test.example`,
      password: `${word}Pass123!`,
      email_confirm: true,
      user_metadata: { full_name: name },
    });
    if (error) throw new Error(`Failed to create member: ${error.message}`);
    try {
      const found = page.getByRole("main").getByText(name);
      for (const typed of [`${word}, (50`, "50% a_b)", word.toUpperCase(), `${word}@members`]) {
        await page.goto(`/members?q=${encodeURIComponent(typed)}`);
        await expect(found, typed).toBeVisible({ timeout: EXPECT_TIMEOUT });
      }
      // Symbols are only themselves, never "anything".
      for (const typed of [`${word}%Tester`, `${word}__(50`]) {
        await page.goto(`/members?q=${encodeURIComponent(typed)}`);
        await expect(page.getByText("No members found"), typed).toBeVisible({ timeout: EXPECT_TIMEOUT });
      }
    } finally {
      await supabaseAdmin.auth.admin.deleteUser(data.user.id);
    }
  });
});
