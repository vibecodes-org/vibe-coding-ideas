import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { createTestIdea, createTestBoardWithTasks, cleanupIdeas, getTestUserId, scopedTitle } from "../fixtures/test-data";

// Taller team chat (A1, A2, A4, A6, A7): measured on the real elements at several widths.
// With no session open the terminal shows as its folded bar, so both edges can be measured here.
// An open terminal needs a live helper session, so that part is checked live.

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

/** Where the chat and the terminal bar must sit: side by side, chat above the bar, or chat over everything. */
const CASES: Array<[number, number, "beside" | "above" | "covers"]> = [
  [1720, 900, "beside"],
  [1280, 800, "beside"],
  [1024, 768, "beside"],
  [1023, 768, "above"],
  [768, 900, "above"],
  [375, 740, "covers"],
];

for (const [w, h, layout] of CASES) {
  test(`chat and terminal bar at ${w}px wide`, async ({ userAPage: page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/ideas/${ideaId}/board`);
    await page.waitForLoadState("domcontentloaded");
    const button = page.getByRole("button", { name: /^Team chat/ });
    await expect(button).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const dock = page.locator("div.fixed.bottom-0.z-40").filter({ has: page.getByRole("button", { name: /^My terminal sessions/ }) });
    await expect(dock).toBeVisible({ timeout: EXPECT_TIMEOUT });
    const aside = page.getByRole("complementary", { name: "Team chat" });

    const edges = async () => {
      const d = (await dock.boundingBox())!;
      const a = (await aside.count()) ? await aside.boundingBox() : null;
      const r = Math.round;
      return {
        dock: { left: r(d.x), right: r(d.x + d.width), top: r(d.y), bottom: r(d.y + d.height) },
        chat: a && { left: r(a.x), right: r(a.x + a.width), top: r(a.y), bottom: r(a.y + a.height) },
      };
    };

    // Chat closed: the terminal bar is the full width of the window.
    const before = await edges();
    expect(before.chat).toBeNull();
    expect(before.dock).toMatchObject({ left: 0, bottom: h });
    const fullRight = before.dock.right;

    // A click before the page has finished loading does nothing, so click until it reports open.
    await expect(async () => {
      if ((await button.getAttribute("aria-pressed")) !== "true") await button.click({ timeout: 3000 });
      await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 3000 });
    }).toPass({ timeout: EXPECT_TIMEOUT });
    await expect(aside).toBeVisible({ timeout: EXPECT_TIMEOUT });

    await expect(async () => {
      const { dock: d, chat } = await edges();
      expect(chat!.right).toBe(fullRight);
      expect(d.bottom).toBe(h);
      if (layout === "beside") {
        expect(chat!.bottom).toBe(h);
        expect(d.right).toBe(chat!.left);
      } else if (layout === "above") {
        expect(d.right).toBe(fullRight);
        expect(Math.abs(chat!.bottom - d.top)).toBeLessThanOrEqual(1);
      } else {
        expect(chat).toMatchObject({ left: 0, top: 0, bottom: h });
      }
    }).toPass({ timeout: EXPECT_TIMEOUT });

    if (layout === "covers") return;
    // Closing the chat gives the terminal its full width back.
    await button.click();
    await expect(aside).toHaveCount(0);
    await expect(async () => expect((await edges()).dock).toEqual(before.dock)).toPass({ timeout: EXPECT_TIMEOUT });
  });
}
