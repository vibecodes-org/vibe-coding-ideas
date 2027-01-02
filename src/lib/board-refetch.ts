import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type {
  BoardColumn,
  BoardColumnWithTasks,
  BoardTask,
  BoardTaskWithAssignee,
  BoardLabel,
  BoardSuggestionIndicator,
  User,
  WorkflowSuggestion,
} from "@/types";
import { WORKFLOW_AI_ADJUDICATION_TIMEOUT_MS } from "@/lib/workflow-suggestion-constants";
import { logger } from "@/lib/logger";
import { chunkIds, fetchAllRows } from "@/lib/db-helpers";

// Raw row shapes as returned by the Supabase queries below — same loose typing
// (cast at composition time) the board page RSC already uses for these joins.
type RawTaskRow = BoardTask & { assignee: unknown };
type RawTaskLabelRow = { task_id: string; label: unknown };
type RawSuggestionRow = {
  task_id: string;
  source: WorkflowSuggestion["source"];
  reason: string | null;
  adjudication_started_at: string | null;
};

/**
 * Assemble columns-with-tasks exactly as the board page RSC does: attach the
 * resolved assignee and per-task labels (via board_task_labels) onto each raw
 * board_tasks row, then bucket rows into their board_columns parent.
 *
 * workflow_step_total/completed/in_progress/failed/awaiting_approval are
 * denormalized columns on board_tasks itself (see database.ts), so they ride
 * along on `rawTasks` with no separate task_workflow_steps query needed.
 *
 * Pure/no I/O — shared by the board page (initial SSR render) and
 * `fetchBoardRefreshData` (client-side realtime refetch) so the two paths
 * cannot drift apart.
 */
export function composeBoardColumns(
  rawColumns: BoardColumn[],
  allRawTasks: RawTaskRow[],
  taskLabelRows: RawTaskLabelRow[] | null
): BoardColumnWithTasks[] {
  const tasks = composeTaskRows(allRawTasks, taskLabelRows);
  return rawColumns.map((col) => ({
    ...col,
    tasks: tasks.filter((t) => t.column_id === col.id),
  }));
}

/**
 * Flat version of the task half of `composeBoardColumns`: de-duplicates paged
 * rows (keeping the first copy of each id) and attaches assignee and labels.
 * Order of the input rows is kept.
 */
export function composeTaskRows(
  allRawTasks: RawTaskRow[],
  taskLabelRows: RawTaskLabelRow[] | null
): BoardTaskWithAssignee[] {
  // Paged loads read the table in several requests, so a card moved between two
  // requests could appear in both pages. Keep the first copy of each id.
  const seenTaskIds = new Set<string>();
  const rawTasks = allRawTasks.filter((t) => {
    if (seenTaskIds.has(t.id)) return false;
    seenTaskIds.add(t.id);
    return true;
  });
  const taskLabelsMap: Record<string, BoardLabel[]> = {};
  if (taskLabelRows) {
    for (const row of taskLabelRows) {
      if (!row.label) continue;
      const label = row.label as unknown as BoardLabel;
      if (!taskLabelsMap[row.task_id]) {
        taskLabelsMap[row.task_id] = [];
      }
      taskLabelsMap[row.task_id].push(label);
    }
  }
  return rawTasks.map((t) => ({
    ...t,
    assignee: (t.assignee as unknown as User) ?? null,
    labels: taskLabelsMap[t.id] ?? [],
  })) as BoardTaskWithAssignee[];
}

/**
 * Fetch `board_task_labels` rows for a bounded set of `label_id`s, chunked to
 * stay under the `.in()` URL-length limit (`chunkIds`, `IN_FILTER_CHUNK_SIZE`).
 *
 * Replaces the old `board_tasks!inner(idea_id)` join-through-tasks shape,
 * which forced Postgres to evaluate `board_task_labels`'s RLS `EXISTS` policy
 * (a correlated subquery calling the VOLATILE `is_idea_team_member()`)
 * against every row of the whole platform-wide table before the app's own
 * `idea_id` filter could narrow anything — 71x slower in production than the
 * `.in("task_id", …)` form it replaced. Filtering by `label_id` up front lets
 * the planner narrow first, cutting the RLS subplan's row count from
 * "every row in the table" down to "rows matching these labels".
 *
 * Correct without the idea_id join: every `board_labels` row belongs to
 * exactly one idea (`UNIQUE (idea_id, lower(name))`), so `label_id IN (this
 * board's — or these boards' — label ids)` scopes exactly as tightly as the
 * join did. Chunked (not a single `.in()`) because the dashboard's
 * multi-idea caller unions labels across every idea a user owns or
 * collaborates on, which is not bounded the way a single board's label count
 * is.
 */
export async function fetchTaskLabelsByLabelIds(
  supabase: SupabaseClient<Database>,
  labelIds: readonly string[]
): Promise<{ data: RawTaskLabelRow[] | null; error: { message: string } | null }> {
  if (labelIds.length === 0) return { data: [], error: null };

  const results = await Promise.all(
    chunkIds(labelIds).map((chunk) =>
      // Paged: one chunk of labels can own more than 1,000 task links, and an
      // unpaged select stops at 1,000 rows with no error. Total order (id) keeps
      // pages from repeating or skipping rows.
      fetchAllRows<RawTaskLabelRow>((from, to) =>
        supabase
          .from("board_task_labels")
          .select("task_id, label:board_labels!board_task_labels_label_id_fkey(*)")
          .in("label_id", chunk)
          .order("id")
          .range(from, to)
      )
    )
  );

  const firstError = results.find((r) => r.error)?.error;
  if (firstError) return { data: null, error: { message: firstError.message } };

  return { data: results.flatMap((r) => (r.data ?? []) as RawTaskLabelRow[]), error: null };
}

/**
 * Reduce Supabase Storage `createSignedUrls` results to a path→URL map, mirroring
 * the board page RSC's cover-image composition exactly. Skips entries the storage
 * API couldn't sign (each entry carries its own `error`, leaving `signedUrl`/`path`
 * unusable). Pure/no I/O so it can be unit-tested in isolation.
 */
export function composeCoverImageUrls(
  signedUrls: { path: string | null; signedUrl: string }[] | null
): Record<string, string> {
  const map: Record<string, string> = {};
  if (!signedUrls) return map;
  for (const entry of signedUrls) {
    if (entry.signedUrl && entry.path) map[entry.path] = entry.signedUrl;
  }
  return map;
}

/**
 * Reduce open workflow_suggestions rows to one indicator per task (first open
 * suggestion wins) — mirrors the board page RSC's composition exactly.
 */
export function composeSuggestionsByTask(
  suggestionRows: RawSuggestionRow[] | null,
  now: number
): Record<string, BoardSuggestionIndicator> {
  const suggestionsByTask: Record<string, BoardSuggestionIndicator> = {};
  if (suggestionRows) {
    for (const row of suggestionRows) {
      // One indicator per task — first open suggestion wins.
      if (suggestionsByTask[row.task_id]) continue;
      const adjudicating =
        !row.reason &&
        !!row.adjudication_started_at &&
        now - new Date(row.adjudication_started_at).getTime() < WORKFLOW_AI_ADJUDICATION_TIMEOUT_MS;
      suggestionsByTask[row.task_id] = { source: row.source, adjudicating };
    }
  }
  return suggestionsByTask;
}

/**
 * A short text that differs when anything a card shows has changed. KanbanBoard swaps its
 * cards for freshly fetched ones only when this differs.
 *
 * workflow_active_step_title and workflow_active_agent_name are left out on purpose: they are
 * rewritten on every step change, which the counts already show, and the card reads them off
 * the task, so they arrive with the next swap.
 */
export function boardContentKey(columns: BoardColumnWithTasks[]): string {
  return JSON.stringify(
    columns.map((c) => [
      c.id,
      c.position,
      c.is_done_column,
      c.tasks.map((t) => [
        t.id,
        t.labels.map((l) => l.id).sort(),
        t.due_date,
        t.workflow_step_total,
        t.workflow_step_completed,
        t.workflow_step_in_progress,
        t.workflow_step_failed,
        t.workflow_step_awaiting_approval,
        t.assignee_id,
        t.title,
        t.description,
        t.archived,
        t.attachment_count,
        t.comment_count,
        t.cover_image_path,
        // "working" and "stale" are worked out from these three times.
        t.last_activity_at,
        t.workflow_step_started_at,
        t.working_started_at,
      ]),
    ])
  );
}

export interface BoardRefreshData {
  columns: BoardColumnWithTasks[];
  suggestionsByTask: Record<string, BoardSuggestionIndicator>;
  /** The board's label definitions (master list backing the label picker/filter). */
  boardLabels: BoardLabel[];
  /** Cover-image signed URLs for covers not already known to the caller, keyed by storage path. */
  coverImageUrls: Record<string, string>;
  /** How many archived cards the board has (count only; the cards are not loaded). */
  archivedCount: number;
}

/** Cover addresses last for a day, so one signing serves a long session. */
export const COVER_URL_TTL_SECONDS = 86_400;

/**
 * Re-mint cover-image signed URLs for the tasks we just fetched, exactly as the
 * board page RSC does (single batched `createSignedUrls`, 1h TTL). Rare on the
 * hot path — most boards have no cover images, so the storage call is skipped
 * entirely. A signing failure degrades to an empty map (callers merge additively,
 * so covers just aren't refreshed this cycle) rather than failing the refetch.
 */
async function fetchCoverImageUrls(
  supabase: SupabaseClient<Database>,
  rawTasks: ReadonlyArray<{ cover_image_path: string | null }>,
  knownCoverPaths?: ReadonlySet<string>
): Promise<Record<string, string>> {
  // Covers the caller already holds an address for are not signed again: a new
  // address each time would make the browser download the picture again.
  const coverPaths = [
    ...new Set(
      rawTasks
        .map((t) => t.cover_image_path)
        .filter((p): p is string => !!p && !knownCoverPaths?.has(p))
    ),
  ];
  if (coverPaths.length === 0) return {};
  try {
    const { data: signedUrls, error } = await supabase.storage
      .from("task-attachments")
      .createSignedUrls(coverPaths, COVER_URL_TTL_SECONDS);
    if (error) {
      logger.warn("Board refetch cover-URL signing failed", { error: error.message });
      return {};
    }
    return composeCoverImageUrls(signedUrls);
  } catch (err) {
    logger.warn("Board refetch cover-URL signing threw", { error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}

/**
 * Client-side refetch of the LIVE board tables (cards that are NOT archived;
 * archived cards load on demand via `fetchArchivedTasks`, only their count
 * comes back here) that BoardRealtime subscribes
 * to and that feed KanbanBoard's server-merge machinery: board_columns,
 * board_tasks (+ assignee/labels join, workflow_step_* counts), open
 * workflow_suggestions, the board's label definitions (board_labels), and
 * cover-image signed URLs for the current tasks.
 *
 * Deliberately scoped down from a full page reload: team members, agents, and
 * profile/AI-access are NOT refetched here — they stay whatever the board
 * mounted with (they don't change under normal board use). Everything that DOES
 * churn while a board is open (including agents creating labels over MCP, which
 * is why board_labels is now included) gets a router.refresh()-free path.
 *
 * Returns null (after logging a warning) on any query failure so callers can
 * skip the merge and keep showing the last-known-good board instead of
 * crashing or blanking it out.
 */
export async function fetchBoardRefreshData(
  supabase: SupabaseClient<Database>,
  ideaId: string,
  knownCoverPaths?: ReadonlySet<string>
): Promise<BoardRefreshData | null> {
  try {
    const [
      { data: rawColumns, error: columnsError },
      { data: rawTasks, error: tasksError },
      // Master label list backing the picker/filter — same order() as the RSC page
      // so the two paths can't drift. Fetched in this batch (not after) because
      // the task-labels query below needs its ids up front.
      { data: rawBoardLabels, error: boardLabelsError },
      { data: suggestionRows, error: suggestionsError },
      archivedCount,
    ] = await Promise.all([
      supabase.from("board_columns").select("*").eq("idea_id", ideaId).order("position", { ascending: true }),
      // Assignee join column-scoped to what board-task-card.tsx / task-detail-dialog.tsx
      // render — must mirror the board page RSC's select() above exactly (see file header).
      // Paged (fetchAllRows): a board past 1,000 cards (archived included) silently lost the rest.
      fetchAllRows<RawTaskRow>((from, to) =>
        supabase
          .from("board_tasks")
          .select("*, assignee:users!board_tasks_assignee_id_fkey(id, full_name, email, avatar_url, is_bot)")
          .eq("idea_id", ideaId)
          .eq("archived", false)
          .order("position", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      ),
      supabase.from("board_labels").select("*").eq("idea_id", ideaId).order("created_at", { ascending: true }),
      supabase
        .from("workflow_suggestions")
        .select("task_id, source, reason, adjudication_started_at")
        .eq("idea_id", ideaId)
        .eq("status", "suggested"),
      fetchArchivedCount(supabase, ideaId),
    ]);

    const batchError = columnsError ?? tasksError ?? boardLabelsError ?? suggestionsError;
    if (batchError) {
      logger.warn("Board refetch query failed", { ideaId, error: batchError.message });
      return null;
    }

    // Depends on rawBoardLabels resolving first — see fetchTaskLabelsByLabelIds
    // for why label_id (not the old board_tasks!inner(idea_id) join) is the
    // filter, and why this can't just join into the Promise.all above.
    const boardLabelIds = (rawBoardLabels ?? []).map((l) => l.id);
    const { data: taskLabelRows, error: labelsError } = await fetchTaskLabelsByLabelIds(supabase, boardLabelIds);
    if (labelsError) {
      logger.warn("Board refetch query failed", { ideaId, error: labelsError.message });
      return null;
    }

    const typedTasks = (rawTasks ?? []) as RawTaskRow[];
    const coverImageUrls = await fetchCoverImageUrls(supabase, typedTasks, knownCoverPaths);

    return {
      columns: composeBoardColumns(rawColumns ?? [], typedTasks, taskLabelRows as RawTaskLabelRow[] | null),
      suggestionsByTask: composeSuggestionsByTask(suggestionRows as RawSuggestionRow[] | null, Date.now()),
      boardLabels: (rawBoardLabels ?? []) as BoardLabel[],
      coverImageUrls,
      archivedCount: archivedCount ?? 0,
    };
  } catch (err) {
    logger.warn("Board refetch threw", { ideaId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * Count the board's archived cards without loading them (head request: no rows
 * come back, only the number). Null on failure so callers keep their last count.
 */
export async function fetchArchivedCount(
  supabase: SupabaseClient<Database>,
  ideaId: string
): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from("board_tasks")
      .select("id", { count: "exact", head: true })
      .eq("idea_id", ideaId)
      .eq("archived", true);
    if (error) {
      logger.warn("Board archived-count query failed", { ideaId, error: error.message });
      return null;
    }
    return count ?? 0;
  } catch (err) {
    logger.warn("Board archived-count threw", { ideaId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * Load the board's archived cards (same select and ordering as the live load).
 * Called only when the user asks to see archived cards (Show archived, or a
 * search). Returns null after logging on failure.
 */
export async function fetchArchivedTasks(
  supabase: SupabaseClient<Database>,
  ideaId: string,
  labelIds: readonly string[]
): Promise<BoardTaskWithAssignee[] | null> {
  try {
    const [{ data: rawTasks, error: tasksError }, { data: taskLabelRows, error: labelsError }] = await Promise.all([
      fetchAllRows<RawTaskRow>((from, to) =>
        supabase
          .from("board_tasks")
          .select("*, assignee:users!board_tasks_assignee_id_fkey(id, full_name, email, avatar_url, is_bot)")
          .eq("idea_id", ideaId)
          .eq("archived", true)
          .order("position", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchTaskLabelsByLabelIds(supabase, labelIds),
    ]);
    const error = tasksError ?? labelsError;
    if (error) {
      logger.warn("Board archived-cards query failed", { ideaId, error: error.message });
      return null;
    }
    return composeTaskRows((rawTasks ?? []) as RawTaskRow[], taskLabelRows as RawTaskLabelRow[] | null);
  } catch (err) {
    logger.warn("Board archived-cards threw", { ideaId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Most card ids refetched one by one; past this a full reload is cheaper. */
export const MAX_PER_CARD_REFETCH = 50;

export interface BoardTaskPatchData {
  /** Current rows for the requested cards (archived ones included; check `archived`). */
  rows: BoardTaskWithAssignee[];
  /** Requested ids the database did not return (deleted, or moved to another board). */
  missingIds: string[];
  /** Open-suggestion indicators for the requested cards only. */
  suggestionsByTask: Record<string, BoardSuggestionIndicator>;
  /** Addresses for covers the caller did not already hold. */
  coverImageUrls: Record<string, string>;
  archivedCount: number | null;
}

/**
 * Fetch only the named cards (plus their labels and open suggestions) instead
 * of the whole board. `taskIds` must be at most MAX_PER_CARD_REFETCH long.
 * Returns null after logging on failure.
 */
export async function fetchBoardTaskRows(
  supabase: SupabaseClient<Database>,
  ideaId: string,
  taskIds: readonly string[],
  knownCoverPaths?: ReadonlySet<string>
): Promise<BoardTaskPatchData | null> {
  if (taskIds.length === 0) {
    return { rows: [], missingIds: [], suggestionsByTask: {}, coverImageUrls: {}, archivedCount: null };
  }
  try {
    const ids = [...taskIds];
    const [
      { data: rawTasks, error: tasksError },
      { data: taskLabelRows, error: labelsError },
      { data: suggestionRows, error: suggestionsError },
      archivedCount,
    ] = await Promise.all([
      supabase
        .from("board_tasks")
        .select("*, assignee:users!board_tasks_assignee_id_fkey(id, full_name, email, avatar_url, is_bot)")
        .eq("idea_id", ideaId)
        .in("id", ids),
      supabase
        .from("board_task_labels")
        .select("task_id, label:board_labels!board_task_labels_label_id_fkey(*)")
        .in("task_id", ids),
      supabase
        .from("workflow_suggestions")
        .select("task_id, source, reason, adjudication_started_at")
        .eq("idea_id", ideaId)
        .in("task_id", ids)
        .eq("status", "suggested"),
      fetchArchivedCount(supabase, ideaId),
    ]);
    const error = tasksError ?? labelsError ?? suggestionsError;
    if (error) {
      logger.warn("Board card refetch query failed", { ideaId, error: error.message });
      return null;
    }
    const typedTasks = (rawTasks ?? []) as RawTaskRow[];
    const rows = composeTaskRows(typedTasks, taskLabelRows as RawTaskLabelRow[] | null);
    const found = new Set(rows.map((r) => r.id));
    return {
      rows,
      missingIds: ids.filter((id) => !found.has(id)),
      suggestionsByTask: composeSuggestionsByTask(suggestionRows as RawSuggestionRow[] | null, Date.now()),
      coverImageUrls: await fetchCoverImageUrls(supabase, typedTasks, knownCoverPaths),
      archivedCount,
    };
  } catch (err) {
    logger.warn("Board card refetch threw", { ideaId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

function byPositionThenId(a: { position: number; id: string }, b: { position: number; id: string }): number {
  return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Apply a per-card refetch to the live columns. Every touched card is removed
 * first; live (not archived) rows are then put back in their column in
 * position-then-id order. Archived and missing cards simply leave the live set.
 * Columns the change does not touch keep their object reference.
 */
export function patchBoardColumns(
  columns: BoardColumnWithTasks[],
  rows: readonly BoardTaskWithAssignee[],
  missingIds: readonly string[]
): BoardColumnWithTasks[] {
  const touched = new Set<string>([...missingIds, ...rows.map((r) => r.id)]);
  const liveByColumn = new Map<string, BoardTaskWithAssignee[]>();
  for (const r of rows) {
    if (r.archived) continue;
    const list = liveByColumn.get(r.column_id) ?? [];
    list.push(r);
    liveByColumn.set(r.column_id, list);
  }
  return columns.map((col) => {
    const incoming = liveByColumn.get(col.id) ?? [];
    const hasTouched = col.tasks.some((t) => touched.has(t.id));
    if (!hasTouched && incoming.length === 0) return col;
    const kept = col.tasks.filter((t) => !touched.has(t.id));
    return { ...col, tasks: [...kept, ...incoming].sort(byPositionThenId) };
  });
}

/**
 * Apply a per-card refetch to the loaded archived cards: archived rows are
 * added or replaced; cards that came back unarchived, or went missing, leave.
 */
export function patchArchivedTasks(
  archived: readonly BoardTaskWithAssignee[],
  rows: readonly BoardTaskWithAssignee[],
  missingIds: readonly string[]
): BoardTaskWithAssignee[] {
  const touched = new Set<string>([...missingIds, ...rows.map((r) => r.id)]);
  const kept = archived.filter((t) => !touched.has(t.id));
  return [...kept, ...rows.filter((r) => r.archived)].sort(byPositionThenId);
}

/**
 * Show loaded archived cards inside their columns (cards already in a column,
 * for example one just archived locally, win). Columns with nothing to add keep
 * their reference.
 */
export function mergeArchivedIntoColumns(
  columns: BoardColumnWithTasks[],
  archived: readonly BoardTaskWithAssignee[] | null
): BoardColumnWithTasks[] {
  if (!archived || archived.length === 0) return columns;
  const present = new Set(columns.flatMap((c) => c.tasks.map((t) => t.id)));
  return columns.map((col) => {
    const extra = archived.filter((t) => t.column_id === col.id && !present.has(t.id));
    return extra.length === 0 ? col : { ...col, tasks: [...col.tasks, ...extra].sort(byPositionThenId) };
  });
}

/** Merge new suggestion indicators for refetched cards over the existing map. */
export function mergeSuggestionsForTasks(
  prev: Record<string, BoardSuggestionIndicator>,
  fetchedIds: readonly string[],
  fresh: Record<string, BoardSuggestionIndicator>
): Record<string, BoardSuggestionIndicator> {
  const next = { ...prev };
  for (const id of fetchedIds) delete next[id];
  return { ...next, ...fresh };
}
