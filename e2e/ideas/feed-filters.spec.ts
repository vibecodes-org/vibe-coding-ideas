import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { Page } from "@playwright/test";
import { test as base, expect } from "../fixtures/auth";
import { buildAuthCookies } from "../fixtures/auth-cookies";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { cleanupIdeas, createTestIdea, getTestUserId } from "../fixtures/test-data";

/**
 * The Ideas page remembers tab, status and sort on the account, so each test gets
 * an account of its own. A shared one would be changed by the tests beside it.
 */
const test = base.extend<{ account: { id: string; page: Page } }>({
  account: async ({ browser }, use) => {
    const email = `test-feed-${randomUUID()}@vibecodes-test.local`;
    const password = "TestPassword123!";
    const { data, error } = await supabaseAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw new Error(`Failed to create the account: ${error.message}`);
    const id = data.user.id;
    await supabaseAdmin
      .from("users")
      .update({ full_name: "Feed Tester", onboarding_completed_at: new Date().toISOString() })
      .eq("id", id);

    const { data: signedIn } = await createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    ).auth.signInWithPassword({ email, password });
    // Service workers are off so page.route sees the requests.
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.addCookies(buildAuthCookies(signedIn.session));
    await use({ id, page: await context.newPage() });
    await context.close();
    await supabaseAdmin.auth.admin.deleteUser(id);
  },
});

/** Waits a second before letting the Ideas page save a choice, so the page is always asked for first. */
const holdSaves = (page: Page) =>
  page.route(
    (url) => url.pathname === "/ideas",
    async (route) => {
      if (route.request().headers()["next-action"]) await new Promise((r) => setTimeout(r, 1000));
      await route.continue();
    }
  );

const main = (page: Page) => page.getByRole("main");
const statusPicker = (page: Page) => main(page).getByRole("combobox").first();
const row = (page: Page) => main(page).getByText("Showing results for:").locator("..");
const badge = (page: Page, text: string) => row(page).locator("[data-slot=badge]").filter({ hasText: text });

test.describe("choosing all, with something else remembered", () => {
  // The Ideas page leaves out titles starting [E2E], so these go without it.
  const word = `feedfilters${randomUUID().slice(0, 8)}`;
  const listed = (page: Page) => page.getByTestId(/^idea-card-/).filter({ hasText: word });
  let made: string[] = [];

  test.beforeEach(async ({ account }) => {
    const other = await getTestUserId("userB");
    const idea = async (author: string, name: string, status: string) =>
      (await createTestIdea(author, { title: `${word} ${name}`, status })).id;
    made = await Promise.all([
      idea(account.id, "mine open", "open"),
      idea(account.id, "mine completed", "completed"),
      idea(other, "theirs open", "open"),
    ]);
  });
  test.afterEach(async () => {
    await cleanupIdeas(made);
  });

  async function open(account: { id: string; page: Page }, saved: object, address: string) {
    await supabaseAdmin.from("users").update({ feed_preferences: saved }).eq("id", account.id);
    await account.page.goto(address);
    await account.page.waitForLoadState("networkidle");
    await holdSaves(account.page);
  }

  /** Makes the choice, then lets it be saved. */
  async function choose(page: Page, press: () => Promise<void>) {
    const saved = page.waitForResponse((r) => Boolean(r.request().headers()["next-action"]));
    await press();
    await saved;
  }

  test("All Ideas lists everyone's ideas", async ({ account }) => {
    const { page } = account;
    await open(account, { view: "mine" }, `/ideas?q=${word}`);
    await expect(listed(page)).toHaveCount(2);
    await choose(page, () => main(page).getByRole("button", { name: "All Ideas" }).click());
    await expect(listed(page)).toHaveCount(3);
    await page.reload();
    await expect(listed(page)).toHaveCount(3, { timeout: EXPECT_TIMEOUT });
  });

  test("All statuses lists every status", async ({ account }) => {
    const { page } = account;
    await open(account, { view: "mine", status: "completed" }, `/ideas?q=${word}`);
    await expect(listed(page)).toHaveCount(1);
    await choose(page, async () => {
      await statusPicker(page).click();
      await page.getByRole("option", { name: "All statuses" }).click();
    });
    await expect(listed(page)).toHaveCount(2);
    await expect(statusPicker(page)).toHaveText("All statuses");
    await expect(badge(page, "Completed")).toHaveCount(0);
  });

  test("the cross on a status lists every status", async ({ account }) => {
    const { page } = account;
    await open(account, { status: "completed" }, `/ideas?q=${word}`);
    await expect(listed(page)).toHaveCount(1);
    await choose(page, () => badge(page, "Completed").getByRole("button").click());
    await expect(listed(page)).toHaveCount(3);
    await expect(statusPicker(page)).toHaveText("All statuses");
  });

  test("Clear filters leaves none on", async ({ account }) => {
    const { page } = account;
    await open(account, { status: "completed" }, `/ideas?view=all&visibility=public&tag=web&q=${word}none`);
    await expect(row(page).locator("[data-slot=badge]")).toHaveCount(4);
    await choose(page, () => main(page).getByRole("button", { name: "Clear filters" }).click());
    await expect(main(page).getByText("Showing results for:")).toHaveCount(0);
    await expect(statusPicker(page)).toHaveText("All statuses");
  });
});

test.describe("the row of filters", () => {
  for (const width of [375, 768, 1280]) {
    for (const [what, q, tag] of [
      ["an 80-letter search", "a".repeat(80), "web"],
      ["a 150-letter search", "b".repeat(150), "web"],
      ["an 80-letter tag", "bill", "c".repeat(80)],
    ]) {
      test(`every cross is in reach at ${width}px with ${what}`, async ({ account: { page } }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/ideas?view=all&status=open&visibility=public&tag=${tag}&q=${q}`);
        const crosses = row(page).getByRole("button");
        await expect(crosses).toHaveCount(4, { timeout: EXPECT_TIMEOUT });

        const edge = await row(page).evaluate((el) => el.getBoundingClientRect().right);
        for (const cross of await crosses.all()) {
          const box = (await cross.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(edge);
        }
        // Nothing hangs off the side of the page.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

        await page.waitForLoadState("networkidle");
        await crosses.last().click();
        await expect(crosses).toHaveCount(3, { timeout: EXPECT_TIMEOUT });
        await expect(badge(page, "Public only")).toHaveCount(0);
      });
    }
  }
});
