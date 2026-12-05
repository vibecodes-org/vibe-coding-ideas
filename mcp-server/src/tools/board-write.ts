import { z } from "zod";
import { taskRefField } from "../lib/task-ref";
import { POSITION_GAP, isInProgressColumnTitle } from "../constants";
import { logActivity } from "../activity";
import type { McpContext } from "../context";
import { checkAndApplyAutoRules } from "../../../src/lib/workflow-helpers";
import {
  computeTopInsertPosition,
  computeBottomInsertPosition,
  computeAdjacentInsertPosition,
  rebalanceColumnPositions,
  PositionGapExhaustedError,
} from "../../../src/lib/board-position";
import { applyWorkflowTemplate } from "./workflows";
import { loadWorkflowReply } from "../lib/workflow-reply";
import { pickCurrentRunKey } from "../../../src/lib/workflow-current-run";
import { logger } from "../../../src/lib/logger";
import { addTaskComment } from "./comments";
import { workTokenSchema } from "../lib/work-token-auth";

/** Auto-add a user as collaborator on an idea if they aren't already (author or collaborator). */
async function ensureCollaborator(ctx: McpContext, ideaId: string, userId: string) {
  // Check if user is the idea author
  const { data: idea } = await ctx.supabase
    .from("ideas")
    .select("author_id")
    .eq("id", ideaId)
    .single();
  if (idea?.author_id === userId) return;

  // Upsert collaborator (ignore conflict = already a collaborator)
  await ctx.supabase
    .from("collaborators")
    .upsert({ idea_id: ideaId, user_id: userId }, { onConflict: "idea_id,user_id", ignoreDuplicates: true });
}

async function getNextPosition(
  ctx: McpContext,
  columnId: string,
  ideaId: string
): Promise<number> {
  const { data } = await ctx.supabase
    .from("board_tasks")
    .select("position")
    .eq("column_id", columnId)
    .eq("idea_id", ideaId)
    .order("position", { ascending: false })
    .limit(1);

  const maxPos = data?.[0]?.position ?? -POSITION_GAP;
  return maxPos + POSITION_GAP;
}

export const createTaskSchema = z.object({
  idea_id: z.string().uuid().describe("The idea ID"),
  column_id: z.string().uuid().describe("The column to create the task in"),
  title: z.string().min(1).max(200).describe("Task title"),
  description: z
    .string()
    .max(10000)
    .optional()
    .describe("Task description (markdown)"),
  assignee_id: z
    .string()
    .uuid()
    .optional()
    .describe("User ID to assign the task to"),
  due_date: z
    .string()
    .optional()
    .describe("Due date in ISO 8601 format (YYYY-MM-DD)"),
  discussion_id: z
    .string()
    .uuid()
    .optional()
    .describe("Link task back to a source discussion (for converted discussions)"),
  labels: z
    .array(z.string().min(1).max(50))
    .optional()
    .describe("Label names to attach (e.g. [\"bug\", \"frontend\"]). Matched case-insensitively against existing board labels."),
});

export async function createTask(ctx: McpContext, params: z.infer<typeof createTaskSchema>) {
  const position = await getNextPosition(ctx, params.column_id, params.idea_id);

  const { data: task, error } = await ctx.supabase
    .from("board_tasks")
    .insert({
      idea_id: params.idea_id,
      column_id: params.column_id,
      title: params.title,
      description: params.description ?? null,
      assignee_id: params.assignee_id ?? null,
      due_date: params.due_date ?? null,
      discussion_id: params.discussion_id ?? null,
      position,
    })
    .select("id, title, column_id, position, task_number")
    .single();

  if (error) throw new Error(`Failed to create task: ${error.message}`);

  await logActivity(ctx, task.id, params.idea_id, "created");

  if (params.assignee_id) {
    await ensureCollaborator(ctx, params.idea_id, params.assignee_id);
    await logActivity(ctx, task.id, params.idea_id, "assigned", {
      assignee_id: params.assignee_id,
    });
  }

  if (params.due_date) {
    await logActivity(ctx, task.id, params.idea_id, "due_date_set", {
      due_date: params.due_date,
    });
  }

  // Attach labels by name (case-insensitive match against existing board labels)
  const attachedLabels: { id: string; name: string }[] = [];
  if (params.labels && params.labels.length > 0) {
    const { data: boardLabels } = await ctx.supabase
      .from("board_labels")
      .select("id, name")
      .eq("idea_id", params.idea_id);

    const labelMap = new Map(
      (boardLabels ?? []).map((l) => [l.name.toLowerCase(), l])
    );

    for (const labelName of params.labels) {
      const match = labelMap.get(labelName.toLowerCase());
      if (!match) continue;

      const { error: linkError } = await ctx.supabase
        .from("board_task_labels")
        .insert({ task_id: task.id, label_id: match.id });

      if (!linkError) {
        attachedLabels.push({ id: match.id, name: match.name });
        await logActivity(ctx, task.id, params.idea_id, "label_added", {
          label_name: match.name,
        });
        // Must await adjudication here: the MCP route has no after()/waitUntil
        // to schedule post-response work, so a fire-and-forget promise gets
        // killed by the serverless runtime once this tool call returns,
        // silently dropping the AI adjudication.
        await checkAndApplyAutoRules(
          ctx.supabase, task.id, match.id, params.idea_id,
          (taskId, templateId) => applyWorkflowTemplate(ctx, { task_id: taskId, template_id: templateId }),
          {
            userId: ctx.ownerUserId ?? ctx.userId,
            isAutonomousAgent: !!ctx.ownerUserId && ctx.ownerUserId !== ctx.userId,
            awaitAdjudication: true,
          }
        );
      }
    }
  }

  // Tell the agent at once if a workflow was attached or suggested, so it
  // does not implement directly without ever re-fetching the card.
  const workflowReply = await loadWorkflowReply(ctx, task.id, params.idea_id);
  return { success: true, task, labels: attachedLabels, ...workflowReply };
}

export const updateTaskSchema = z.object({
  task_id: taskRefField("The task ID"),
  idea_id: z.string().uuid().describe("The idea ID"),
  title: z.string().min(1).max(200).optional().describe("New title"),
  description: z
    .string()
    .max(10000)
    .nullable()
    .optional()
    .describe("New description (null to clear)"),
  assignee_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("New assignee (null to unassign)"),
  due_date: z
    .string()
    .nullable()
    .optional()
    .describe("New due date (null to clear)"),
  archived: z.boolean().optional().describe("Archive or unarchive the task"),
});

export async function updateTask(ctx: McpContext, params: z.infer<typeof updateTaskSchema>) {
  // Fetch current task for activity diffs (and, when assignee_id is part of
  // this update, as the optimistic-concurrency precondition below).
  const { data: current } = await ctx.supabase
    .from("board_tasks")
    .select("title, description, assignee_id, due_date, archived")
    .eq("id", params.task_id)
    .single();

  if (!current) throw new Error(`Task not found: ${params.task_id}`);

  const updates: Record<string, unknown> = {};
  if (params.title !== undefined) updates.title = params.title;
  if (params.description !== undefined) updates.description = params.description;
  if (params.assignee_id !== undefined) updates.assignee_id = params.assignee_id;
  if (params.due_date !== undefined) updates.due_date = params.due_date;
  if (params.archived !== undefined) updates.archived = params.archived;

  if (Object.keys(updates).length === 0) {
    return { success: true, message: "No changes to apply" };
  }

  // Assignment is racy across concurrent callers: two self-assign calls can
  // both read the same pre-update assignee_id and both proceed to write, so
  // the last writer silently wins. Gate the write on the assignee_id we just
  // read above, mirroring claim_next_step's read-then-conditionally-write
  // pattern (see claimNextStep in workflows.ts) — the precondition travels
  // in the SAME round trip as the write itself, so nothing can slip in
  // between a separate read and write.
  const guardingAssignee = params.assignee_id !== undefined;
  let write = ctx.supabase
    .from("board_tasks")
    .update(updates)
    .eq("id", params.task_id)
    .eq("idea_id", params.idea_id);

  if (guardingAssignee) {
    write =
      current.assignee_id === null
        ? write.is("assignee_id", null)
        : write.eq("assignee_id", current.assignee_id);
  }

  const { data: task, error } = await write.select("id, title").maybeSingle();

  if (error) throw new Error(`Failed to update task: ${error.message}`);
  if (!task) {
    if (guardingAssignee) {
      throw new Error(
        "This task was already assigned by someone else — refresh and try again."
      );
    }
    throw new Error(`Task not found: ${params.task_id}`);
  }

  // Log activity for each change
  if (params.title !== undefined && params.title !== current.title) {
    await logActivity(ctx, params.task_id, params.idea_id, "title_changed", {
      from: current.title,
      to: params.title,
    });
  }
  if (
    params.description !== undefined &&
    params.description !== current.description
  ) {
    await logActivity(ctx, params.task_id, params.idea_id, "description_changed");
  }
  if (params.assignee_id !== undefined && params.assignee_id !== current.assignee_id) {
    if (params.assignee_id) {
      await ensureCollaborator(ctx, params.idea_id, params.assignee_id);
      await logActivity(ctx, params.task_id, params.idea_id, "assigned", {
        assignee_id: params.assignee_id,
      });
      // NOTE: assignment deliberately does NOT stamp `working_started_at`.
      // Assigning a bot records WHO owns the card, not that work has started —
      // the old auto-stamp faked a live "working" spinner that Verify never
      // cleared (board cards 74699f20 / 61a127fb). The "actively working" signal
      // for a non-workflow task is now driven purely by the card sitting in the
      // In Progress column (set/cleared on move — see moveTask below).
    } else {
      await logActivity(ctx, params.task_id, params.idea_id, "unassigned", {
        assignee_id: current.assignee_id!,
      });
      // Clear working_started_at when unassigned — guarded the same way, so
      // a concurrent reassignment that raced in doesn't get its
      // working_started_at wiped out from under it.
      await ctx.supabase
        .from("board_tasks")
        .update({ working_started_at: null })
        .eq("id", params.task_id)
        .is("assignee_id", null);
    }
  }
  if (params.due_date !== undefined && params.due_date !== current.due_date) {
    if (params.due_date) {
      await logActivity(ctx, params.task_id, params.idea_id, "due_date_set", {
        due_date: params.due_date,
      });
    } else {
      await logActivity(ctx, params.task_id, params.idea_id, "due_date_removed");
    }
  }
  if (params.archived !== undefined && params.archived !== current.archived) {
    await logActivity(
      ctx,
      params.task_id,
      params.idea_id,
      params.archived ? "archived" : "unarchived"
    );
  }

  return { success: true, task };
}

export const moveTaskSchema = z.object({
  task_id: taskRefField("The task ID"),
  idea_id: z.string().uuid().describe("The idea ID"),
  column_id: z.string().uuid().optional().describe("Target column ID. Give this or column_name, not both."),
  column_name: z
    .string()
    .min(1)
    .optional()
    .describe('Target column by its name, e.g. "Verify" (case-insensitive). Give this or column_id, not both.'),
  position: z
    .enum(["top", "bottom"])
    .optional()
    .describe(
      'Place at the very "top" or "bottom" of the target column. Mutually exclusive with ' +
        "before_task_id/after_task_id. Defaults to \"bottom\" when none of position, " +
        "before_task_id or after_task_id is given."
    ),
  before_task_id: taskRefField()
    .optional()
    .describe(
      "Place immediately above this sibling task, which must already be in the target " +
        "column. Mutually exclusive with position and after_task_id."
    ),
  after_task_id: taskRefField()
    .optional()
    .describe(
      "Place immediately below this sibling task, which must already be in the target " +
        "column. Mutually exclusive with position and before_task_id."
    ),
  close_reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Only for closing a card early: a short reason for moving a card whose workflow steps have not all run " +
        "into Done (or into Verify before any step started). It is posted on the card as a comment. " +
        "Steps are left as they were. Do not pass it to skip steps you could simply run."
    ),
  work_token: workTokenSchema,
});

const OPEN_STEP_STATUSES = new Set(["pending", "in_progress", "awaiting_approval", "failed"]);

/** Open steps of the card's current run, and whether none has ever started. */
async function loadOpenSteps(ctx: McpContext, taskId: string) {
  const { data, error } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, run_id, title, status, step_order, position, created_at")
    .eq("task_id", taskId)
    .order("position");
  if (error) throw new Error(`Failed to read workflow steps: ${error.message}`);
  const all = (data ?? []) as Array<Record<string, unknown>>;
  const run = pickCurrentRunKey(all);
  const live = all.filter((s) => ((s.run_id as string | null) ?? null) === run);
  const open = live
    .filter((s) => OPEN_STEP_STATUSES.has(s.status as string))
    .map((s) => ({ title: s.title as string, status: s.status as string }));
  const neverStarted = live.length > 0 && live.every((s) => s.status === "pending");
  return { open, neverStarted };
}

const describeSteps = (open: Array<{ title: string; status: string }>) =>
  open.map((s) => `"${s.title}" (${s.status})`).join(", ");

/**
 * Reads every other task's position in a column (the task being moved
 * excluded) — the input `computeTopInsertPosition` / `computeBottomInsertPosition`
 * / `computeAdjacentInsertPosition` need to place a task relative to its
 * new siblings without the caller ever seeing (or guessing) a raw position number.
 */
async function getSiblingPositions(
  ctx: McpContext,
  columnId: string,
  ideaId: string,
  excludeTaskId: string
): Promise<number[]> {
  const { data, error } = await ctx.supabase
    .from("board_tasks")
    .select("position")
    .eq("column_id", columnId)
    .eq("idea_id", ideaId)
    .neq("id", excludeTaskId);

  if (error) throw new Error(`Failed to read column positions: ${error.message}`);
  return (data ?? []).map((r: { position: number }) => r.position);
}

/**
 * Rebalances every task position in a column back to clean, evenly-spaced
 * integers (preserving current order), writing the new values to Supabase.
 * Used to recover when `computeAdjacentInsertPosition` reports the gap
 * between two neighbors has been split so many times there's no integer
 * left (`PositionGapExhaustedError`) — repeated same-spot before/after
 * inserts narrow a gap geometrically (1500 -> 1250 -> 1125 -> ...) until a
 * fractional position would silently get rounded by Postgres's `integer`
 * column and collide with an existing sibling.
 *
 * Each write is guarded on the row's own previous position (mirrors the
 * `.eq("status", expected)` concurrency pattern used elsewhere in this repo)
 * so a concurrent edit to one task doesn't get silently clobbered — it's
 * simply skipped and the rebalance proceeds with the rest, since this is a
 * low-contention, single-column operation and worst case just means another
 * rebalance triggers again later.
 *
 * Returns the rebalanced positions so the caller can immediately resolve
 * the original insert against the fresh gaps.
 */
async function rebalanceColumn(
  ctx: McpContext,
  columnId: string,
  ideaId: string,
  excludeTaskId: string
): Promise<Map<string, number>> {
  const { data, error } = await ctx.supabase
    .from("board_tasks")
    .select("id, position")
    .eq("column_id", columnId)
    .eq("idea_id", ideaId)
    .neq("id", excludeTaskId)
    .order("position")
    .order("id");
  if (error) throw new Error(`Failed to read column for rebalance: ${error.message}`);

  const rows = (data ?? []) as Array<{ id: string; position: number }>;
  const rebalanced = rebalanceColumnPositions(rows.map((r) => r.id));

  await Promise.all(
    rows.map((row) => {
      const newPosition = rebalanced.get(row.id)!;
      if (newPosition === row.position) return Promise.resolve();
      return ctx.supabase
        .from("board_tasks")
        .update({ position: newPosition })
        .eq("id", row.id)
        .eq("idea_id", ideaId)
        .eq("position", row.position);
    })
  );

  return rebalanced;
}

/**
 * Resolves move_task's relative placement (top/bottom/before/after) into the
 * absolute gap-based `position` value the DB column actually stores. This is
 * the fix for the "position guessing" bug: callers used to pass small
 * absolute numbers (1, 0, 100) that landed wherever they happened to fall in
 * the internal POSITION_GAP-spaced numbering, not at the top of the column.
 */
type ResolvedMoveParams = z.infer<typeof moveTaskSchema> & { column_id: string };

async function resolveMovePosition(
  ctx: McpContext,
  params: ResolvedMoveParams
): Promise<number> {
  const placementCount = [params.position, params.before_task_id, params.after_task_id].filter(
    (v) => v !== undefined
  ).length;
  if (placementCount > 1) {
    throw new Error("Provide at most one of position, before_task_id, after_task_id.");
  }

  if (params.before_task_id || params.after_task_id) {
    const side: "before" | "after" = params.before_task_id ? "before" : "after";
    const siblingId = (params.before_task_id ?? params.after_task_id)!;

    const { data: sibling, error } = await ctx.supabase
      .from("board_tasks")
      .select("id, column_id, position")
      .eq("id", siblingId)
      .eq("idea_id", params.idea_id)
      .maybeSingle();
    if (error) throw new Error(`Failed to read sibling task: ${error.message}`);
    if (!sibling) throw new Error(`Sibling task not found: ${siblingId}`);
    if (sibling.column_id !== params.column_id) {
      throw new Error(
        `${side === "before" ? "before_task_id" : "after_task_id"} must reference a task already in the target column`
      );
    }

    const others = await getSiblingPositions(ctx, params.column_id, params.idea_id, params.task_id);
    try {
      return computeAdjacentInsertPosition(sibling.position, side, others);
    } catch (err) {
      if (!(err instanceof PositionGapExhaustedError)) throw err;

      // The gap on this side of the sibling is exhausted — rebalance the
      // column to clean, evenly-spaced integers and retry against the fresh
      // positions. The sibling's own position may have changed too, so
      // re-read it from the rebalanced map.
      const rebalanced = await rebalanceColumn(ctx, params.column_id, params.idea_id, params.task_id);
      const rebalancedSiblingPosition = rebalanced.get(siblingId);
      if (rebalancedSiblingPosition === undefined) {
        throw new Error(`Sibling task disappeared during rebalance: ${siblingId}`);
      }
      const rebalancedOthers = Array.from(rebalanced.entries())
        .filter(([id]) => id !== siblingId)
        .map(([, position]) => position);
      return computeAdjacentInsertPosition(rebalancedSiblingPosition, side, rebalancedOthers);
    }
  }

  const existing = await getSiblingPositions(ctx, params.column_id, params.idea_id, params.task_id);
  return params.position === "top" ? computeTopInsertPosition(existing) : computeBottomInsertPosition(existing);
}

/** Turns move_task's column_id / column_name pair into one column id. */
async function resolveMoveColumn(
  ctx: McpContext,
  params: z.infer<typeof moveTaskSchema>
): Promise<ResolvedMoveParams> {
  const hasId = Boolean(params.column_id);
  const hasName = Boolean(params.column_name);
  if (hasId === hasName) {
    throw new Error("Provide exactly one of column_id or column_name.");
  }
  if (params.column_id) return { ...params, column_id: params.column_id };

  const { data: columns, error } = await ctx.supabase
    .from("board_columns")
    .select("id, title")
    .eq("idea_id", params.idea_id);
  if (error) throw new Error(`Failed to look up columns: ${error.message}`);
  const rows = (columns ?? []) as Array<{ id: string; title: string }>;
  const wanted = params.column_name!.trim().toLowerCase();
  const matches = rows.filter((c) => c.title.trim().toLowerCase() === wanted);
  const names = rows.map((c) => c.title).join(", ");
  if (matches.length === 0) {
    throw new Error(`No column named "${params.column_name}" on this board. Columns: ${names}.`);
  }
  if (matches.length > 1) {
    throw new Error(`More than one column is named "${params.column_name}". Use column_id. Columns: ${names}.`);
  }
  return { ...params, column_id: matches[0].id };
}

export async function moveTask(ctx: McpContext, rawParams: z.infer<typeof moveTaskSchema>) {
  const params = await resolveMoveColumn(ctx, rawParams);
  const position = await resolveMovePosition(ctx, params);

  // Read the task's CURRENT column (not just the target one, which is fetched
  // below purely for the activity log / done-column check) so the write can
  // be gated on it — mirrors claim_next_step's read-then-conditionally-write
  // pattern, protecting against two concurrent moves of the same task.
  const { data: currentTask } = await ctx.supabase
    .from("board_tasks")
    .select("column_id")
    .eq("id", params.task_id)
    .eq("idea_id", params.idea_id)
    .single();

  if (!currentTask) throw new Error(`Task not found: ${params.task_id}`);

  // Get column details for activity log + done column check
  const { data: column } = await ctx.supabase
    .from("board_columns")
    .select("title, is_done_column")
    .eq("id", params.column_id)
    .single();

  // A non-workflow task counts as "actively being worked" only while it sits in
  // the In Progress column, so tie `working_started_at` to that column: stamp it
  // when a task genuinely enters In Progress, and clear it the moment it leaves
  // (to Verify, Done, or anywhere else). This is what stops a finished card from
  // spinning forever (board cards 74699f20 / 61a127fb). Only act on a real
  // column change — a reorder within the same column must not reset the timer.
  const taskUpdate: Record<string, unknown> = { column_id: params.column_id, position };
  const isColumnChange = currentTask.column_id !== params.column_id;

  // Workflow guard (agents only reach this tool; the website's own drag and
  // drop does not). Only a real column change is checked.
  let workflowReminder: string | undefined;
  let closedEarly: { open: Array<{ title: string; status: string }>; reason: string } | undefined;
  if (isColumnChange) {
    const isDone = column?.is_done_column === true;
    const isVerify = (column?.title ?? "").trim().toLowerCase() === "verify";
    const isInProgress = isInProgressColumnTitle(column?.title);
    if (isDone || isVerify || isInProgress) {
      const { open, neverStarted } = await loadOpenSteps(ctx, params.task_id);
      if (open.length > 0) {
        const mustBlock = isDone || (isVerify && neverStarted);
        if (mustBlock && !params.close_reason) {
          return {
            success: false,
            blocked: "workflow_open",
            open_steps: open,
            message:
              `Not moved: this card's workflow still has ${open.length} step(s) to run: ${describeSteps(open)}. ` +
              `Run them with claim_next_step(task_id), or ask the user. ` +
              `Only if the card really should close early (duplicate, stale, or the user agreed), ` +
              `call move_task again with close_reason set to a short reason; it is posted on the card.`,
          };
        }
        if (mustBlock && params.close_reason) {
          closedEarly = { open, reason: params.close_reason };
        } else if (isVerify || (isInProgress && neverStarted)) {
          workflowReminder =
            `${open.length} workflow step(s) are still to run: ${describeSteps(open)}. ` +
            `Continue with claim_next_step(task_id).`;
        }
      }
    }
  }

  if (isColumnChange) {
    if (isInProgressColumnTitle(column?.title)) {
      taskUpdate.working_started_at = new Date().toISOString();
    } else {
      taskUpdate.working_started_at = null;
    }
  }

  const { data: moved, error } = await ctx.supabase
    .from("board_tasks")
    .update(taskUpdate)
    .eq("id", params.task_id)
    .eq("idea_id", params.idea_id)
    .eq("column_id", currentTask.column_id)
    .select("id")
    .maybeSingle();

  if (error) throw new Error(`Failed to move task: ${error.message}`);
  if (!moved) {
    throw new Error(
      "This task was already moved by someone else — refresh and try again."
    );
  }

  await logActivity(ctx, params.task_id, params.idea_id, "moved", {
    to_column: column?.title ?? params.column_id,
    ...(closedEarly ? { open_steps: closedEarly.open, close_reason: closedEarly.reason } : {}),
  });

  const reply: Record<string, unknown> = { success: true, column: column?.title, position };
  if (workflowReminder) reply.workflow_reminder = workflowReminder;
  if (closedEarly) {
    logger.warn("move_task closed a card with unrun workflow steps", {
      taskId: params.task_id,
      openSteps: closedEarly.open.length,
    });
    try {
      await addTaskComment(ctx, {
        task_id: params.task_id,
        idea_id: params.idea_id,
        content:
          `Closed with ${closedEarly.open.length} workflow step(s) not run: ` +
          `${closedEarly.open.map((s) => s.title).join(", ")}. Reason: ${closedEarly.reason}`,
        work_token: params.work_token,
      });
    } catch (e) {
      // The move already happened; say the comment is missing instead of hiding it.
      reply.warning = `The card moved but the close-reason comment could not be posted: ${
        e instanceof Error ? e.message : String(e)
      }. Add it with add_task_comment.`;
    }
  }
  return reply;
}

export const deleteTaskSchema = z.object({
  task_id: taskRefField("The task ID"),
  idea_id: z.string().uuid().describe("The idea ID"),
});

export async function deleteTask(ctx: McpContext, params: z.infer<typeof deleteTaskSchema>) {
  const { error } = await ctx.supabase
    .from("board_tasks")
    .delete()
    .eq("id", params.task_id)
    .eq("idea_id", params.idea_id);

  if (error) throw new Error(`Failed to delete task: ${error.message}`);
  return { success: true };
}
