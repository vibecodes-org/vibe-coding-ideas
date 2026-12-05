import { generateObject } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import {
  AI_MODEL,
  chargeAiUsage,
  getPlatformAiCallsToday,
  PLATFORM_AI_DAILY_LIMIT,
  ANTHROPIC_STRUCTURED_OUTPUT_OPTIONS,
} from "@/lib/ai-helpers";
import { initializeBoardColumns, triggerAutoRulesForTasks } from "@/actions/board";
import { NEW_BOARD_MAX_TASKS, NEW_BOARD_SYSTEM_PROMPT } from "@/lib/generate-tasks-stream";
import { missingProjectAnswers, formatAssumptionsNote, prependAssumptionsNote } from "@/lib/onboarding-answers";
import { buildOnboardingBoardPrompt } from "@/lib/onboarding-board-prompt";
import { StarterTaskError } from "@/lib/starter-tasks";
import type { Database } from "@/types/database";

// Not a "use server" module on purpose: every export of a server-action file
// becomes a callable action. This is called only from the starter-tasks route.



const ONBOARDING_GENERATE_TIMEOUT_MS = 90_000;

const GeneratedTaskSchema = z.object({
  title: z.string(),
  description: z.string().optional(),
  columnName: z.string().optional(),
  labels: z.array(z.string()).optional(),
  dueDate: z.string().optional(),
});

const GeneratedBoardSchema = z.object({
  tasks: z.array(GeneratedTaskSchema),
  // Only asked for when the person skipped a question (see buildOnboardingBoardPrompt).
  assumptions: z
    .object({ whoFor: z.string().optional(), mainThing: z.string().optional() })
    .optional(),
});

type GeneratedTask = z.infer<typeof GeneratedTaskSchema>;

/**
 * Writes the starter tasks for a new project (free, platform key). The caller
 * (the starter-tasks route) has already claimed the run in the database, so
 * there is no onboarding gate here. Throws a StarterTaskError with a short code
 * when the run fails before or during the task insert; failures after the
 * insert (labels, workflows) are only logged.
 */
export async function writeStarterTasks(
  supabase: SupabaseClient<Database>,
  userId: string,
  ideaId: string
): Promise<{ tasks: GeneratedTask[]; count: number }> {
  const platformKey = process.env.ANTHROPIC_API_KEY;
  if (!platformKey) {
    logger.error("Onboarding board gen: ANTHROPIC_API_KEY not set");
    throw new StarterTaskError("error", "AI board generation is not available right now");
  }

  logger.info("Onboarding board gen: starting", { ideaId, userId });

  // Parallelize all pre-AI queries for speed
  const [dailyCountResult, ideaResult, columnsResult, labelsResult] = await Promise.all([
    PLATFORM_AI_DAILY_LIMIT > 0 ? getPlatformAiCallsToday(supabase, userId) : Promise.resolve(0),
    supabase.from("ideas").select("id, title, description, project_kits(name, category)").eq("id", ideaId).eq("author_id", userId).single(),
    supabase.from("board_columns").select("id, title, position").eq("idea_id", ideaId).order("position"),
    supabase.from("board_labels").select("id, name").eq("idea_id", ideaId),
  ]);

  if (PLATFORM_AI_DAILY_LIMIT > 0 && (dailyCountResult as number) >= PLATFORM_AI_DAILY_LIMIT) {
    throw new StarterTaskError(
      "daily_limit",
      "AI generation is temporarily unavailable — daily limit reached. Please try again tomorrow."
    );
  }
  const idea = ideaResult.data;
  if (!idea) throw new StarterTaskError("error", "Idea not found");

  const boardColumns: { id: string; title: string; position: number }[] = [...((columnsResult.data ?? []) as { id: string; title: string; position: number }[])];
  const allowedColumns = boardColumns
    .filter((c) => ["backlog", "to do"].includes(c.title.toLowerCase()))
    .map((c) => c.title);

  const boardLabels = (labelsResult.data ?? []) as { id: string; name: string }[];
  const labelNames = boardLabels.map((l) => l.name);

  logger.info("Onboarding board gen: calling AI", { ideaId, columns: allowedColumns.length, labels: labelNames.length });

  const anthropic = createAnthropic({ apiKey: platformKey });

  const kit = (idea as Record<string, unknown>).project_kits as { name: string; category: string | null } | null;

  const missing = missingProjectAnswers(idea.description, idea.title);
  const prompt = buildOnboardingBoardPrompt({
    title: idea.title,
    description: idea.description,
    kit,
    allowedColumns,
    labelNames,
    missing,
  });

  let object: z.infer<typeof GeneratedBoardSchema>;
  let usage: { inputTokens?: number; outputTokens?: number } = {};
  try {
    ({ object, usage } = await generateObject({
      model: anthropic(AI_MODEL),
      system: NEW_BOARD_SYSTEM_PROMPT,
      prompt,
      schema: GeneratedBoardSchema,
      providerOptions: ANTHROPIC_STRUCTURED_OUTPUT_OPTIONS,
      maxOutputTokens: 8000,
      abortSignal: AbortSignal.timeout(ONBOARDING_GENERATE_TIMEOUT_MS),
    }));
  } catch (err) {
    logger.error("Onboarding board generation AI error", {
      ideaId,
      error: err instanceof Error ? err.message : String(err),
      name: err instanceof Error ? err.name : undefined,
    });
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      throw new StarterTaskError("timeout", "AI request timed out — please try again");
    }
    throw new StarterTaskError("error", "Failed to generate board tasks");
  }

  logger.info("Onboarding board gen: AI returned tasks", {
    ideaId,
    taskCount: object.tasks.length,
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
  });

  // Onboarding is explicitly FREE: log usage but never decrement a credit.
  // Fire-and-forget — board generation shouldn't block on the log write.
  void chargeAiUsage(supabase, {
    userId,
    actionType: "generate_board_tasks",
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    model: AI_MODEL,
    ideaId,
    keyType: "platform",
    free: true,
  });

  // Hidden safety cap: the AI is not told a limit, the code just stops a runaway list.
  if (object.tasks.length > NEW_BOARD_MAX_TASKS) {
    logger.warn("Onboarding board gen: AI exceeded task cap, trimming", {
      ideaId,
      returned: object.tasks.length,
      cap: NEW_BOARD_MAX_TASKS,
    });
  }
  const tasks = object.tasks.slice(0, NEW_BOARD_MAX_TASKS);

  if (tasks.length === 0) {
    logger.warn("Onboarding board gen: AI returned zero tasks", { ideaId });
    throw new StarterTaskError("no_tasks", "AI did not generate any tasks — please try again from your board");
  }

  // Skipped questions: VibeCodes (not the AI) puts the guesses on the first task only.
  if (missing.length > 0) {
    tasks[0] = {
      ...tasks[0],
      description: prependAssumptionsNote(
        tasks[0].description,
        formatAssumptionsNote(missing, object.assumptions)
      ),
    };
  }

  // ── Persist tasks to the database ──────────────────────────────────
  // Board columns were fetched in the parallel query above (kit creates them during onboarding)
  if (boardColumns.length === 0) {
    // Fallback: initialize columns if kit didn't create them
    await initializeBoardColumns(ideaId);
    const { data: fallbackCols } = await supabase
      .from("board_columns")
      .select("id, title, position")
      .eq("idea_id", ideaId)
      .order("position");
    if (fallbackCols) boardColumns.push(...fallbackCols);
  }

  if (boardColumns.length === 0) {
    logger.error("Onboarding board gen: no board columns found", { ideaId });
    throw new StarterTaskError("error", "Board columns not found — kit may not have been applied correctly");
  }

  const columnByName = new Map(boardColumns.map((c) => [c.title, c.id]));
  const defaultColumnId = boardColumns[0].id;

  // Collect unique new column names from generated tasks
  const existingNames = new Set(boardColumns.map((c) => c.title));
  const newColNames = [
    ...new Set(
      tasks
        .map((t) => t.columnName)
        .filter((n): n is string => !!n && !existingNames.has(n))
    ),
  ];

  // Create any new columns
  if (newColNames.length > 0) {
    let maxPos = Math.max(...boardColumns.map((c) => c.position));
    const newCols = newColNames.map((name) => {
      maxPos += 1000;
      return { idea_id: ideaId, title: name, position: maxPos };
    });
    const { data: createdCols, error: colError } = await supabase
      .from("board_columns")
      .insert(newCols)
      .select("id, title");
    if (colError) {
      logger.error("Onboarding board gen: failed to create columns", { ideaId, error: colError.message });
    }
    if (createdCols) {
      for (const col of createdCols) {
        columnByName.set(col.title, col.id);
      }
    }
  }

  // Batch insert all tasks at once (instead of one-by-one)
  // Hard constraint: only allow Backlog/To Do columns for onboarding — ignore AI column choices outside this set
  const allowedColumnIds = new Set(
    boardColumns
      .filter((c) => ["backlog", "to do"].includes(c.title.toLowerCase()))
      .map((c) => c.id)
  );
  const TASK_POSITION_GAP = 1000;
  const colPositions = new Map<string, number>();
  const taskRows = tasks.map((task) => {
    const requestedColId = (task.columnName && columnByName.get(task.columnName)) || defaultColumnId;
    const colId = allowedColumnIds.has(requestedColId) ? requestedColId : defaultColumnId;
    const currentPos = colPositions.get(colId) ?? 0;
    const nextPos = currentPos + TASK_POSITION_GAP;
    colPositions.set(colId, nextPos);
    return {
      idea_id: ideaId,
      column_id: colId,
      title: task.title.slice(0, 200),
      description: task.description ?? null,
      position: nextPos,
    };
  });

  const { data: insertedTasks, error: insertError } = await supabase
    .from("board_tasks")
    .insert(taskRows)
    .select("id");

  if (insertError) {
    logger.error("Onboarding board gen: failed to insert tasks", {
      ideaId,
      error: insertError.message,
      code: insertError.code,
      taskCount: taskRows.length,
    });
    throw new StarterTaskError("error", `Failed to save board tasks: ${insertError.message}`);
  }

  // ── Assign labels to tasks ──────────────────────────────────────────
  const labelByName = new Map(
    (boardLabels ?? []).map((l) => [l.name.toLowerCase(), l.id])
  );
  const taskLabelPairs: { taskId: string; labelIds: string[] }[] = [];

  if (insertedTasks && labelByName.size > 0) {
    const labelInserts: { task_id: string; label_id: string }[] = [];

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const dbTask = insertedTasks[i];
      if (!dbTask || !task.labels || task.labels.length === 0) continue;

      const matchedLabelIds: string[] = [];
      for (const labelName of task.labels) {
        const labelId = labelByName.get(labelName.toLowerCase());
        if (labelId) {
          labelInserts.push({ task_id: dbTask.id, label_id: labelId });
          matchedLabelIds.push(labelId);
        }
      }
      if (matchedLabelIds.length > 0) {
        taskLabelPairs.push({ taskId: dbTask.id, labelIds: matchedLabelIds });
      }
    }

    if (labelInserts.length > 0) {
      const { error: labelError } = await supabase
        .from("board_task_labels")
        .insert(labelInserts);

      if (labelError) {
        logger.warn("Onboarding board gen: failed to assign labels", {
          ideaId,
          error: labelError.message,
        });
      } else {
        logger.info("Onboarding board gen: labels assigned", {
          ideaId,
          labelCount: labelInserts.length,
        });

        // Trigger auto-rules for labelled tasks (fires workflow attachment)
        try {
          await triggerAutoRulesForTasks(taskLabelPairs, ideaId);
        } catch (err) {
          logger.warn("Onboarding board gen: auto-rules trigger failed", {
            ideaId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  }

  logger.info("Onboarding board gen: complete", { ideaId, tasksInserted: taskRows.length });

  revalidatePath("/dashboard");

  return { tasks, count: tasks.length };
}
