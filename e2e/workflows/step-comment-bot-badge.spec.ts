import { test, expect } from "../fixtures/auth";
import { EXPECT_TIMEOUT } from "../fixtures/constants";
import { supabaseAdmin } from "../fixtures/supabase-admin";
import { getTestUserId, createTestIdea, createTestBoardWithTasks, cleanupIdeas, scopedTitle } from "../fixtures/test-data";

// A bot-authored (voiced) workflow step comment must render the agent's name,
// an avatar initials fallback and the Bot badge, and a very long agent name must
// truncate instead of pushing the badge and timestamp off a 375px dialog.
const LONG_AGENT_NAME =
  "Extraordinarily Long Named Full Stack Engineering Agent Of The Voice Release";

let ideaId: string;
let botId: string;
let ownerId: string;
let boardUrl: string;
let taskTitle: string;
let stepTitle: string;

test.beforeAll(async () => {
  ownerId = await getTestUserId("userA");
  const idea = await createTestIdea(ownerId, { title: scopedTitle("Step Bot Badge") });
  ideaId = idea.id;
  boardUrl = `/ideas/${ideaId}/board`;
  const { tasks } = await createTestBoardWithTasks(ideaId, 1);
  const task = tasks[0];
  taskTitle = task.title;
  stepTitle = scopedTitle("Voiced step");

  const { data: createdBotId, error: botErr } = await supabaseAdmin.rpc("create_bot_user", {
    p_name: LONG_AGENT_NAME,
    p_owner_id: ownerId,
    p_role: "Full Stack Engineer",
  });
  if (botErr || !createdBotId) throw new Error(`Failed to create bot: ${botErr?.message}`);
  botId = createdBotId as string;

  const { data: run, error: runErr } = await supabaseAdmin
    .from("workflow_runs")
    .insert({ task_id: task.id, status: "running", started_by: ownerId })
    .select()
    .single();
  if (runErr) throw new Error(`Failed to create run: ${runErr.message}`);

  const { data: step, error: stepErr } = await supabaseAdmin
    .from("task_workflow_steps")
    .insert({
      task_id: task.id,
      idea_id: ideaId,
      run_id: run.id,
      bot_id: botId,
      title: stepTitle,
      status: "in_progress",
      position: 1000,
      step_order: 1,
      agent_role: "Full Stack Engineer",
    })
    .select()
    .single();
  if (stepErr) throw new Error(`Failed to create step: ${stepErr.message}`);

  const { error: commentErr } = await supabaseAdmin.from("workflow_step_comments").insert({
    step_id: step.id,
    idea_id: ideaId,
    author_id: botId,
    type: "comment",
    content: "Starting on this now.",
  });
  if (commentErr) throw new Error(`Failed to create comment: ${commentErr.message}`);
});

test.afterAll(async () => {
  await cleanupIdeas([ideaId]);
  if (botId) await supabaseAdmin.rpc("delete_bot_user", { p_bot_id: botId, p_owner_id: ownerId });
});

test.describe("Workflow step comment by an agent", () => {
  test("renders name, initials fallback and Bot badge, truncating a long name", async ({ userAPage: page }) => {
    await page.goto(boardUrl);
    const main = page.getByRole("main");
    await main.getByText(taskTitle).click();

    const taskDialog = page.getByLabel("Task Details");
    // Click the step's row, not its title: at 375px the role and status badges
    // can squeeze the truncated title to zero width, so the title itself isn't
    // clickable even though the row is.
    await taskDialog
      .getByText(stepTitle)
      .locator("xpath=..")
      .click({ timeout: EXPECT_TIMEOUT });

    const stepDialog = page.getByRole("dialog").filter({ has: page.getByTestId("step-comment-author") });
    const author = stepDialog.getByTestId("step-comment-author");
    await expect(author).toBeVisible({ timeout: EXPECT_TIMEOUT });
    await expect(author).toHaveText(LONG_AGENT_NAME);
    await expect(stepDialog.getByText("Starting on this now.")).toBeVisible();

    // Avatar has no image, so it falls back to initials
    await expect(stepDialog.getByText("EL", { exact: true })).toBeVisible();

    // Bot badge is visible and stays inside the dialog (not pushed off by the long name)
    const badge = stepDialog.getByTestId("step-comment-bot-badge");
    await expect(badge).toBeVisible();
    const dialogBox = await stepDialog.boundingBox();
    const badgeBox = await badge.boundingBox();
    expect(dialogBox && badgeBox).toBeTruthy();
    expect(badgeBox!.x + badgeBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width);

    // Name is truncated with an ellipsis rather than wrapping or overflowing
    const truncated = await author.evaluate((el) => ({
      clipped: el.scrollWidth > el.clientWidth,
      overflow: getComputedStyle(el).textOverflow,
    }));
    const viewport = page.viewportSize();
    if (viewport && viewport.width <= 500) {
      expect(truncated.clipped).toBe(true);
    }
    expect(truncated.overflow).toBe("ellipsis");
  });
});
