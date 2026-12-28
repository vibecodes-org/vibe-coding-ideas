import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { fetchBoardTaskRows, type BoardTaskPatchData } from "@/lib/board-refetch";
import { parseCardNumber } from "@/lib/card-number";
import { logger } from "@/lib/logger";
import type { BoardColumnWithTasks, BoardTaskWithAssignee } from "@/types";

interface Options {
  ideaId: string;
  /** The card a link asks for: a long id or a number on this board. */
  autoOpenTaskId: string | undefined;
  columns: BoardColumnWithTasks[];
  /** Null until the board has loaded its archived cards. */
  archivedTasks: BoardTaskWithAssignee[] | null;
  knownCoverPaths: () => Set<string>;
  /** Covers and suggestions that came with the one card fetched. */
  onFetched: (patch: BoardTaskPatchData, ids: string[]) => void;
  /** The linked card is live but the board does not have it yet. */
  onLiveCard: (taskId: string) => void;
  /** The link cannot be opened: the board should drop it. */
  onGone: () => void;
}

/**
 * Turns a card link into the card to open. Archived cards are not loaded with
 * the board, so the one asked for is fetched by itself (never the whole
 * archive) and handed back for the board to show in its column.
 */
export function useLinkedCard(options: Options) {
  const { ideaId, autoOpenTaskId, columns, archivedTasks } = options;
  const [linkedArchivedTask, setLinkedArchivedTask] = useState<BoardTaskWithAssignee | null>(null);
  // For a number link whose card is not on the board yet: which id it turned out to be.
  const [lookedUp, setLookedUp] = useState<{ link: string; id: string } | null>(null);

  const number = autoOpenTaskId ? parseCardNumber(autoOpenTaskId) : null;
  let resolvedAutoOpenTaskId: string | undefined;
  if (autoOpenTaskId) {
    resolvedAutoOpenTaskId =
      number === null
        ? autoOpenTaskId
        : (findCard(autoOpenTaskId, columns, archivedTasks, linkedArchivedTask)?.id ??
          (lookedUp?.link === autoOpenTaskId ? lookedUp.id : undefined));
  }

  const latest = useRef({ ...options, linkedArchivedTask });
  useEffect(() => {
    latest.current = { ...options, linkedArchivedTask };
  });

  // Resolves once per link: the board's own changes must not fetch it again.
  useEffect(() => {
    if (!autoOpenTaskId) return;
    const link = autoOpenTaskId;
    let stale = false;

    async function resolve() {
      const { columns, archivedTasks, linkedArchivedTask } = latest.current;
      const onBoard = findCard(link, columns, archivedTasks, linkedArchivedTask);
      if (onBoard) {
        if (onBoard.archived) setLinkedArchivedTask(onBoard);
        return;
      }

      const failed = () => {
        toast.error("Failed to open the linked card");
        latest.current.onGone();
      };
      const notThere = () => {
        const n = parseCardNumber(link);
        toast(n === null ? "That card is no longer on this board" : `No card #${n} on this board`);
        latest.current.onGone();
      };

      const supabase = createClient();
      let id = link;
      const n = parseCardNumber(link);
      if (n !== null) {
        const { data, error } = await supabase
          .from("board_tasks")
          .select("id")
          .eq("idea_id", ideaId)
          .eq("task_number", n)
          .maybeSingle();
        if (stale) return;
        if (error) {
          logger.warn("Linked card lookup failed", { ideaId, error: error.message });
          return failed();
        }
        if (!data) return notThere();
        id = data.id;
      }

      const patch = await fetchBoardTaskRows(supabase, ideaId, [id], latest.current.knownCoverPaths());
      if (stale) return;
      if (!patch) return failed();
      const card = patch.rows.find((r) => r.id === id);
      if (!card) return notThere();
      latest.current.onFetched(patch, [id]);
      setLookedUp({ link, id });
      if (card.archived) setLinkedArchivedTask(card);
      else latest.current.onLiveCard(id);
    }

    resolve().catch((err) => {
      if (stale) return;
      logger.warn("Linked card lookup threw", { ideaId, error: err instanceof Error ? err.message : String(err) });
      toast.error("Failed to open the linked card");
      latest.current.onGone();
    });
    return () => {
      stale = true;
    };
  }, [autoOpenTaskId, ideaId]);

  // Once a restored card is back among the board's own cards, drop the extra copy.
  const restoredAndShown =
    !!linkedArchivedTask &&
    !linkedArchivedTask.archived &&
    columns.some((col) => col.tasks.some((t) => t.id === linkedArchivedTask.id));
  if (restoredAndShown) setLinkedArchivedTask(null);

  return { resolvedAutoOpenTaskId, linkedArchivedTask, setLinkedArchivedTask };
}

/** The card a link means, among the cards already in hand. */
function findCard(
  link: string,
  columns: BoardColumnWithTasks[],
  archivedTasks: BoardTaskWithAssignee[] | null,
  linked: BoardTaskWithAssignee | null
): BoardTaskWithAssignee | undefined {
  const n = parseCardNumber(link);
  const matches = (t: BoardTaskWithAssignee) => (n === null ? t.id === link : t.task_number === n);
  for (const col of columns) {
    const hit = col.tasks.find(matches);
    if (hit) return hit;
  }
  return archivedTasks?.find(matches) ?? (linked && matches(linked) ? linked : undefined);
}
