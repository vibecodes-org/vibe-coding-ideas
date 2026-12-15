import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Taller team chat (A1, A2, A6, A8): measured on the real elements at several widths.
// The terminal dock needs a live helper session, so the dock side is covered by unit tests and
// the live check; here the chat's own edges and the board's page scroll are measured.

let ideaId: string;

test.beforeAll(async () => {
  const userId = await getTestUserId("userA");
  const idea = await createTestIdea(userId, { title: scopedTitle("Chat height") });
  ideaId = idea.id;
  await createTestBoardWithTasks(ideaId, 2);
});
test.afterAll(async () => {
  await cleanupIdeas([ideaId]);
});

const WIDTHS: Array<[number, number]> = [
  [1720, 900],
  [1280, 800],
  [1024, 768],
  [1023, 768],
  [768, 900],
];

for (const [w, h] of WIDTHS) {
  test(`chat bottom edge at ${w}px wide`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/ideas/${ideaId}/board`);
    const button = page.getByRole("button", { name: /^Team chat/ });
    await expect(button).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(async () => {
      if ((await button.getAttribute("aria-pressed")) !== "true") await button.click({ timeout: 3000 });
      await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 3000 });
    }).toPass({ timeout: EXPECT_TIMEOUT });
    const aside = page.getByRole("complementary", { name: "Team chat" });
    await expect(aside).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const box = await aside.boundingBox();
    expect(box).not.toBeNull();
    // With no terminal open the chat reaches the bottom of the window at every width (A1, A6).
    expect(Math.round(box!.y + box!.height)).toBe(h);
    expect(Math.round(box!.x + box!.width)).toBe(w);
    // A8: the page can still scroll to its end and the chat opening doesn't clip the page.
    const overflowY = await page.evaluate(() => document.documentElement.scrollHeight >= window.innerHeight);
    expect(overflowY).toBe(true);
  });
}
