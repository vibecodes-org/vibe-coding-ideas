import { z } from "zod";
import type { McpContext } from "../context";
import { fetchAllRows, chunkIds } from "../../../src/lib/db-helpers";
import { buildRecentBoards } from "../../../src/lib/recent-boards";
import { getWorkflowStatus } from "../../../src/lib/workflow-status";
import { workflowDisplayName } from "../../../src/lib/workflow-helpers";

/**
 * Data for the read-only board view shown inside Claude chat apps (show_board).
 *
 * Strictly read-only: it never creates columns (unlike get_board) and uses the
 * per-request client, so the database's own row rules apply on top of the
 * explicit "owner or collaborator" check below.
 */

export const CARDS_PER_COLUMN = 5;
const MAX_LABELS_PER_CARD = 3;
// Blank-safe: a blank env value must fall back to the real address.
function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "") || "https://vibecodes.co.uk";
}

export const showBoardSchema = z.object({
  idea_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "The idea ID of the board to show. Leave out to show the board with the most recent card activity among the user's own boards."
    ),
});

export type BoardViewWorkflowState =
  | "approval"
  | "active"
  | "stale"
  | "failed"
  | "complete"
  | "idle";

export interface BoardViewCard {
  number: number;
  title: string;
  labels: { name: string; color: string }[];
  more_labels: number;
  workflow: {
    state: BoardViewWorkflowState;
    /** Wording matches the website's card pill, e.g. "Plan needs approval". */
    label: string;
    done: number;
    total: number;
  } | null;
}

export interface BoardViewColumn {
  title: string;
  is_done_column: boolean;
  total: number;
  more: number;
  cards: BoardViewCard[];
}

export type BoardView =
  | {
      status: "ok";
      board: { idea_id: string; title: string; url: string };
      columns: BoardViewColumn[];
    }
  | { status: "not_yours"; message: string }
  | { status: "no_boards"; message: string };

export const NOT_YOURS_MESSAGE =
  "That board isn't one of yours. This view only shows boards you own or have been added to.";
export const NO_BOARDS_MESSAGE = "You don't have a board yet. Create an idea on VibeCodes to get one.";

interface TaskRow {
  id: string;
  task_number: number;
  title: string;
  column_id: string;
  position: number;
  workflow_step_total: number;
  workflow_step_completed: number;
  workflow_step_failed: number;
  workflow_step_awaiting_approval: number;
  workflow_step_in_progress: number;
  workflow_step_started_at: string | null;
  last_activity_at: string | null;
  workflow_active_step_title: string | null;
  workflow_active_agent_name: string | null;
  workflow_template_name: string | null;
}

const TASK_FIELDS =
  "id, task_number, title, column_id, position, workflow_step_total, workflow_step_completed, workflow_step_failed, workflow_step_awaiting_approval, workflow_step_in_progress, workflow_step_started_at, last_activity_at, workflow_active_step_title, workflow_active_agent_name, workflow_template_name";

interface IdeaRow {
  id: string;
  title: string;
  updated_at: string;
}

/** Is this idea one the user owns or collaborates on? Returns it, or null. */
async function findOwnIdea(ctx: McpContext, ideaId: string): Promise<IdeaRow | null> {
  const { data: idea, error } = await ctx.supabase
    .from("ideas")
    .select("id, title, updated_at, author_id")
    .eq("id", ideaId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load board: ${error.message}`);
  if (!idea) return null;
  if (idea.author_id !== ctx.userId) {
    const { data: collab, error: collabError } = await ctx.supabase
      .from("collaborators")
      .select("idea_id")
      .eq("idea_id", ideaId)
      .eq("user_id", ctx.userId)
      .maybeSingle();
    if (collabError) throw new Error(`Failed to check board access: ${collabError.message}`);
    if (!collab) return null;
  }
  return { id: idea.id, title: idea.title, updated_at: idea.updated_at };
}

/** The user's own board with the newest card activity: same rule as the board picker. */
async function findMostRecentOwnBoard(ctx: McpContext): Promise<IdeaRow | null> {
  const [owned, collabs] = await Promise.all([
    ctx.supabase
      .from("ideas")
      .select("id, title, updated_at")
      .eq("author_id", ctx.userId)
      .in("status", ["open", "in_progress"]),
    ctx.supabase.from("collaborators").select("idea_id").eq("user_id", ctx.userId),
  ]);
  if (owned.error) throw new Error(`Failed to load boards: ${owned.error.message}`);
  if (collabs.error) throw new Error(`Failed to load boards: ${collabs.error.message}`);

  const ideas = new Map<string, IdeaRow>();
  for (const i of owned.data ?? []) ideas.set(i.id, i);
  const extraIds = (collabs.data ?? []).map((c) => c.idea_id).filter((id) => !ideas.has(id));
  for (const ids of chunkIds(extraIds)) {
    const { data, error } = await ctx.supabase.from("ideas").select("id, title, updated_at").in("id", ids);
    if (error) throw new Error(`Failed to load boards: ${error.message}`);
    for (const i of data ?? []) ideas.set(i.id, i);
  }
  if (ideas.size === 0) return null;

  const ideaIds = [...ideas.keys()];
  const withColumns = new Set<string>();
  for (const ids of chunkIds(ideaIds)) {
    const { data, error } = await ctx.supabase.from("board_columns").select("idea_id").in("idea_id", ids);
    if (error) throw new Error(`Failed to load boards: ${error.message}`);
    for (const c of data ?? []) withColumns.add(c.idea_id);
  }
  const latest = new Map<string, string>();
  await Promise.all(
    [...withColumns].map(async (ideaId) => {
      const { data } = await ctx.supabase
        .from("board_tasks")
        .select("updated_at")
        .eq("idea_id", ideaId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data?.updated_at) latest.set(ideaId, data.updated_at);
    })
  );

  const ranked = buildRecentBoards(ideas.values(), withColumns, latest);
  const top = ranked[0];
  return top ? (ideas.get(top.ideaId) ?? null) : null;
}

function workflowLabel(
  status: NonNullable<ReturnType<typeof getWorkflowStatus>>,
  task: TaskRow
): string {
  switch (status.type) {
    case "active":
      return [status.title ?? "In progress", `working ${status.timeLabel}`.trim()].join(" · ");
    case "approval":
      return `${status.title ?? "Needs approval"} needs approval`;
    case "failed":
      return `${status.title ?? "Failed"} failed`;
    case "stale":
      return `${status.title ?? "Stale"} stale · ${status.timeLabel}`;
    case "complete":
      return "Complete";
    case "idle":
      return workflowDisplayName(task.workflow_template_name);
  }
}

export async function getBoardView(
  ctx: McpContext,
  params: z.infer<typeof showBoardSchema>,
  now: number = Date.now()
): Promise<BoardView> {
  const idea = params.idea_id ? await findOwnIdea(ctx, params.idea_id) : await findMostRecentOwnBoard(ctx);
  if (!idea) {
    return params.idea_id
      ? { status: "not_yours", message: NOT_YOURS_MESSAGE }
      : { status: "no_boards", message: NO_BOARDS_MESSAGE };
  }

  const { data: columns, error: colError } = await ctx.supabase
    .from("board_columns")
    .select("id, title, position, is_done_column")
    .eq("idea_id", idea.id)
    .order("position", { ascending: true });
  if (colError) throw new Error(`Failed to load columns: ${colError.message}`);

  const { data: tasks, error: taskError } = await fetchAllRows<TaskRow>((from, to) =>
    ctx.supabase
      .from("board_tasks")
      .select(TASK_FIELDS)
      .eq("idea_id", idea.id)
      .eq("archived", false)
      .order("position", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<{ data: TaskRow[] | null; error: { message: string } | null }>
  );
  if (taskError) throw new Error(`Failed to load cards: ${taskError.message}`);

  const byColumn = new Map<string, TaskRow[]>();
  for (const t of tasks ?? []) {
    const list = byColumn.get(t.column_id);
    if (list) list.push(t);
    else byColumn.set(t.column_id, [t]);
  }

  // Labels only for the cards that will be shown (a handful), not the whole board.
  const shown = (columns ?? []).flatMap((c) => (byColumn.get(c.id) ?? []).slice(0, CARDS_PER_COLUMN));
  const labelsByTask = new Map<string, { name: string; color: string }[]>();
  if (shown.length > 0) {
    const { data: labelRows, error: labelError } = await ctx.supabase
      .from("board_labels")
      .select("id, name, color")
      .eq("idea_id", idea.id);
    if (labelError) throw new Error(`Failed to load labels: ${labelError.message}`);
    const labelById = new Map((labelRows ?? []).map((l) => [l.id, { name: l.name, color: l.color }]));
    for (const ids of chunkIds(shown.map((t) => t.id))) {
      const { data: links, error: linkError } = await ctx.supabase
        .from("board_task_labels")
        .select("task_id, label_id")
        .in("task_id", ids);
      if (linkError) throw new Error(`Failed to load labels: ${linkError.message}`);
      for (const link of links ?? []) {
        const label = labelById.get(link.label_id);
        if (!label) continue;
        const list = labelsByTask.get(link.task_id);
        if (list) list.push(label);
        else labelsByTask.set(link.task_id, [label]);
      }
    }
  }

  const viewColumns: BoardViewColumn[] = (columns ?? []).map((col) => {
    const all = byColumn.get(col.id) ?? [];
    const cards = all.slice(0, CARDS_PER_COLUMN).map((t): BoardViewCard => {
      const labels = labelsByTask.get(t.id) ?? [];
      const status = getWorkflowStatus(t, now);
      return {
        number: t.task_number,
        title: t.title,
        labels: labels.slice(0, MAX_LABELS_PER_CARD),
        more_labels: Math.max(0, labels.length - MAX_LABELS_PER_CARD),
        workflow: status
          ? {
              state: status.type,
              label: workflowLabel(status, t),
              done: t.workflow_step_completed,
              total: t.workflow_step_total,
            }
          : null,
      };
    });
    return {
      title: col.title,
      is_done_column: col.is_done_column,
      total: all.length,
      more: all.length - cards.length,
      cards,
    };
  });

  return {
    status: "ok",
    board: { idea_id: idea.id, title: idea.title, url: `${siteUrl()}/ideas/${idea.id}/board` },
    columns: viewColumns,
  };
}

/** Short plain-text summary, for hosts that can't draw the view (Claude Code) and for Claude to read aloud. */
export function summariseBoardView(view: BoardView): string {
  if (view.status !== "ok") return view.message;
  const lines = [`Board "${view.board.title}":`];
  for (const col of view.columns) {
    lines.push(`- ${col.title}${col.is_done_column ? " (done)" : ""}: ${col.total} card${col.total === 1 ? "" : "s"}`);
    for (const card of col.cards) {
      const wf = card.workflow ? ` [${card.workflow.label} ${card.workflow.done}/${card.workflow.total}]` : "";
      lines.push(`    #${card.number} ${card.title}${wf}`);
    }
    if (col.more > 0) lines.push(`    +${col.more} more`);
  }
  return lines.join("\n");
}
