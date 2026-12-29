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

/** As if user A had opened this board before. */
async function markVisited(boardId: string) {
  const { error } = await supabaseAdmin
    .from("team_chat_reads")
    .upsert({ idea_id: boardId, user_id: await getTestUserId("userA") });
  expect(error).toBeNull();
}

async function addStep(target: { id: string }, on: Card): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from("task_workflow_steps")
    .insert({ task_id: on.id, idea_id: target.id, title: "Check the dates", position: 1000, step_order: 1 })
    .select("id")
    .single();
  if (error) throw new Error(`Failed to create step: ${error.message}`);
  return data.id;
}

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

  test("a hidden card says so every time, and nothing is left waiting", async ({ userAPage: page }) => {
    test.slow(); // waits for each message to go before asking again
    const notice = page.getByText("The linked task is hidden by current filters");
    const filter = page.getByPlaceholder("Search tasks or #number...").filter({ visible: true });
    for (const target of [live, archived]) {
      await page.goto(`/ideas/${mine}/board`);
      await expect(page.getByRole("main").getByText(live.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
      await filter.fill("nothing matches this");
      for (let time = 1; time <= 2; time++) {
        await openSearch(page);
        await searchFor(page, target.title);
        await result(page, target.title).click();
        await expect(notice, `choice ${time}`).toBeVisible({ timeout: EXPECT_TIMEOUT });
        await expect(notice).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
      }
      await filter.fill("");
      await expect(page.getByRole("main").getByText(live.title)).toBeVisible();
      await expect(cardWindow(page)).not.toBeVisible();
    }
  });

  test("a hidden card's link says so again, and its step does not open later", async ({
    userAPage: page,
  }) => {
    test.slow();
    const target = await board(await getTestUserId("userA"), "Review", "private");
    const reviewed = await card(target, `${TOKEN} to review`, 1000);
    const stepId = await addStep(target, reviewed);
    const notice = page.getByText("The linked task is hidden by current filters");
    const stepWindow = page.getByRole("dialog", { name: "Step Details" });
    // A move within the page, as the terminal's and chat's links make.
    const follow = (query: string) =>
      page.evaluate(
        (url) => (window as unknown as { next: { router: { push: (u: string) => void } } }).next.router.push(url),
        `/ideas/${target.id}/board?${query}`
      );

    // Next.js can lose a move made while a board's first-load server calls are still out. A first
    // visit makes a second call (the chat's read mark), which is what loses it, so mark it visited.
    await markVisited(target.id);
    await page.goto(`/ideas/${target.id}/board`);
    const onBoard = page.getByRole("main").getByText(reviewed.title);
    await expect(onBoard).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const filter = page.getByPlaceholder("Search tasks or #number...").filter({ visible: true });
    await filter.fill("nothing matches this");
    for (const query of [`taskId=${reviewed.id}`, `taskId=${reviewed.id}`, `taskId=${reviewed.id}&stepId=${stepId}&open=1`]) {
      await follow(query);
      await expect(notice, query).toBeVisible({ timeout: EXPECT_TIMEOUT });
      await expect(notice).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
    }
    await filter.fill("");
    await onBoard.click();
    await expectCardOpen(page, reviewed);
    await expect(cardWindow(page).getByText("Check the dates")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(stepWindow).not.toBeVisible();
    await closeCard(page);

    // "Clear filters" keeps the step the link asked for.
    await filter.fill("nothing matches this");
    await follow(`taskId=${reviewed.id}&stepId=${stepId}&open=2`);
    await expect(notice).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Clear filters" }).click();
    await expect(stepWindow).toBeVisible({ timeout: EXPECT_TIMEOUT });

    // Asked for again with the card window still open.
    await page.keyboard.press("Escape");
    await expect(stepWindow).not.toBeVisible();
    await follow(`taskId=${reviewed.id}&stepId=${stepId}&open=3`);
    await expect(stepWindow).toBeVisible({ timeout: EXPECT_TIMEOUT });
  });

  test("a step link to an archived card opens the card and the step, and both stay", async ({
    userAPage: page,
  }) => {
    const target = await board(await getTestUserId("userA"), "Old review", "private");
    await card(target, `${TOKEN} still open`, 1000);
    const old = await card(target, `${TOKEN} archived review`, 2000, true);
    const stepId = await addStep(target, old);
    const stepWindow = page.getByRole("dialog", { name: "Step Details" });

    await page.goto(`/ideas/${target.id}/board?taskId=${old.id}&stepId=${stepId}`);
    await expect(stepWindow).toBeVisible({ timeout: EXPECT_TIMEOUT });
    // The fault took both windows away a moment after they opened.
    await page.waitForTimeout(1500);
    await expect(stepWindow).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(stepWindow).not.toBeVisible();
    await expectCardOpen(page, old);
    await closeCard(page);
    await expect(page.getByRole("main").getByText(old.title)).toHaveCount(0);
  });

  test("the public search keeps its search on the Ideas page", async ({ userAPage: page }) => {
    const box = page.getByPlaceholder("Search ideas...").filter({ visible: true });
    const address = () => new URL(page.url()).searchParams.get("q");
    const publicSearch = async (text: string) => {
      await openSearch(page);
      await searchFor(page, text);
      await searchDialog(page).getByRole("option").filter({ hasText: "Search public ideas" }).click();
    };
    // Past the box's own delay before it sends, which is where the old text came back.
    const settled = () => page.waitForTimeout(1500);

    await page.goto("/ideas");
    await expect(box).toBeVisible({ timeout: EXPECT_TIMEOUT });
    for (const text of [`${TOKEN} first`, `${TOKEN} second`]) {
      await publicSearch(text);
      await expect(box).toHaveValue(text, { timeout: EXPECT_TIMEOUT });
      await settled();
      expect(address()).toBe(text);
    }

    await page.goBack();
    await expect(box).toHaveValue(`${TOKEN} first`, { timeout: EXPECT_TIMEOUT });
    await settled();
    expect(address()).toBe(`${TOKEN} first`);

    // The top bar's Ideas link; on a phone it is in the menu.
    const menu = page.getByRole("button", { name: "Open navigation menu" });
    if (await menu.isVisible()) await menu.click();
    await page.locator('a[href="/ideas"]').filter({ visible: true }).first().click();
    await expect(box).toHaveValue("", { timeout: EXPECT_TIMEOUT });
    await settled();
    expect(address()).toBeNull();
  });

  test("choosing this board from another of its tabs shows the board", async ({ userAPage: page }) => {
    test.slow();
    await page.goto(`/ideas/${mine}/board?tab=workflows`);
    const tab = (name: string) => page.getByRole("tab", { name });
    await expect(tab("Workflows")).toHaveAttribute("aria-selected", "true", { timeout: EXPECT_TIMEOUT });
    for (let time = 1; time <= 2; time++) {
      await openSearch(page);
      await searchFor(page, `${TOKEN} Own`);
      await results(page).filter({ hasText: `${TOKEN} Own` }).filter({ hasNotText: "Search public ideas" }).first().click();
      await expect(tab("Board"), `choice ${time}`).toHaveAttribute("aria-selected", "true", {
        timeout: EXPECT_TIMEOUT,
      });
      await tab("Workflows").click();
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

test.describe("The opening sign", () => {
  // The app's service worker would fetch the page out of reach of page.route.
  test.use({ serviceWorkers: "block" });

  // A first visit's extra server call can lose a move; see "a hidden card's link" above.
  test.beforeAll(() => markVisited(mine));

  /** What screen readers are told; empty when nothing is opening. */
  const spoken = (page: Page) => page.locator('nav [role="status"]');
  const spinner = (page: Page) => page.locator("nav button .animate-spin").filter({ visible: true });

  /** Holds back the server's reply to every move to an address, until released. */
  async function hold(page: Page, path: string) {
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        if (route.request().headers()["rsc"]) await released;
        await route.continue();
      }
    );
    return release;
  }

  async function onOwnBoard(page: Page) {
    await page.goto(`/ideas/${mine}/board`);
    await expect(page.getByRole("main").getByText(live.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.waitForLoadState("networkidle");
    return hold(page, `/ideas/${mine}/board`);
  }

  async function choose(page: Page, target: Card) {
    await page.keyboard.press("ControlOrMeta+k");
    await expect(searchDialog(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await searchFor(page, target.title);
    await result(page, target.title).click();
    // The page behind is hidden from role queries until the window has faded.
    await expect(searchDialog(page)).toHaveCount(0);
  }

  async function expectOpening(page: Page, label: string) {
    await expect(spoken(page)).toHaveText(label);
    await expect(spinner(page)).toHaveCount(1);
  }

  async function expectIdle(page: Page) {
    await expect(spoken(page)).toHaveText("");
    await expect(spinner(page)).toHaveCount(0);
    await expect(searchControl(page)).toBeVisible();
  }

  test("shows for a card on the same board until it opens", async ({ userAPage: page }) => {
    for (const target of [live, archived]) {
      const release = await onOwnBoard(page);
      await expectIdle(page);
      await choose(page, target);
      await expectOpening(page, `Opening #${target.number}…`);
      await page.waitForTimeout(1500);
      await expectOpening(page, `Opening #${target.number}…`);
      release();
      await expectCardOpen(page, target);
      await expect(spoken(page)).toHaveText("");
      await expect(spinner(page)).toHaveCount(0);
    }
  });

  test("ends when filters hide the card", async ({ userAPage: page }) => {
    const release = await onOwnBoard(page);
    await page.getByPlaceholder("Search tasks or #number...").filter({ visible: true }).fill("nothing matches this");
    await page.getByPlaceholder("Search tasks or #number...").filter({ visible: true }).blur();
    await choose(page, live);
    await expectOpening(page, `Opening #${live.number}…`);
    release();
    await expect(page.getByText("The linked task is hidden by current filters")).toBeVisible({
      timeout: EXPECT_TIMEOUT,
    });
    await expectIdle(page);
  });

  test("ends when the card has gone", async ({ userAPage: page }) => {
    const idea = await getTestUserId("userA").then((me) => board(me, "Gone", "private"));
    await card(idea, `${TOKEN} still here`, 1000);
    const gone = await card(idea, `${TOKEN} deleted meanwhile`, 2000);
    await markVisited(idea.id);
    await page.goto(`/ideas/${idea.id}/board`);
    await expect(page.getByRole("main").getByText(gone.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.waitForLoadState("networkidle");
    const release = await hold(page, `/ideas/${idea.id}/board`);
    await choose(page, gone);
    await expectOpening(page, `Opening #${gone.number}…`);
    const { error } = await supabaseAdmin.from("board_tasks").delete().eq("id", gone.id);
    expect(error).toBeNull();
    release();
    await expect(page.getByRole("main").getByText(gone.title)).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
    await expectIdle(page);
  });

  test("follows the second of two choices, and search still opens meanwhile", async ({ userAPage: page }) => {
    const release = await onOwnBoard(page);
    await choose(page, live);
    await expectOpening(page, `Opening #${live.number}…`);
    await choose(page, archived);
    await expectOpening(page, `Opening #${archived.number}…`);
    release();
    await expectCardOpen(page, archived);
    await expect(spoken(page)).toHaveText("");
  });

  test("ends when another page is chosen instead", async ({ userAPage: page }) => {
    await onOwnBoard(page);
    await choose(page, live);
    await expectOpening(page, `Opening #${live.number}…`);
    const menu = page.getByRole("button", { name: "Open navigation menu" });
    if (await menu.isVisible()) await menu.click();
    await page.locator('a[href="/ideas"]').filter({ visible: true }).first().click();
    await expect(page.getByPlaceholder("Search ideas...").filter({ visible: true })).toBeVisible({
      timeout: EXPECT_TIMEOUT,
    });
    await expectIdle(page);
  });

  test("ends when the reply is lost", async ({ userAPage: page }) => {
    await page.goto(`/ideas/${mine}/board`);
    await expect(page.getByRole("main").getByText(live.title)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await page.waitForLoadState("networkidle");
    await page.route(
      (url) => url.pathname === `/ideas/${mine}/board`,
      (route) => (route.request().headers()["rsc"] ? route.abort() : route.continue())
    );
    await choose(page, live);
    // Next.js asks for the whole page instead.
    await expectCardOpen(page, live);
    await expect(spoken(page)).toHaveText("");
    await expect(spinner(page)).toHaveCount(0);
  });
});

test.describe("Search public ideas", () => {
  // The Ideas page leaves out titles starting [E2E], so these go without it.
  const word = `${TOKEN}feed`;
  const [open, own, joined, other] = ["open", "own private", "joined private", "stranger private"].map(
    (name) => `${word} ${name}`
  );
  let made: string[] = [];

  test.beforeAll(async () => {
    const [userA, userB] = await Promise.all([getTestUserId("userA"), getTestUserId("userB")]);
    const idea = async (owner: string, title: string, visibility: "public" | "private") =>
      (await createTestIdea(owner, { title, visibility, tags: [title.replaceAll(" ", "-")] })).id;
    made = [
      await idea(userB, open, "public"),
      await idea(userA, own, "private"),
      await idea(userB, joined, "private"),
      await idea(userB, other, "private"),
    ];
    await addCollaborator(made[2], userA);
  });
  test.afterAll(async () => {
    await cleanupIdeas(made);
  });

  const listed = (page: Page) => page.getByTestId(/^idea-card-/).filter({ hasText: word });
  const label = (page: Page) => page.getByRole("main").getByText("Public only");

  async function publicSearch(page: Page) {
    await page.goto("/dashboard");
    await openSearch(page);
    await searchFor(page, word);
    await results(page).filter({ hasText: "Search public ideas" }).click();
    await expect(label(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  }

  test("lists public ideas only, and the cross brings mine back", async ({ userAPage: page }) => {
    await publicSearch(page);
    await expect(listed(page)).toHaveCount(1);
    await expect(listed(page)).toContainText(open);

    // Still limited after a reload, and after typing on.
    await page.reload();
    await expect(label(page)).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(listed(page)).toHaveCount(1);
    const box = page.getByPlaceholder("Search ideas...").filter({ visible: true });
    await box.fill(own);
    await expect(page.getByRole("main").getByText("No ideas match your filters.")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(page).toHaveURL(/own/);
    await expect(label(page)).toBeVisible();
    await box.fill(word);
    await expect(listed(page)).toHaveCount(1, { timeout: EXPECT_TIMEOUT });

    await page.getByRole("button", { name: "Show private ideas too" }).click();
    await expect(listed(page)).toHaveCount(3, { timeout: EXPECT_TIMEOUT });
    await expect(label(page)).toHaveCount(0);
    await expect(box).toHaveValue(word);
  });

  test("an admin is not shown other people's private ideas", async ({ adminPage: page }) => {
    await publicSearch(page);
    await expect(listed(page)).toHaveCount(1);
    // Everything this admin can see is still one press away.
    await page.getByRole("button", { name: "Show private ideas too" }).click();
    await expect(listed(page)).toHaveCount(4, { timeout: EXPECT_TIMEOUT });
  });

  test.describe("with replies slower than the search box's delay", () => {
    // Lets page.route see the requests; see "The opening sign".
    test.use({ serviceWorkers: "block" });

    test("Clear filters ends the limit for good", async ({ userAPage: page }) => {
      await page.goto(`/ideas?view=all&visibility=public&q=${encodeURIComponent(own)}`);
      await expect(page.getByRole("main").getByText("No ideas match your filters.")).toBeVisible({ timeout: EXPECT_TIMEOUT });
      await page.waitForLoadState("networkidle");
      await page.route(
        (url) => url.pathname === "/ideas",
        async (route) => {
          if (route.request().headers()["rsc"]) await new Promise((r) => setTimeout(r, 800));
          await route.continue();
        }
      );
      await page.getByRole("main").getByRole("button", { name: "Clear filters" }).click();
      await expect(label(page)).toHaveCount(0, { timeout: EXPECT_TIMEOUT });
      await page.waitForTimeout(1500);
      await expect(page).toHaveURL(/\/ideas\?view=all&status=all$/);
      await expect(label(page)).toHaveCount(0);
    });
  });
});
