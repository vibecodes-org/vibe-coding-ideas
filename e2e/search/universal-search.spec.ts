import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import {
  getTestUserId,
  createTestIdea,
  createTestBoardColumns,
  addCollaborator,
  cleanupIdeas,
  scopedTitle,
} from "../fixtures/test-data";

// The search in the top bar (card search for boards, ideas and cards).

/** One word only these rows contain, different for each worker. */
const TOKEN = `zq${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
/** Text that could be read as part of a database filter. */
const LITERALS = ["100%", "a_b", "C:\\x", '"quoted"', "a, b", "(draft)", "user's"];

let mine: string;
let shared: string;
const ids: string[] = [];

interface Card {
  id: string;
  number: number;
  title: string;
}
let live: Card;
let archived: Card;
let sharedCard: Card;
let publicCard: Card;
let privateCard: Card;

async function board(owner: string, name: string, visibility: "public" | "private") {
  const idea = await createTestIdea(owner, {
    title: scopedTitle(`${TOKEN} ${name}`),
    description: `About ${name}`,
    visibility,
  });
  ids.push(idea.id);
  const columns = await createTestBoardColumns(idea.id);
  return { id: idea.id, columnId: columns.find((c) => c.title === "To Do")!.id };
}

async function card(
  target: { id: string; columnId: string },
  title: string,
  position: number,
  isArchived = false
): Promise<Card> {
  const { data, error } = await supabaseAdmin
    .from("board_tasks")
    .insert({ idea_id: target.id, column_id: target.columnId, title, position, archived: isArchived })
    .select("id, task_number")
    .single();
  if (error) throw new Error(`Failed to create card: ${error.message}`);
  return { id: data.id, number: data.task_number, title };
}

test.beforeAll(async () => {
  const [userA, userB] = await Promise.all([getTestUserId("userA"), getTestUserId("userB")]);
  const own = await board(userA, "Own", "private");
  const joined = await board(userB, "Joined", "private");
  await addCollaborator(joined.id, userA);
  const open = await board(userB, "Stranger public", "public");
  const closed = await board(userB, "Stranger private", "private");
  [mine, shared] = [own.id, joined.id];

  live = await card(own, `${TOKEN} live card`, 1000);
  archived = await card(own, `${TOKEN} old card`, 2000, true);
  for (const [i, literal] of LITERALS.entries()) await card(own, `${TOKEN} literal ${literal}`, 3000 + i);
  sharedCard = await card(joined, `${TOKEN} joined card`, 1000);
  publicCard = await card(open, `${TOKEN} stranger public card`, 1000);
  privateCard = await card(closed, `${TOKEN} stranger private card`, 1000);
});

test.afterAll(async () => {
  await cleanupIdeas(ids);
});

const searchDialog = (page: Page) => page.getByRole("dialog", { name: "Search" });
const cardWindow = (page: Page) => page.getByRole("dialog", { name: "Task Details" });
const searchControl = (page: Page) =>
  page.locator("nav").getByRole("button", { name: /^Search/ }).filter({ visible: true });
const results = (page: Page) => searchDialog(page).getByRole("option");
/** A result row by the text in it, leaving out the public-search link. */
const result = (page: Page, text: string) =>
  results(page).filter({ hasText: text }).filter({ hasNotText: "Search public ideas" });

async function openSearch(page: Page) {
  await searchControl(page).click();
  await expect(searchDialog(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
}

async function searchFor(page: Page, text: string) {
  await searchDialog(page).getByRole("combobox").fill(text);
}

async function openFromSearch(page: Page, target: Card) {
  await openSearch(page);
  await searchFor(page, target.title);
  await result(page, target.title).click();
  await expectCardOpen(page, target);
}

async function expectCardOpen(page: Page, target: Card) {
  await expect(cardWindow(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await expect(cardWindow(page).getByText(`#${target.number}`, { exact: true })).toBeVisible();
}

async function closeCard(page: Page) {
  await page.keyboard.press("Escape");
  await expect(cardWindow(page)).not.toBeVisible();
}

test.describe("Universal search", () => {
  test("finds own and shared work, never anyone else's", async ({ userAPage: page }) => {
    await page.goto("/dashboard");
    await openSearch(page);
    await searchFor(page, TOKEN);

    await expect(result(page, live.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(result(page, sharedCard.title)).toBeVisible();
    await expect(result(page, archived.title)).toContainText("Archived");
    await expect(searchDialog(page).getByText("Boards", { exact: true })).toBeVisible();
    await expect(searchDialog(page).getByText("Ideas", { exact: true })).toBeVisible();
    await expect(searchDialog(page).getByText("Cards", { exact: true })).toBeVisible();
    await expect(searchDialog(page).getByText("Stranger")).toHaveCount(0);

    // Not by card text either, nor by card number.
    for (const hidden of [publicCard, privateCard]) {
      await searchFor(page, hidden.title);
      await expect(searchDialog(page).getByText(/Nothing found/)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    }
    await searchFor(page, "#1");
    await expect(result(page, live.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(result(page, sharedCard.title)).toBeVisible();
    await expect(searchDialog(page).getByText("stranger")).toHaveCount(0);
  });

  test("an admin does not see other people's private work", async ({ adminPage: page }) => {
    await page.goto("/dashboard");
    await openSearch(page);
    await searchFor(page, TOKEN);
    await expect(searchDialog(page).getByText(/Nothing found/)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("punctuation is searched for as typed", async ({ userAPage: page }) => {
    await page.goto("/dashboard");
    await openSearch(page);
    for (const literal of LITERALS) {
      await searchFor(page, `${TOKEN} ${literal}`);
      await expect(result(page, `literal ${literal}`), literal).toBeVisible({ timeout: EXPECT_TIMEOUT });
      await expect(searchDialog(page).getByRole("alert")).toHaveCount(0);
    }
  });

  test("an archived card opens from search and by link, and is hidden again after", async ({
    userAPage: page,
  }) => {
    const main = page.getByRole("main");
    await page.goto("/dashboard");
    await openFromSearch(page, archived);
    await closeCard(page);
    await expect(main.getByText(archived.title)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Hide archived/ })).toHaveCount(0);

    // The same board, straight away, a second time.
    await openFromSearch(page, archived);
    await closeCard(page);

    for (const link of [archived.id, String(archived.number)]) {
      await page.goto(`/ideas/${mine}/board?taskId=${link}`);
      await expectCardOpen(page, archived);
      await closeCard(page);
      await expect(main.getByText(archived.title)).toHaveCount(0);
    }
  });

  test("an archived card restored from its window moves back into its column", async ({
    userAPage: page,
  }) => {
    // Its own card, on its own board, so other tests keep theirs.
    const target = await board(await getTestUserId("userA"), "Restore", "private");
    await card(target, `${TOKEN} stays put`, 1000);
    const restored = await card(target, `${TOKEN} brought back`, 2000, true);

    await page.goto(`/ideas/${target.id}/board?taskId=${restored.id}`);
    await expectCardOpen(page, restored);
    await cardWindow(page).getByRole("button", { name: "Unarchive" }).click();
    await expect(cardWindow(page).getByRole("button", { name: "Archive", exact: true })).toBeVisible();
    // The live push that moves the card is not dependable on the throwaway local stack (same
    // as board-tasks.spec.ts), so prove the save, then load the board without the link.
    await expect
      .poll(
        async () =>
          (await supabaseAdmin.from("board_tasks").select("archived").eq("id", restored.id).single()).data
            ?.archived,
        { timeout: EXPECT_TIMEOUT }
      )
      .toBe(false);
    await closeCard(page);

    await page.goto(`/ideas/${target.id}/board`);
    await expect(page.getByRole("main").getByText(restored.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("a card opens from another board and from its own", async ({ userAPage: page }) => {
    await page.goto(`/ideas/${shared}/board`);
    await openFromSearch(page, live);
    await expect(page).toHaveURL(new RegExp(`/ideas/${mine}/board`));
    await closeCard(page);

    await openFromSearch(page, live);
    await closeCard(page);
  });

  test("a card hidden by a filter can still be reached, archived or not", async ({ userAPage: page }) => {
    for (const target of [live, archived]) {
      await page.goto(`/ideas/${mine}/board`);
      await expect(page.getByRole("main").getByText(live.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
      await page.getByPlaceholder("Search tasks or #number...").filter({ visible: true }).fill("nothing matches this");
      await openSearch(page);
      await searchFor(page, target.title);
      await result(page, target.title).click();

      await expect(page.getByText("The linked task is hidden by current filters")).toBeVisible({
        timeout: EXPECT_TIMEOUT,
      });
      await page.getByRole("button", { name: "Clear filters" }).last().click();
      await expectCardOpen(page, target);
      await closeCard(page);
    }
  });

  test("a link to a card that is not there says so", async ({ userAPage: page }) => {
    await page.goto(`/ideas/${mine}/board?taskId=99999`);
    await expect(page.getByText("No card #99999 on this board")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.goto(`/ideas/${mine}/board?taskId=${privateCard.id}`);
    await expect(page.getByText("That card is no longer on this board")).toBeVisible({
      timeout: EXPECT_TIMEOUT,
    });
    await expect(cardWindow(page)).not.toBeVisible();
  });

  test("works from the keyboard", async ({ userAPage: page }) => {
    await page.goto(`/ideas/${mine}/board`);
    const boardSearch = page.getByPlaceholder("Search tasks or #number...").filter({ visible: true });
    await boardSearch.click();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(searchDialog(page)).not.toBeVisible();

    await boardSearch.blur();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(searchDialog(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.type(live.title);
    await expect(result(page, live.title)).toHaveAttribute("aria-selected", "true", {
      timeout: EXPECT_TIMEOUT,
    });
    await page.keyboard.press("Enter");
    await expectCardOpen(page, live);
    await closeCard(page);

    await searchControl(page).focus();
    await page.keyboard.press("Enter");
    await expect(searchDialog(page).getByRole("combobox")).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(searchDialog(page)).not.toBeVisible();
    await expect(searchControl(page)).toBeFocused();
  });

  test("is not offered to someone signed out", async ({ anonPage: page }) => {
    await page.goto("/guide");
    await expect(page.locator("nav")).toBeVisible();
    await expect(searchControl(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(searchDialog(page)).not.toBeVisible();
  });

  test("keeps the whole top bar on screen at every width", async ({ adminPage: page }, testInfo) => {
    test.skip(testInfo.project.name !== "Desktop Chrome", "sets its own window widths");
    const adminId = await getTestUserId("admin");
    const long = await board(adminId, "A board with a very long name that must be cut short", "private");
    // A board with no cards opens its "Get started" window over the top bar.
    await card(long, `${TOKEN} top bar card`, 1000);

    for (const width of [375, 768, 900, 1024, 1100, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/ideas/${long.id}/board`);
      await expect(searchControl(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
      // The phone layout keeps the bell and picture inside its menu button row.
      const controls =
        width < 768
          ? [searchControl(page)]
          : [
              searchControl(page),
              page.getByTestId("notification-bell").filter({ visible: true }),
              page.getByTestId("user-menu-trigger").filter({ visible: true }),
            ];
      for (const control of controls) {
        const box = (await control.boundingBox())!;
        expect(box.x, `left edge at ${width}px`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `right edge at ${width}px`).toBeLessThanOrEqual(width);
      }
      const overflow = await page.evaluate(() => {
        const nav = document.querySelector("nav")!;
        return nav.scrollWidth - nav.clientWidth;
      });
      expect(overflow, `top bar overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
});
