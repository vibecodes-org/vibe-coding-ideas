import { createClient } from "@supabase/supabase-js";
import type { Browser, Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { buildAuthCookies } from "../fixtures/auth-cookies";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Card 677c6ddf: the bell's number never went up by itself. The page has two bells (one per
// screen size) and both asked for live updates under one name, which ended them for both.

test.setTimeout(120_000);

let me = "";
let agentId = "";
let ideaId = "";
let taskIds: string[] = [];

// A person of its own: the count covers the whole account, and other tests notify the shared users.
test.beforeEach(async () => {
  const email = `bell-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@vibecodes-test.local`;
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: "TestPassword123!",
    email_confirm: true,
    user_metadata: { full_name: "Bell Watcher" },
  });
  if (error) throw new Error(`Failed to create user: ${error.message}`);
  me = data.user.id;
  const { error: onboardingError } = await supabaseAdmin
    .from("users")
    .update({ onboarding_completed_at: new Date().toISOString() })
    .eq("id", me);
  if (onboardingError) throw new Error(`Failed to finish onboarding: ${onboardingError.message}`);
  ideaId = (await createTestIdea(me, { title: scopedTitle("Live bell") })).id;
  taskIds = (await createTestBoardWithTasks(ideaId, 4)).tasks.map((t) => t.id);
  // One is there already: its number shows that the bells have finished their first look.
  await notify(me, taskIds[3]);
});

test.afterEach(async () => {
  if (ideaId) await cleanupIdeas([ideaId]);
  if (agentId) await supabaseAdmin.rpc("delete_bot_user", { p_bot_id: agentId, p_owner_id: me });
  if (me) await supabaseAdmin.auth.admin.deleteUser(me);
  me = agentId = ideaId = "";
});

async function signedInPage(browser: Browser): Promise<Page> {
  const { data: account } = await supabaseAdmin.auth.admin.getUserById(me);
  const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data, error } = await auth.auth.signInWithPassword({ email: account.user!.email!, password: "TestPassword123!" });
  if (error || !data.session) throw new Error(`Login failed: ${error?.message}`);
  const context = await browser.newContext();
  await context.addCookies(buildAuthCookies(data.session));
  return context.newPage();
}

/** Follows the page's live connection, so a notification is only sent once the bells have their answer. */
function watchBellConnections(page: Page) {
  const waiting = new Set<string>();
  const asked: string[] = [];
  page.on("websocket", (ws) => {
    const read = (payload: string | Buffer) => {
      const text = payload.toString();
      const topic = text.match(/realtime:notifications-bell[^"]*/)?.[0];
      if (!topic) return;
      if (text.includes('"phx_join"')) {
        asked.push(topic);
        waiting.add(topic);
      } else if (text.includes('"phx_leave"') || text.includes("Subscribed to PostgreSQL")) {
        waiting.delete(topic);
      }
    };
    ws.on("framesent", ({ payload }) => read(payload));
    ws.on("framereceived", ({ payload }) => read(payload));
  });
  return {
    async answered({ since = 0, name = "notifications-bell" } = {}) {
      const done = () => waiting.size === 0 && asked.slice(since).some((topic) => topic.startsWith(`realtime:${name}`));
      await expect.poll(done, { timeout: 45_000 }).toBe(true);
      return asked.length;
    },
  };
}

async function notify(userId: string, taskId: string) {
  const actor = await getTestUserId("userA");
  const { error } = await supabaseAdmin
    .from("notifications")
    .insert({ user_id: userId, actor_id: actor, type: "comment_mention", idea_id: ideaId, task_id: taskId });
  if (error) throw new Error(`Failed to create notification: ${error.message}`);
}

/** The number on both bells; only one of them shows at this screen size. */
const numbers = (page: Page) => page.locator('[data-testid="notification-bell"] > span.bg-primary');
const visibleBell = (page: Page) => page.locator('[data-testid="notification-bell"]:visible');

const markPage = (page: Page) => page.evaluate(() => void ((window as unknown as { neverReloaded: boolean }).neverReloaded = true));
const neverReloaded = (page: Page) => page.evaluate(() => (window as unknown as { neverReloaded?: boolean }).neverReloaded === true);

/** Moves to another page the way a link does, without a reload. */
const moveTo = (page: Page, path: string) =>
  page.evaluate((to) => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(to), path);

test("the bell's number and list go up by themselves, also after moving between pages", async ({ browser }) => {
  const page = await signedInPage(browser);
  const live = watchBellConnections(page);
  await page.goto("/dashboard");
  await expect(page.getByTestId("notification-bell")).toHaveCount(2, { timeout: EXPECT_TIMEOUT });
  await expect(numbers(page)).toHaveText(["1", "1"], { timeout: EXPECT_TIMEOUT });
  const asked = await live.answered();
  await markPage(page);

  await notify(me, taskIds[0]);
  await expect(numbers(page)).toHaveText(["2", "2"], { timeout: EXPECT_TIMEOUT });
  await visibleBell(page).click();
  await expect(page.getByRole("menu").locator(`a[href*="${taskIds[0]}"]`)).toBeVisible();

  // With the list still open, the next one joins it.
  await notify(me, taskIds[1]);
  await expect(page.getByRole("menu").locator(`a[href*="${taskIds[1]}"]`)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await expect(numbers(page)).toHaveText(["3", "3"]);
  await page.keyboard.press("Escape");

  // The guide has its own page frame, so its bells are new ones.
  await moveTo(page, "/guide");
  await expect(page).toHaveURL(/\/guide$/, { timeout: EXPECT_TIMEOUT });
  await live.answered({ since: asked });
  await expect(numbers(page)).toHaveText(["3", "3"], { timeout: EXPECT_TIMEOUT });
  await notify(me, taskIds[2]);
  await expect(numbers(page)).toHaveText(["4", "4"], { timeout: EXPECT_TIMEOUT });
  expect(await neverReloaded(page)).toBe(true);
  await page.context().close();
});

test("an agent's notification reaches its owner's bell by itself", async ({ browser }) => {
  const { data, error } = await supabaseAdmin.rpc("create_bot_user", { p_name: "Bell Agent", p_owner_id: me });
  if (error || !data) throw new Error(`Failed to create agent: ${error?.message}`);
  agentId = data as string;

  const page = await signedInPage(browser);
  const live = watchBellConnections(page);
  await page.goto("/dashboard");
  await expect(page.getByTestId("notification-bell")).toHaveCount(2, { timeout: EXPECT_TIMEOUT });
  await expect(numbers(page)).toHaveText(["1", "1"], { timeout: EXPECT_TIMEOUT });
  // The bells ask a second time once they know the person has agents.
  await live.answered({ name: "notifications-bell-agents" });
  await markPage(page);

  await notify(agentId, taskIds[0]);
  await expect(numbers(page)).not.toHaveText(["1", "1"], { timeout: EXPECT_TIMEOUT });
  await visibleBell(page).click();
  await page.getByRole("tab", { name: /^Agents/ }).click();
  await expect(page.getByRole("menu").locator(`a[href*="${taskIds[0]}"]`)).toBeVisible({ timeout: EXPECT_TIMEOUT });
  await page.keyboard.press("Escape");
  expect(await neverReloaded(page)).toBe(true);

  // The live number is the one a newly opened page gives.
  const fresh = await page.context().newPage();
  await fresh.goto("/dashboard");
  await expect(async () => {
    const opened = await numbers(fresh).allTextContents();
    expect(opened).toHaveLength(2);
    expect(await numbers(page).allTextContents()).toEqual(opened);
  }).toPass({ timeout: EXPECT_TIMEOUT });
  await page.context().close();
});
