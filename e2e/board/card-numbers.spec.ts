import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import {
  getTestUserId,
  createTestIdea,
  createTestBoardWithTasks,
  cleanupIdeas,
  scopedTitle,
} from "../fixtures/test-data";

let ideaId: string;
let boardUrl: string;
let columnId: string;
let tasks: Array<{ id: string; title: string; task_number: number }>;

test.beforeAll(async () => {
  const userId = await getTestUserId("userA");
  const idea = await createTestIdea(userId, { title: scopedTitle("Card Numbers") });
  ideaId = idea.id;
  boardUrl = `/ideas/${ideaId}/board`;
  const board = await createTestBoardWithTasks(ideaId, 3);
  columnId = board.columns.find((c) => c.title === "To Do")!.id;
  tasks = board.tasks as typeof tasks;
});

test.afterAll(async () => {
  await cleanupIdeas([ideaId]);
});

test.describe("Card numbers", () => {
  test("numbers start at 1 on a new board and count up", async () => {
    const numbers = tasks.map((t) => t.task_number).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3]);
  });

  test("two cards made at the same moment get different, consecutive numbers", async () => {
    const make = (n: number) =>
      supabaseAdmin
        .from("board_tasks")
        .insert({
          idea_id: ideaId,
          column_id: columnId,
          title: `[E2E] Parallel ${n}`,
          position: 10000 + n,
        })
        .select("task_number")
        .single();
    const [a, b] = await Promise.all([make(1), make(2)]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    const got = [a.data!.task_number, b.data!.task_number].sort((x, y) => x - y);
    expect(got[1]).toBe(got[0] + 1);
  });

  test("a number can't be changed and is never reused", async () => {
    const { data: last } = await supabaseAdmin
      .from("board_tasks")
      .insert({ idea_id: ideaId, column_id: columnId, title: "[E2E] Temp", position: 20000 })
      .select("id, task_number")
      .single();
    await supabaseAdmin.from("board_tasks").update({ task_number: 999999 }).eq("id", last!.id);
    const { data: after } = await supabaseAdmin
      .from("board_tasks")
      .select("task_number")
      .eq("id", last!.id)
      .single();
    expect(after!.task_number).toBe(last!.task_number);

    await supabaseAdmin.from("board_tasks").delete().eq("id", last!.id);
    const { data: next } = await supabaseAdmin
      .from("board_tasks")
      .insert({ idea_id: ideaId, column_id: columnId, title: "[E2E] After", position: 21000 })
      .select("task_number")
      .single();
    expect(next!.task_number).toBeGreaterThan(last!.task_number);
  });

  test("the number shows on the card and search by #N finds only that card", async ({
    userAPage: page,
  }) => {
    await page.goto(boardUrl);
    const main = page.getByRole("main");
    await expect(main.getByText("[E2E] Task 1")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(main.getByTestId("card-number").first()).toHaveText(/^#\d+$/);

    await page.getByPlaceholder("Search tasks or #number...").fill("#2");
    await expect(main.getByText("[E2E] Task 2")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(main.getByText("[E2E] Task 1")).not.toBeVisible();
    await expect(main.getByText("[E2E] Task 3")).not.toBeVisible();
  });

  test("a link ending ?taskId=N opens that card", async ({ userAPage: page }) => {
    await page.goto(`${boardUrl}?taskId=3`);
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(page.getByRole("dialog").getByText("#3", { exact: true })).toBeVisible();
  });

  test("a number with no card shows a notice and opens nothing", async ({ userAPage: page }) => {
    await page.goto(`${boardUrl}?taskId=987654`);
    await expect(page.getByText("No card #987654 on this board")).toBeVisible({
      timeout: EXPECT_TIMEOUT,
    });
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });
});
