"use client";

import { useHiddenLinkedTaskNotice } from "./use-hidden-linked-task-notice";
import { useLinkedCard } from "./use-linked-card";
import { useState, useCallback, useMemo, useRef, useEffect, createContext, type RefObject } from "react";
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  pointerWithin,
  closestCenter,
  MouseSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
  type DragOverEvent,
  type CollisionDetection,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { useSearchParams, useRouter } from "next/navigation";
import { ApplyKitDialog } from "@/components/kits/apply-kit-dialog";
import { BotRolesProvider } from "@/components/bot-roles-context";
import { BoardLaunchProvider } from "./board-launch-context";
import type { RecordedProjectPath } from "@/lib/launch-claude-code";
import { BoardColumn } from "./board-column";
import { AddColumnButton } from "./add-column-button";
import { BoardHorizontalScrollbar } from "./board-horizontal-scrollbar";
import { boardArrowScrollDelta, ARROW_KEY_OWNER_SELECTOR } from "@/lib/board-keyboard-scroll";
import { BoardToolbar } from "./board-toolbar";
import { BoardEmptyStateContent, BoardEmptyStateReadOnly } from "./board-empty-state";
import { PlaceholderColumns } from "./placeholder-columns";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SetupCompletenessBanner } from "@/components/board/setup-completeness-banner";
import { useKitSummary } from "@/lib/kit-summary-store";
import { UnmeasuredCostBanner } from "@/components/board/unmeasured-cost-banner";
import { StarterTasksStrip } from "@/components/board/starter-tasks-strip";
import { effectiveStarterStatus, shouldShowEmptyBoardPrompt, type StarterRun, type StarterRunStatus } from "@/lib/starter-tasks";
import type { UnmeasuredAlert } from "@/lib/step-cost/unmeasured-alert";
import type { IdeaHealth } from "@/lib/idea-health";
import { BoardOpsContext, type BoardOptimisticOps } from "./board-context";
import { Loader2 } from "lucide-react";
import { toastActionError } from "@/lib/stale-version";
import { moveBoardTask, reorderBoardColumns } from "@/actions/board";
import { mergeTrustedState, TRUST_WINDOW_MS, type TrustedTaskState } from "./trusted-state";
import { markLocalBoardMutation } from "./local-mutation-signal";
import { registerBoardRefresh, refreshBoard } from "./board-refresh-registry";
import {
  fetchBoardRefreshData,
  fetchBoardTaskRows,
  fetchArchivedTasks,
  patchBoardColumns,
  patchArchivedTasks,
  mergeArchivedIntoColumns,
  mergeSuggestionsForTasks,
  MAX_PER_CARD_REFETCH,
  COVER_URL_TTL_SECONDS,
} from "@/lib/board-refetch";
import { resolveCoverUrls } from "@/lib/signed-url-cache";
import { createClient } from "@/lib/supabase/client";
import { replaceAddress } from "@/lib/page-address";
import { POSITION_GAP } from "@/lib/constants";
import { getDueDateStatus } from "@/lib/utils";
import { matchesBoardSearch } from "@/lib/card-number";
import type {
  BoardColumnWithTasks,
  BoardTaskWithAssignee,
  BoardColumn as BoardColumnType,
  BoardLabel,
  User,
  BotProfile,
  BoardSuggestionIndicator,
} from "@/types";
import { resolveDragOver, type ColumnHop } from "./drag-column-hop";

// Context for auto-open state — bypasses memo chain so task cards can react to URL navigation
export const TaskAutoOpenContext = createContext<{
  autoOpenTaskId: string | undefined;
  autoOpenStepId: string | undefined;
  onAutoOpenConsumed: () => void;
  onStepAutoOpened: () => void;
}>({
  autoOpenTaskId: undefined,
  autoOpenStepId: undefined,
  onAutoOpenConsumed: () => {},
  onStepAutoOpened: () => {},
});

// Custom collision detection: pointerWithin finds the column, closestCenter bridges gaps
const multiContainerCollision: CollisionDetection = (args) => {
  // First check if pointer is within any droppable (columns/tasks)
  const pointerCollisions = pointerWithin(args);
  if (pointerCollisions.length > 0) {
    return pointerCollisions;
  }
  // Fallback to closestCenter for gap zones between columns, fast moves, and keyboard nav
  const closest = closestCenter(args);
  // When in a gap, closestCenter may return a column — prefer column droppables
  // to avoid snapping to far-away tasks
  if (closest.length > 0) {
    const containerMap = new Map(args.droppableContainers.map((c) => [c.id, c]));
    const columnHits = closest.filter((c) => {
      const data = containerMap.get(c.id)?.data?.current;
      return data?.type === "column";
    });
    return columnHits.length > 0 ? columnHits : closest;
  }
  return closest;
};

const layoutMeasuring = {
  droppable: { strategy: MeasuringStrategy.Always },
};

// Overlay content — intentionally NOT wrapped in React.memo because DragOverlay's
// portal mounts lazily on first drag. React.memo can prevent the overlay from
// rendering the task on the initial mount when the portal and setActiveTask batch together.
function OverlayContent({
  activeTask,
  activeColumn,
  targetColumnName,
}: {
  activeTask: BoardTaskWithAssignee | null;
  activeColumn: BoardColumnWithTasks | null;
  targetColumnName?: string | null;
}) {
  if (activeTask) {
    return (
      <div className="w-[280px] rounded-md border border-primary bg-background p-3 shadow-lg">
        <p className="text-sm font-medium line-clamp-2">{activeTask.title}</p>
        {targetColumnName && (
          <p className="mt-1 text-xs text-primary">
            → {targetColumnName}
          </p>
        )}
      </div>
    );
  }
  if (activeColumn) {
    return (
      <div className="w-[280px] rounded-lg border border-primary bg-muted/50 p-3 shadow-lg opacity-80">
        <p className="text-sm font-semibold">{activeColumn.title}</p>
        <p className="text-xs text-muted-foreground">
          {activeColumn.tasks.filter((t) => !t.archived).length} tasks
        </p>
      </div>
    );
  }
  return null;
}

interface KanbanBoardProps {
  columns: BoardColumnWithTasks[];
  ideaId: string;
  ideaTitle: string;
  ideaGithubUrl?: string | null;
  recordedProjectPaths?: RecordedProjectPath[];
  ideaDescription?: string;
  teamMembers: User[];
  boardLabels: BoardLabel[];
  currentUserId: string;
  initialTaskId?: string;
  ideaAgents?: User[];
  canUseAi?: boolean;
  hasByokKey?: boolean;
  starterCredits?: number;
  botProfiles?: BotProfile[];
  coverImageUrls?: Record<string, string>;
  suggestionsByTask?: Record<string, BoardSuggestionIndicator>;
  /** Archived cards on the board. They are not loaded with the page; this is just the count. */
  archivedCount?: number;
  isReadOnly?: boolean;
  hasWorkflowTemplates?: boolean;
  hasKit?: boolean;
  /** Card #443: the kit this board was last set up with (for "Applied here"). */
  appliedKitId?: string | null;
  ideaHealth?: IdeaHealth;
  /** Card fe1896ee: finished steps with no cost recorded (team members only; null = nothing to warn about). */
  unmeasuredAlert?: UnmeasuredAlert | null;
  /** Card 34c59f67: the background starter-tasks run for this board (team members only). */
  starterRun?: StarterRun | null;
}

// Edge-scroll constants
const EDGE_ZONE = 100;   // px from container edge that triggers scrolling
const MAX_SPEED = 25;    // max px per frame at the very edge

/**
 * Continuous rAF-based edge scroll that works for BOTH mouse and touch drags.
 * Tracks pointer position via capture-phase listeners and scrolls:
 * 1. The board container horizontally when near left/right edges
 * 2. The column task list vertically when near top/bottom edges
 *
 * Speed ramps linearly from 0 at the inner boundary to MAX_SPEED at the outer
 * edge. Touch input uses a square-root curve for faster pickup (fingers can't
 * travel past the screen edge, so linear ramp feels sluggish).
 */
function useEdgeScroll(
  scrollContainerRef: RefObject<HTMLDivElement | null>,
  isDragging: boolean,
) {
  const pointerRef = useRef<{ x: number; y: number; isTouch: boolean } | null>(null);

  useEffect(() => {
    if (!isDragging) {
      pointerRef.current = null;
      return;
    }

    // Track pointer position via capture phase so we get coordinates even when
    // @dnd-kit calls preventDefault on the events
    const onPointer = (e: PointerEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY, isTouch: e.pointerType === "touch" };
    };
    const onTouch = (e: TouchEvent) => {
      const t = e.touches[0] ?? e.changedTouches[0];
      if (t) pointerRef.current = { x: t.clientX, y: t.clientY, isTouch: true };
    };

    window.addEventListener("pointermove", onPointer, { capture: true, passive: true });
    window.addEventListener("touchmove", onTouch, { capture: true, passive: true });

    let raf = 0;
    const loop = () => {
      const el = scrollContainerRef.current;
      const pos = pointerRef.current;
      if (el && pos) {
        const rect = el.getBoundingClientRect();

        // Horizontal scroll (board container)
        let hLinear = 0;
        let hDirection = 0;
        if (pos.x > rect.right - EDGE_ZONE) {
          hLinear = Math.min(1, (pos.x - (rect.right - EDGE_ZONE)) / EDGE_ZONE);
          hDirection = 1;
        } else if (pos.x < rect.left + EDGE_ZONE) {
          hLinear = Math.min(1, ((rect.left + EDGE_ZONE) - pos.x) / EDGE_ZONE);
          hDirection = -1;
        }
        if (hDirection !== 0) {
          const t = pos.isTouch ? Math.sqrt(hLinear) : hLinear;
          el.scrollLeft += hDirection * MAX_SPEED * t;
        }

        // Vertical scroll (column task list under pointer)
        const colEl = document.elementFromPoint(pos.x, pos.y)?.closest<HTMLElement>(".overflow-y-auto");
        if (colEl) {
          const colRect = colEl.getBoundingClientRect();
          let vLinear = 0;
          let vDirection = 0;
          if (pos.y > colRect.bottom - EDGE_ZONE) {
            vLinear = Math.min(1, (pos.y - (colRect.bottom - EDGE_ZONE)) / EDGE_ZONE);
            vDirection = 1;
          } else if (pos.y < colRect.top + EDGE_ZONE) {
            vLinear = Math.min(1, ((colRect.top + EDGE_ZONE) - pos.y) / EDGE_ZONE);
            vDirection = -1;
          }
          if (vDirection !== 0) {
            const t = pos.isTouch ? Math.sqrt(vLinear) : vLinear;
            colEl.scrollTop += vDirection * MAX_SPEED * t;
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointer, { capture: true });
      window.removeEventListener("touchmove", onTouch, { capture: true });
    };
  }, [isDragging, scrollContainerRef]);
}

export function KanbanBoard({
  columns: initialColumns,
  ideaId,
  ideaTitle,
  ideaGithubUrl = null,
  recordedProjectPaths = [],
  ideaDescription = "",
  teamMembers,
  boardLabels: initialBoardLabels,
  currentUserId,
  initialTaskId,
  ideaAgents = [],
  canUseAi = false,
  hasByokKey = false,
  starterCredits = 0,
  botProfiles = [],
  coverImageUrls: initialCoverImageUrls = {},
  suggestionsByTask: initialSuggestionsByTask = {},
  archivedCount: initialArchivedCount = 0,
  isReadOnly = false,
  hasWorkflowTemplates = false,
  hasKit = false,
  appliedKitId = null,
  ideaHealth,
  unmeasuredAlert,
  starterRun = null,
}: KanbanBoardProps) {
  // Build botRoles map from botProfiles for @mention autocomplete
  const botRoles = useMemo(() => {
    const map: Record<string, string> = {};
    for (const bp of botProfiles) {
      if (bp.role) map[bp.id] = bp.role;
    }
    return map;
  }, [botProfiles]);

  // Auto-open: detect taskId from URL navigation (Link clicks) as well as server props.
  // useSearchParams reacts to Link navigations, which may not propagate through server
  // props when the board is already mounted (memo chain can block the update).
  const searchParams = useSearchParams();
  const urlTaskId = searchParams.get("taskId") ?? undefined;
  const urlStepId = searchParams.get("stepId") ?? undefined;
  // Card 688: the terminal's "Open to review" adds a changing `open` value so a
  // second click on the same card opens the window again.
  const urlOpenNonce = searchParams.get("open") ?? undefined;
  const [autoOpenTaskId, setAutoOpenTaskId] = useState<string | undefined>(initialTaskId);
  const [autoOpenStepId, setAutoOpenStepId] = useState<string | undefined>(undefined);

  // Sync with server-provided initialTaskId (handles initial page load). A late
  // page refresh can name a card that has been closed since it was asked for, so
  // the address must still name it too (card 677c6ddf). `PageAddressSync` is
  // earlier on the page, so it has put the address right before this runs.
  useEffect(() => {
    if (initialTaskId && new URLSearchParams(window.location.search).get("taskId") === initialTaskId) {
      setAutoOpenTaskId(initialTaskId);
    }
  }, [initialTaskId]);

  // Sync with URL changes from client-side Link navigations (notification clicks)
  useEffect(() => {
    if (urlTaskId) {
      setAutoOpenTaskId(urlTaskId);
    }
  }, [urlTaskId, urlOpenNonce]);

  // Sync stepId from URL (deep links from the dashboard My Agents panel)
  useEffect(() => {
    setAutoOpenStepId(urlStepId);
  }, [urlStepId, urlOpenNonce]);

  const [columns, setColumns] = useState(initialColumns);
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  // Latest known server snapshot the merge machinery below reconciles
  // against. Seeded from props (the RSC's initial render) and kept in sync
  // whenever props change (e.g. a real navigation re-runs the force-dynamic
  // page). `refreshFromServer` (below) is the OTHER way this gets updated —
  // a client-side refetch triggered by BoardRealtime — so both a fresh SSR
  // render and a Realtime-driven refetch flow through the exact same
  // serverKey/mergeTrustedState/applySync pipeline.
  const [serverColumns, setServerColumns] = useState(initialColumns);
  useEffect(() => {
    setServerColumns(initialColumns);
  }, [initialColumns]);

  const [suggestionsByTask, setSuggestionsByTask] = useState(initialSuggestionsByTask);
  useEffect(() => {
    setSuggestionsByTask(initialSuggestionsByTask);
  }, [initialSuggestionsByTask]);

  // Label master list (picker/filter) and cover-image URLs, kept live off the
  // same client refetch as serverColumns. Seeded from props (RSC render), synced
  // when props change (real navigation), and updated by refreshFromServer — so a
  // teammate/agent creating a label over MCP updates the picker without a reload.
  // Unlike serverColumns these bypass the trusted-move merge: they're independent
  // of drag state, so applying them immediately can't cause a card bounce-back.
  const [boardLabels, setBoardLabels] = useState(initialBoardLabels);
  useEffect(() => {
    setBoardLabels(initialBoardLabels);
  }, [initialBoardLabels]);

  const [coverImageUrls, setCoverImageUrls] = useState(() => resolveCoverUrls(initialCoverImageUrls).urls);
  // When each cover address was signed (epoch ms), so refetches reuse an address
  // until it nears expiry instead of minting a new one (a new address makes the
  // browser download the picture again).
  const coverSignedAtRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    // The remembered address wins over the server's new one for the same cover.
    const { urls, signedAt } = resolveCoverUrls(initialCoverImageUrls);
    setCoverImageUrls(urls);
    for (const [path, at] of Object.entries(signedAt)) {
      if (!coverSignedAtRef.current.has(path)) coverSignedAtRef.current.set(path, at);
    }
  }, [initialCoverImageUrls]);

  // Archived cards are not loaded with the board (card 71f71404). `null` means
  // "not loaded yet"; they load the first time the user shows archived cards or
  // searches. The count always comes from a count-only query.
  const [archivedTasks, setArchivedTasks] = useState<BoardTaskWithAssignee[] | null>(null);
  const archivedTasksRef = useRef(archivedTasks);
  archivedTasksRef.current = archivedTasks;
  const [archivedCount, setArchivedCount] = useState(initialArchivedCount);
  useEffect(() => {
    setArchivedCount(initialArchivedCount);
  }, [initialArchivedCount]);
  const boardLabelsRef = useRef(initialBoardLabels);
  const [activeTask, setActiveTask] = useState<BoardTaskWithAssignee | null>(null);
  const [activeColumn, setActiveColumn] = useState<BoardColumnWithTasks | null>(null);
  const dragSourceColumnRef = useRef<string | null>(null);
  const dragCurrentColumnRef = useRef<string | null>(null);
  // Last cross-column hop of the current drag (see drag-column-hop.ts)
  const lastColumnHopRef = useRef<ColumnHop | null>(null);
  const [dragTargetColumnName, setDragTargetColumnName] = useState<string | null>(null);
  const [dragOverColumnId, setDragOverColumnId] = useState<string | null>(null);
  // Snapshot of columns at drag start — used for immediate revert on cancel
  const dragStartColumnsRef = useRef<BoardColumnWithTasks[] | null>(null);

  // Track in-flight move operations to prevent server data from reverting optimistic updates
  const [pendingOps, setPendingOps] = useState(0);
  // Cooldown after last move to let Realtime catch up before syncing
  const lastMoveTimeRef = useRef(0);
  const MOVE_COOLDOWN_MS = 1500;
  // Recently-moved tasks we trust over (possibly stale, read-replica-lagged)
  // server snapshots for a short window. Prevents the drag-drop bounce-back.
  const trustedTasksRef = useRef(new Map<string, TrustedTaskState>());

  const router = useRouter();

  // AI Generate dialog state (lifted so both toolbar and empty state can trigger it)
  const [aiGenerateOpen, setAiGenerateOpen] = useState(false);

  // Apply-a-Kit dialog state (lifted so the empty-state tile and the setup
  // banner can both open it directly — no ?tab=workflows navigation).
  const [kitDialogOpen, setKitDialogOpen] = useState(false);
  // Card #443: the kit summary strip (under the tabs) replaces the setup banner
  // while it shows.
  const kitSummary = useKitSummary(ideaId);

  // Card #443: the New Idea form sends you here with ?apply_kit=1 when the kit
  // didn't finish applying, to open the kit window straight away.
  useEffect(() => {
    if (isReadOnly) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("apply_kit") !== "1") return;
    params.delete("apply_kit");
    const qs = params.toString();
    replaceAddress(`${window.location.pathname}${qs ? `?${qs}` : ""}`);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-off open from the URL
    setKitDialogOpen(true);
  }, [isReadOnly]);

  // Wiring state is no longer needed — auto-rules are awaited before
  // navigating to the board. Kept as false for prop compatibility.
  const isWiring = false;

  // Board empty state — true when every column has zero tasks
  const isBoardEmpty = useMemo(
    () => columns.every((col) => col.tasks.length === 0),
    [columns]
  );
  const [emptyStateDismissed, setEmptyStateDismissed] = useState(false);
  // While the AI writes the starter tasks in the background, the empty board is not "empty":
  // the strip says tasks are coming, so the "Get started with AI" pop-up stays closed.
  const [starterStatus, setStarterStatus] = useState<StarterRunStatus | null>(() =>
    effectiveStarterStatus(starterRun)
  );
  const showEmptyState = shouldShowEmptyBoardPrompt(isBoardEmpty, emptyStateDismissed, starterStatus);

  // Filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  const [dueDateFilter, setDueDateFilter] = useState("all");
  const [showArchived, setShowArchived] = useState(false);

  // Scroll indicator state (mobile)
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const handleScrollCheck = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 10);
  }, []);
  useEffect(() => {
    handleScrollCheck();
    window.addEventListener("resize", handleScrollCheck);
    return () => window.removeEventListener("resize", handleScrollCheck);
  }, [handleScrollCheck, columns]);

  // Continuous edge scroll — works for both mouse and touch drags
  const isDragging = !!(activeTask || activeColumn);
  useEdgeScroll(scrollContainerRef, isDragging);

  // Keyboard-only sideways scrolling: Left/Right move the column row one
  // column at a time from anywhere on the page. Natively the keys only scroll
  // the box around the focused element, which on the board is never the
  // column row — so they did nothing for a keyboard user. Text boxes, tabs,
  // menus, dialogs and an in-flight keyboard drag keep their own arrow keys
  // (see board-keyboard-scroll.ts).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const el = scrollContainerRef.current;
      if (!el) return;
      const target = e.target instanceof Element ? e.target : null;
      const delta = boardArrowScrollDelta({
        key: e.key,
        hasModifier: e.altKey || e.ctrlKey || e.metaKey || e.shiftKey,
        targetOwnsArrows: !!target?.closest(ARROW_KEY_OWNER_SELECTOR),
        isDragging,
        canScrollSideways: el.scrollWidth > el.clientWidth + 1,
      });
      if (delta === 0) return;
      e.preventDefault();
      el.scrollBy({ left: delta, behavior: "smooth" });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isDragging]);

  // Update columns when server data changes (via realtime refresh).
  // workflow_active_step_title / workflow_active_agent_name are intentionally
  // omitted: they get rewritten on every step transition
  // (which doesn't change counts). The count fields above already capture
  // every meaningful step transition, and the card reads the title/agent strings
  // off the task prop directly — so they sync on the next count change without
  // needing to drive a wholesale columns swap of their own.
  const serverKey = useMemo(
    () =>
      JSON.stringify(
        serverColumns.map((c) => [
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
          ]),
        ])
      ),
    [serverColumns]
  );
  const [lastServerKey, setLastServerKey] = useState(serverKey);
  // Keep refs for deferred sync callback
  const serverColumnsRef = useRef(serverColumns);
  serverColumnsRef.current = serverColumns;
  const serverKeyRef = useRef(serverKey);
  serverKeyRef.current = serverKey;

  // Sync from server data when nothing is in flight. The cooldown lets rapid-fire
  // optimistic updates settle before a server snapshot can revert them.
  // Done as an effect (not render-time setState) so it can't trip React's
  // max-update-depth guard if serverKey churns during heavy realtime activity.
  useEffect(() => {
    if (activeTask || activeColumn || pendingOps > 0) return;
    if (serverKey === lastServerKey) return;
    // Merge trusted local moves over the (possibly stale) server snapshot so a
    // lagging read replica can't revert a move the user just made, then prune
    // any trusted entries the server has caught up on / that expired.
    const applySync = () => {
      const { columns: merged, resolved } = mergeTrustedState(
        serverColumnsRef.current,
        trustedTasksRef.current,
        Date.now()
      );
      for (const id of resolved) trustedTasksRef.current.delete(id);
      setColumns(merged);
      setLastServerKey(serverKeyRef.current);
    };
    const remaining = MOVE_COOLDOWN_MS - (Date.now() - lastMoveTimeRef.current);
    if (remaining <= 0) {
      applySync();
      return;
    }
    const timer = setTimeout(applySync, remaining + 100);
    return () => clearTimeout(timer);
  }, [serverKey, lastServerKey, activeTask, activeColumn, pendingOps]);

  // Client-side refetch of the LIVE board tables, replacing the old
  // router.refresh() BoardRealtime used to call. Feeds the result into
  // `serverColumns`/`suggestionsByTask` — the SAME state the effect above
  // reconciles via serverKey/mergeTrustedState/applySync, so a
  // Realtime-driven refetch gets identical trusted-move protection as a real
  // SSR navigation. Registered below so BoardRealtime (a sibling under the
  // page, not a descendant) can reach it.
  // Cover paths whose address is still good for at least 10 more minutes.
  const freshCoverPaths = useCallback((): Set<string> => {
    const limit = Date.now() - (COVER_URL_TTL_SECONDS * 1000 - 10 * 60 * 1000);
    const fresh = new Set<string>();
    for (const [path, at] of coverSignedAtRef.current) if (at > limit) fresh.add(path);
    return fresh;
  }, []);
  const noteCoverUrls = useCallback((urls: Record<string, string>) => {
    if (Object.keys(urls).length > 0) {
      const { urls: resolved, signedAt } = resolveCoverUrls(urls);
      // Stamp from the address actually kept (it may have been signed earlier).
      for (const [path, at] of Object.entries(signedAt)) coverSignedAtRef.current.set(path, at);
      setCoverImageUrls((prev) => ({ ...prev, ...resolved }));
    }
  }, []);

  // A link the board gives up on (hidden by filters, or no such card) is taken
  // out of the address too, so that following it again is a new request.
  const dropCardLink = useCallback(() => {
    setAutoOpenTaskId(undefined);
    setAutoOpenStepId(undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete("taskId");
    url.searchParams.delete("stepId");
    replaceAddress(url.toString());
  }, []);

  // The card a link asks for (long id or number). An archived one is fetched on
  // its own and shown in its column while its window is open.
  const { resolvedAutoOpenTaskId, linkedArchivedTask, setLinkedArchivedTask } = useLinkedCard({
    ideaId,
    autoOpenTaskId,
    columns,
    archivedTasks,
    knownCoverPaths: freshCoverPaths,
    onFetched: (patch, ids) => {
      noteCoverUrls(patch.coverImageUrls);
      setSuggestionsByTask((prev) => mergeSuggestionsForTasks(prev, ids, patch.suggestionsByTask));
      if (patch.archivedCount !== null) setArchivedCount(patch.archivedCount);
    },
    onLiveCard: (taskId) => void refreshBoard(ideaId, [taskId]),
    onGone: dropCardLink,
  });
  const linkedArchivedTaskRef = useRef(linkedArchivedTask);
  linkedArchivedTaskRef.current = linkedArchivedTask;

  // Keep the linked card's own copy in step with a refetch that covered it.
  const patchLinkedTask = useCallback(
    (rows: BoardTaskWithAssignee[], missingIds: string[]) => {
      setLinkedArchivedTask((prev) => {
        if (!prev) return prev;
        if (missingIds.includes(prev.id)) return null;
        return rows.find((r) => r.id === prev.id) ?? prev;
      });
    },
    [setLinkedArchivedTask]
  );

  // Clear auto-open state once the dialog has been opened and then closed
  const handleAutoOpenConsumed = useCallback(() => {
    setAutoOpenTaskId(undefined);
    setAutoOpenStepId(undefined);
    setLinkedArchivedTask(null);
  }, [setLinkedArchivedTask]);

  // The step window opening uses up the step only. The card stays asked for until
  // its window closes, or a fetched archived card would leave the board under it.
  const handleStepAutoOpened = useCallback(() => setAutoOpenStepId(undefined), []);

  const autoOpenCtx = useMemo(
    () => ({
      autoOpenTaskId: resolvedAutoOpenTaskId,
      autoOpenStepId,
      onAutoOpenConsumed: handleAutoOpenConsumed,
      onStepAutoOpened: handleStepAutoOpened,
    }),
    [resolvedAutoOpenTaskId, autoOpenStepId, handleAutoOpenConsumed, handleStepAutoOpened]
  );

  const loadArchived = useCallback(async () => {
    const supabase = createClient();
    const rows = await fetchArchivedTasks(
      supabase,
      ideaId,
      boardLabelsRef.current.map((l) => l.id)
    );
    if (rows) setArchivedTasks(rows);
  }, [ideaId]);

  const refreshFromServer = useCallback(
    async (changedIds?: string[]) => {
      const supabase = createClient();
      if (changedIds && changedIds.length > 0 && changedIds.length <= MAX_PER_CARD_REFETCH) {
        // Only the cards that changed: a few KB instead of the whole board.
        const patch = await fetchBoardTaskRows(supabase, ideaId, changedIds, freshCoverPaths());
        if (!patch) return; // query failed — already logged; keep last-known-good board
        setServerColumns((prev) => patchBoardColumns(prev, patch.rows, patch.missingIds));
        setSuggestionsByTask((prev) => mergeSuggestionsForTasks(prev, changedIds, patch.suggestionsByTask));
        noteCoverUrls(patch.coverImageUrls);
        if (patch.archivedCount !== null) setArchivedCount(patch.archivedCount);
        setArchivedTasks((prev) => (prev ? patchArchivedTasks(prev, patch.rows, patch.missingIds) : prev));
        patchLinkedTask(patch.rows, patch.missingIds);
        return;
      }
      const data = await fetchBoardRefreshData(supabase, ideaId, freshCoverPaths());
      if (!data) return; // query failed — already logged; keep last-known-good board
      setServerColumns(data.columns);
      setSuggestionsByTask(data.suggestionsByTask);
      setBoardLabels(data.boardLabels);
      boardLabelsRef.current = data.boardLabels;
      setArchivedCount(data.archivedCount);
      // Merge cover URLs additively: a task's card only renders a cover for the
      // path currently on its (live) row, so a lingering URL for a removed cover is
      // never referenced — while merging avoids wiping visible covers if a single
      // refetch's signing call transiently failed and returned {}.
      noteCoverUrls(data.coverImageUrls);
      // Archived cards are only kept fresh if the user has already loaded them.
      if (archivedTasksRef.current) await loadArchived();
      const linkedId = linkedArchivedTaskRef.current?.id;
      if (linkedId) {
        const own = await fetchBoardTaskRows(supabase, ideaId, [linkedId], freshCoverPaths());
        if (own) patchLinkedTask(own.rows, own.missingIds);
      }
    },
    [ideaId, freshCoverPaths, noteCoverUrls, loadArchived, patchLinkedTask]
  );

  useEffect(() => {
    return registerBoardRefresh(ideaId, refreshFromServer);
  }, [ideaId, refreshFromServer]);

  // Load archived cards the first time they are needed: Show archived is on, or
  // the user is searching (a search finds archived cards too, including "#42").
  const needsArchived = showArchived || !!searchQuery;
  useEffect(() => {
    if (needsArchived && archivedTasks === null && archivedCount > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- on-demand load; the setState happens after the fetch resolves
      void loadArchived();
    }
  }, [needsArchived, archivedTasks, archivedCount, loadArchived]);

  // Columns plus any loaded archived cards, for display and lookup only.
  const columnsWithArchived = useMemo(() => {
    const shown = needsArchived ? mergeArchivedIntoColumns(columns, archivedTasks) : columns;
    return linkedArchivedTask ? mergeArchivedIntoColumns(shown, [linkedArchivedTask]) : shown;
  }, [columns, archivedTasks, needsArchived, linkedArchivedTask]);

  // ────────────────────────────────────────────────────
  // Optimistic operation callbacks (exposed via context)
  // ────────────────────────────────────────────────────

  const optimisticCreateTask = useCallback((columnId: string, tempTask: BoardTaskWithAssignee) => {
    const prev = columnsRef.current;
    setColumns((cols) => {
      const next = cols.map((col) => (col.id === columnId ? { ...col, tasks: [...col.tasks, tempTask] } : col));
      columnsRef.current = next;
      return next;
    });
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
    };
  }, []);

  const optimisticCreateTaskAtTop = useCallback((columnId: string, tempTask: BoardTaskWithAssignee) => {
    setColumns((cols) => {
      const next = cols.map((col) => (col.id === columnId ? { ...col, tasks: [tempTask, ...col.tasks] } : col));
      columnsRef.current = next;
      return next;
    });
    // Rollback removes only this temp task by id — rather than reverting to a
    // captured "prev" snapshot — so rapid multi-add (several quick-adds fired
    // in quick succession) only undoes the one that actually failed, not
    // unrelated cards created or still pending alongside it.
    return () => {
      setColumns((cols) => {
        const next = cols.map((col) =>
          col.id === columnId ? { ...col, tasks: col.tasks.filter((t) => t.id !== tempTask.id) } : col
        );
        columnsRef.current = next;
        return next;
      });
    };
  }, []);

  const optimisticDeleteTask = useCallback((taskId: string, columnId: string) => {
    const prev = columnsRef.current;
    setColumns((cols) => {
      const next = cols.map((col) =>
        col.id === columnId ? { ...col, tasks: col.tasks.filter((t) => t.id !== taskId) } : col
      );
      columnsRef.current = next;
      return next;
    });
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
    };
  }, []);

  const optimisticArchiveTask = useCallback((taskId: string, columnId: string) => {
    const prev = columnsRef.current;
    setColumns((cols) => {
      const next = cols.map((col) =>
        col.id === columnId
          ? {
              ...col,
              tasks: col.tasks.map((t) =>
                t.id === taskId && !t.archived ? { ...t, archived: true } : t
              ),
            }
          : col
      );
      columnsRef.current = next;
      return next;
    });
    setArchivedCount((c) => c + 1);
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
      setArchivedCount((c) => Math.max(0, c - 1));
    };
  }, []);

  const optimisticUnarchiveTask = useCallback((taskId: string, columnId: string) => {
    const prev = columnsRef.current;
    const prevArchived = archivedTasksRef.current;
    const prevLinked = linkedArchivedTaskRef.current;
    // An archived card shown from the on-demand list, or opened by a link, is not in `columns`: move it in.
    const fromList =
      prevArchived?.find((t) => t.id === taskId) ?? (prevLinked?.id === taskId ? prevLinked : undefined);
    setColumns((cols) => {
      const inColumns = cols.some((col) => col.tasks.some((t) => t.id === taskId));
      const next = cols.map((col) => {
        if (col.id !== columnId) return col;
        if (inColumns) {
          return {
            ...col,
            tasks: col.tasks.map((t) => (t.id === taskId && t.archived ? { ...t, archived: false } : t)),
          };
        }
        if (!fromList) return col;
        const tasks = [...col.tasks, { ...fromList, archived: false }].sort(
          (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1)
        );
        return { ...col, tasks };
      });
      columnsRef.current = next;
      return next;
    });
    setArchivedTasks((a) => (a ? a.filter((t) => t.id !== taskId) : a));
    setLinkedArchivedTask((t) => (t?.id === taskId ? null : t));
    setArchivedCount((c) => Math.max(0, c - 1));
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
      setArchivedTasks(prevArchived);
      setLinkedArchivedTask(prevLinked);
      setArchivedCount((c) => c + 1);
    };
  }, [setLinkedArchivedTask]);

  const optimisticMoveTaskWithinColumn = useCallback(
    (taskId: string, columnId: string, end: "top" | "bottom", newPosition: number) => {
      const prev = columnsRef.current;
      setColumns((cols) => {
        const next = cols.map((col) => {
          if (col.id !== columnId) return col;
          const task = col.tasks.find((t) => t.id === taskId);
          if (!task) return col;
          const rest = col.tasks.filter((t) => t.id !== taskId);
          const moved = { ...task, position: newPosition };
          const tasks = end === "top" ? [moved, ...rest] : [...rest, moved];
          return { ...col, tasks };
        });
        columnsRef.current = next;
        return next;
      });
      return () => {
        setColumns(prev);
        columnsRef.current = prev;
      };
    },
    []
  );

  const optimisticCreateColumn = useCallback((tempColumn: BoardColumnWithTasks) => {
    const prev = columnsRef.current;
    setColumns((cols) => {
      const next = [...cols, tempColumn];
      columnsRef.current = next;
      return next;
    });
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
    };
  }, []);

  const optimisticDeleteColumn = useCallback((columnId: string) => {
    const prev = columnsRef.current;
    setColumns((cols) => {
      const next = cols.filter((c) => c.id !== columnId);
      columnsRef.current = next;
      return next;
    });
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
    };
  }, []);

  const optimisticUpdateColumn = useCallback((columnId: string, updates: Partial<BoardColumnType>) => {
    const prev = columnsRef.current;
    setColumns((cols) => {
      const next = cols.map((col) => (col.id === columnId ? { ...col, ...updates } : col));
      columnsRef.current = next;
      return next;
    });
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
    };
  }, []);

  const optimisticArchiveColumnTasks = useCallback((columnId: string) => {
    const prev = columnsRef.current;
    const newlyArchived = prev.find((c) => c.id === columnId)?.tasks.filter((t) => !t.archived).length ?? 0;
    setColumns((cols) => {
      const next = cols.map((col) =>
        col.id === columnId
          ? {
              ...col,
              tasks: col.tasks.map((t) => (t.archived ? t : { ...t, archived: true })),
            }
          : col
      );
      columnsRef.current = next;
      return next;
    });
    setArchivedCount((c) => c + newlyArchived);
    return () => {
      setColumns(prev);
      columnsRef.current = prev;
      setArchivedCount((c) => Math.max(0, c - newlyArchived));
    };
  }, []);

  const trustMove = useCallback(
    (taskId: string, columnId: string, position: number | null, archived?: boolean) => {
      if (position === null) {
        trustedTasksRef.current.delete(taskId);
        return;
      }
      trustedTasksRef.current.set(taskId, {
        columnId,
        position,
        ...(archived !== undefined ? { archived } : {}),
        trustedUntil: Date.now() + TRUST_WINDOW_MS,
      });
    },
    []
  );

  const trustRemoval = useCallback((taskId: string, trusted = true) => {
    if (!trusted) {
      trustedTasksRef.current.delete(taskId); // rolled-back removal — stop trusting it
      return;
    }
    trustedTasksRef.current.set(taskId, {
      columnId: "",
      position: 0,
      removed: true,
      trustedUntil: Date.now() + TRUST_WINDOW_MS,
    });
  }, []);

  const incrementPendingOps = useCallback(() => {
    setPendingOps((n) => n + 1);
  }, []);

  const decrementPendingOps = useCallback(() => {
    setPendingOps((n) => n - 1);
    lastMoveTimeRef.current = Date.now();
  }, []);

  const boardOps = useMemo<BoardOptimisticOps>(
    () => ({
      createTask: optimisticCreateTask,
      createTaskAtTop: optimisticCreateTaskAtTop,
      deleteTask: optimisticDeleteTask,
      archiveTask: optimisticArchiveTask,
      unarchiveTask: optimisticUnarchiveTask,
      moveTaskWithinColumn: optimisticMoveTaskWithinColumn,
      createColumn: optimisticCreateColumn,
      deleteColumn: optimisticDeleteColumn,
      updateColumn: optimisticUpdateColumn,
      archiveColumnTasks: optimisticArchiveColumnTasks,
      trustMove,
      trustRemoval,
      incrementPendingOps,
      decrementPendingOps,
    }),
    [
      optimisticCreateTask,
      optimisticCreateTaskAtTop,
      optimisticDeleteTask,
      optimisticArchiveTask,
      optimisticUnarchiveTask,
      optimisticMoveTaskWithinColumn,
      optimisticCreateColumn,
      optimisticDeleteColumn,
      optimisticUpdateColumn,
      optimisticArchiveColumnTasks,
      trustMove,
      trustRemoval,
      incrementPendingOps,
      decrementPendingOps,
    ]
  );

  // Derive filtered columns (preserves object references for unchanged columns)
  const filteredColumns = useMemo(() => {
    return columnsWithArchived.map((col) => {
      const filtered = col.tasks.filter((task) => {
        // Search filter ("#42" finds that card even when archived)
        const search = searchQuery
          ? matchesBoardSearch(task, searchQuery)
          : { match: true, forceShowArchived: false };
        if (!search.match) return false;

        // Archived filter (the card a link is opening is let through; other filters still apply)
        if (task.archived && !showArchived && !search.forceShowArchived && task.id !== resolvedAutoOpenTaskId)
          return false;

        // Assignee filter
        if (assigneeFilter === "unassigned" && task.assignee_id) return false;
        if (assigneeFilter !== "all" && assigneeFilter !== "unassigned" && task.assignee_id !== assigneeFilter)
          return false;

        // Label filter (task must have ALL selected labels)
        if (labelFilter.length > 0) {
          const taskLabelIds = task.labels.map((l) => l.id);
          if (!labelFilter.every((id) => taskLabelIds.includes(id))) return false;
        }

        // Due date filter
        if (dueDateFilter !== "all" && task.due_date) {
          const status = getDueDateStatus(task.due_date);
          if (dueDateFilter === "overdue" && status !== "overdue") return false;
          if (dueDateFilter === "due_soon" && status !== "due_soon") return false;
        } else if (dueDateFilter !== "all" && !task.due_date) {
          return false;
        }

        return true;
      });
      // Preserve reference when no tasks were filtered out
      return filtered.length === col.tasks.length ? col : { ...col, tasks: filtered };
    });
  }, [
    columnsWithArchived,
    searchQuery,
    assigneeFilter,
    labelFilter,
    dueDateFilter,
    showArchived,
    resolvedAutoOpenTaskId,
  ]);

  // Same test the toolbar uses to show "Clear filters"
  const isFiltering =
    !!searchQuery || assigneeFilter !== "all" || labelFilter.length > 0 || dueDateFilter !== "all";

  // Sensor configuration
  // MouseSensor: 8px distance to avoid accidental drags from clicks
  // TouchSensor: 200ms delay to distinguish drag from scroll, with 25px tolerance
  //   to accommodate natural finger drift on mobile touch screens (8px was too tight
  //   and caused immediate cancellation on most devices)
  const mouseSensor = useSensor(MouseSensor, {
    activationConstraint: { distance: 8 },
  });
  const touchSensor = useSensor(TouchSensor, {
    activationConstraint: { delay: 200, tolerance: 25 },
  });
  const keyboardSensor = useSensor(KeyboardSensor);
  const sensors = useSensors(mouseSensor, touchSensor, keyboardSensor);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const { active } = event;
    const data = active.data.current;

    // Snapshot columns so we can revert immediately if drag is cancelled
    dragStartColumnsRef.current = columnsRef.current;

    if (data?.type === "column") {
      const col = columnsRef.current.find((c) => c.id === data.columnId);
      if (col) setActiveColumn(col);
    } else {
      const colId = (data?.columnId as string) ?? null;
      // Look up the task from columns state (sortableData no longer carries it)
      if (colId) {
        const col = columnsRef.current.find((c) => c.id === colId);
        const task = col?.tasks.find((t) => t.id === active.id);
        if (task) setActiveTask(task);
      }
      dragSourceColumnRef.current = colId;
      dragCurrentColumnRef.current = colId;
      lastColumnHopRef.current = null;
    }
  }, []);

  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const { active, over } = event;
      if (!over) return;

      const activeData = active.data.current;
      const overData = over.data.current;
      if (!activeData || activeData.type !== "task") return;

      // Determine target column
      let overColumnId: string;
      if (overData?.type === "column") {
        overColumnId = overData.columnId as string;
      } else if (overData?.type === "task") {
        overColumnId = overData.columnId as string;
      } else {
        const overId = String(over.id);
        if (overId.startsWith("column-")) {
          overColumnId = overId.replace("column-", "");
        } else {
          return;
        }
      }

      // Use our ref for the current column (never mutate active.data)
      const activeColumnId = dragCurrentColumnRef.current;
      if (!activeColumnId) {
        setDragOverColumnId(overColumnId);
        return;
      }

      // A hop straight back that the pointer did not cause is ignored: the page
      // shrank under it when the card left a tall column (see drag-column-hop.ts).
      // The highlight follows where the card really is, so it matches the drop.
      const { landingColumnId, hop } = resolveDragOver(
        lastColumnHopRef.current,
        activeColumnId,
        overColumnId,
        event.delta.x,
        event.delta.y
      );
      setDragOverColumnId(landingColumnId);
      if (!hop) return;
      lastColumnHopRef.current = hop;

      // Update our tracking ref (replaces mutating active.data.current)
      dragCurrentColumnRef.current = overColumnId;

      // Update overlay with target column name for visual feedback
      const targetCol = columnsRef.current.find((c) => c.id === overColumnId);
      setDragTargetColumnName(targetCol?.title ?? null);

      // Move task between columns optimistically
      setColumns((prev) => {
        const sourceCol = prev.find((c) => c.id === activeColumnId);
        const destCol = prev.find((c) => c.id === overColumnId);
        if (!sourceCol || !destCol) return prev;

        const taskIndex = sourceCol.tasks.findIndex(
          (t) => t.id === active.id
        );
        if (taskIndex === -1) return prev;

        const task = sourceCol.tasks[taskIndex];

        const next = prev.map((col) => {
          if (col.id === activeColumnId) {
            return {
              ...col,
              tasks: col.tasks.filter((t) => t.id !== active.id),
            };
          }
          if (col.id === overColumnId) {
            let insertIndex = col.tasks.length;
            if (overData?.type === "task") {
              const overTaskIndex = col.tasks.findIndex((t) => t.id === over.id);
              if (overTaskIndex !== -1) insertIndex = overTaskIndex;
            }
            const newTasks = [...col.tasks];
            newTasks.splice(insertIndex, 0, {
              ...task,
              column_id: overColumnId,
            });
            return { ...col, tasks: newTasks };
          }
          return col;
        });
        columnsRef.current = next;
        return next;
      });
    },
    []
  );

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      const { active, over } = event;
      const activeData = active.data.current;
      const currentColumns = columnsRef.current;

      // Column drag end
      if (activeData?.type === "column") {
        setActiveColumn(null);
        setDragOverColumnId(null);
        dragCurrentColumnRef.current = null;
        dragSourceColumnRef.current = null;
        if (!over) {
          dragStartColumnsRef.current = null;
          return;
        }

        const activeId = activeData.columnId as string;
        const overId = over.data.current?.columnId as string | undefined;
        if (!overId || activeId === overId) return;

        const oldIndex = currentColumns.findIndex((c) => c.id === activeId);
        const newIndex = currentColumns.findIndex((c) => c.id === overId);
        if (oldIndex === -1 || newIndex === -1) return;

        const newColumns = arrayMove(currentColumns, oldIndex, newIndex);
        columnsRef.current = newColumns;
        setColumns(newColumns);

        markLocalBoardMutation(ideaId);
        setPendingOps((n) => n + 1);
        try {
          await reorderBoardColumns(
            ideaId,
            newColumns.map((c) => c.id)
          );
        } catch (error) {
          toastActionError(error, "Failed to reorder columns");
          setLastServerKey(""); // force re-sync when pendingOps reaches 0
        } finally {
          setPendingOps((n) => n - 1);
          lastMoveTimeRef.current = Date.now();
        }
        return;
      }

      // Task drag end — read current column from our ref (not active.data)
      setActiveTask(null);
      setDragTargetColumnName(null);
      setDragOverColumnId(null);

      const currentColumnId = dragCurrentColumnRef.current;
      const movedBetweenColumns = dragSourceColumnRef.current !== currentColumnId;

      // Clean up refs
      dragCurrentColumnRef.current = null;
      dragSourceColumnRef.current = null;

      // Dropped on nothing — revert to pre-drag state immediately
      if (!over || !activeData || activeData.type !== "task") {
        if (dragStartColumnsRef.current) {
          const snapshot = dragStartColumnsRef.current;
          setColumns(snapshot);
          columnsRef.current = snapshot;
        }
        dragStartColumnsRef.current = null;
        return;
      }

      // Clear snapshot — this was a valid drop, no revert needed
      dragStartColumnsRef.current = null;

      const activeColumnId = currentColumnId ?? (activeData.columnId as string);
      const col = currentColumns.find((c) => c.id === activeColumnId);
      if (!col) {
        return;
      }

      const activeIndex = col.tasks.findIndex((t) => t.id === active.id);
      if (activeIndex === -1) {
        return;
      }

      // Determine the target index from the over item
      const overData = over.data.current;
      let overIndex: number;
      if (overData?.type === "task") {
        overIndex = col.tasks.findIndex((t) => t.id === over.id);
        if (overIndex === -1) overIndex = activeIndex;
      } else {
        // Dropped on column droppable (empty area) — keep current spot
        overIndex = activeIndex;
      }

      // If same-column reorder with no position change, nothing to persist
      if (!movedBetweenColumns && activeIndex === overIndex) {
        return;
      }

      // Reorder the task list optimistically (handles same-column reorder)
      const reordered = arrayMove(col.tasks, activeIndex, overIndex);

      // Calculate position based on the reordered array
      const taskIndex = overIndex;
      let newPosition: number;
      if (reordered.length <= 1) {
        newPosition = 0;
      } else if (taskIndex === 0) {
        newPosition = reordered[1].position - POSITION_GAP;
      } else if (taskIndex === reordered.length - 1) {
        newPosition = reordered[taskIndex - 1].position + POSITION_GAP;
      } else {
        newPosition = Math.round((reordered[taskIndex - 1].position + reordered[taskIndex + 1].position) / 2);
      }

      // Stamp the moved task's position locally too — arrayMove only reorders
      // the array, it doesn't touch the object's `position` field, which left
      // sibling cards' "Move to top/bottom" menu reading a stale value until
      // the next server sync.
      const activeId = String(active.id);
      const stamped = reordered.map((t) =>
        t.id === activeId ? { ...t, position: newPosition } : t
      );
      setColumns((prev) => {
        const next = prev.map((c) => (c.id === activeColumnId ? { ...c, tasks: stamped } : c));
        columnsRef.current = next;
        return next;
      });

      // Trust this move over stale server snapshots for the next few seconds.
      trustedTasksRef.current.set(String(active.id), {
        columnId: activeColumnId,
        position: newPosition,
        trustedUntil: Date.now() + TRUST_WINDOW_MS,
      });
      markLocalBoardMutation(ideaId);
      setPendingOps((n) => n + 1);
      try {
        await moveBoardTask(String(active.id), ideaId, activeColumnId, newPosition);
      } catch (error) {
        toastActionError(error, "Failed to move task");
        trustedTasksRef.current.delete(String(active.id)); // don't trust a rejected move
        setLastServerKey(""); // force re-sync when pendingOps reaches 0
      } finally {
        setPendingOps((n) => n - 1);
        lastMoveTimeRef.current = Date.now();
      }
    },
    [ideaId]
  );

  const handleDragCancel = useCallback(() => {
    // Revert to pre-drag state
    if (dragStartColumnsRef.current) {
      const snapshot = dragStartColumnsRef.current;
      setColumns(snapshot);
      columnsRef.current = snapshot;
    }
    setActiveTask(null);
    setActiveColumn(null);
    setDragTargetColumnName(null);
    setDragOverColumnId(null);
    dragCurrentColumnRef.current = null;
    dragSourceColumnRef.current = null;
    dragStartColumnsRef.current = null;
  }, []);

  // Tell the user once when the linked task is hidden by filters, then stop
  // trying to open it (otherwise every board change re-showed the message).
  const handleClearFiltersForLink = useCallback((taskId: string) => {
    setSearchQuery("");
    setAssigneeFilter("all");
    setLabelFilter([]);
    setDueDateFilter("all");
    setShowArchived(true);
    // The link was dropped when the message showed; restore it so the card opens now it is visible.
    setAutoOpenTaskId(taskId);
    setAutoOpenStepId(urlStepId);
  }, [urlStepId]);
  useHiddenLinkedTaskNotice({
    autoOpenTaskId: resolvedAutoOpenTaskId,
    columns: columnsWithArchived,
    filteredColumns,
    onShown: dropCardLink,
    onClearFilters: handleClearFiltersForLink,
  });

  const columnIds = useMemo(() => columns.map((c) => c.id), [columns]);

  return (
    <BoardOpsContext.Provider value={boardOps}>
    <TaskAutoOpenContext.Provider value={autoOpenCtx}>
    <BotRolesProvider botRoles={botRoles}>
    <BoardLaunchProvider value={{ ideaId, ideaTitle, ideaGithubUrl, recordedProjectPaths }}>
    <div className="flex min-h-0 flex-1 flex-col">
      <BoardToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        assigneeFilter={assigneeFilter}
        onAssigneeChange={setAssigneeFilter}
        labelFilter={labelFilter}
        onLabelFilterChange={setLabelFilter}
        dueDateFilter={dueDateFilter}
        onDueDateChange={setDueDateFilter}
        teamMembers={teamMembers}
        boardLabels={boardLabels}
        showArchived={showArchived}
        onShowArchivedChange={setShowArchived}
        archivedCount={archivedCount}
        columns={columns}
        ideaId={ideaId}
        ideaTitle={ideaTitle}
        ideaGithubUrl={ideaGithubUrl}
        recordedProjectPaths={recordedProjectPaths}
        ideaDescription={ideaDescription}
        currentUserId={currentUserId}
        canUseAi={canUseAi}
        hasByokKey={hasByokKey}
        starterCredits={starterCredits}
        isReadOnly={isReadOnly}
        aiGenerateOpen={aiGenerateOpen}
        onAiGenerateOpenChange={setAiGenerateOpen}
      />
      {starterRun && !isReadOnly && (
        <StarterTasksStrip
          ideaId={ideaId}
          initialRun={starterRun}
          currentUserId={currentUserId}
          onStatusChange={setStarterStatus}
          className="mb-3"
        />
      )}
      {unmeasuredAlert && !isReadOnly && (
        <UnmeasuredCostBanner
          alert={unmeasuredAlert}
          ideaId={ideaId}
          isReadOnly={isReadOnly}
          className="mb-3"
        />
      )}
      {/* Setup completeness banner — replaces individual NudgeBanners */}
      {/* Hidden while the kit summary strip shows, so two banners never stack (card #443). */}
      {ideaHealth && !isBoardEmpty && !kitSummary && (
        <SetupCompletenessBanner
          health={ideaHealth}
          ideaId={ideaId}
          isReadOnly={isReadOnly}
          onApplyKit={() => setKitDialogOpen(true)}
          className="mb-3"
        />
      )}
      {/* Read-only viewers get the simpler message inline; editable boards always render the kanban */}
      {showEmptyState && isReadOnly ? (
        <BoardEmptyStateReadOnly />
      ) : columns.length === 0 ? (
        <PlaceholderColumns />
      ) : (
        <DndContext
          id="kanban-board"
          sensors={isReadOnly ? [] : sensors}
          collisionDetection={multiContainerCollision}
          measuring={layoutMeasuring}
          autoScroll={false}
          onDragStart={isReadOnly ? undefined : handleDragStart}
          onDragOver={isReadOnly ? undefined : handleDragOver}
          onDragEnd={isReadOnly ? undefined : handleDragEnd}
          onDragCancel={isReadOnly ? undefined : handleDragCancel}
        >
          <div className="relative min-h-0 flex-1">
            <div
              ref={scrollContainerRef}
              data-testid="board-scroll-container"
              onScroll={handleScrollCheck}
              className={`flex h-full items-start gap-4 overflow-x-auto pb-4 ${
                activeTask || activeColumn ? "!snap-none" : "snap-x snap-mandatory sm:snap-none"
              }`}
            >
              <SortableContext
                items={columnIds}
                strategy={horizontalListSortingStrategy}
              >
                {filteredColumns.map((filteredCol) => {
                  const fullCol = columns.find((c) => c.id === filteredCol.id)!;
                  return (
                    <BoardColumn
                      key={filteredCol.id}
                      column={filteredCol}
                      totalTaskCount={fullCol.tasks.filter((t) => !t.archived).length}
                      matchingTaskCount={
                        isFiltering ? filteredCol.tasks.filter((t) => !t.archived).length : undefined
                      }
                      ideaId={ideaId}
                      teamMembers={teamMembers}
                      boardLabels={boardLabels}
                      highlightQuery={searchQuery}
                      currentUserId={currentUserId}
                      initialTaskId={resolvedAutoOpenTaskId}
                      ideaAgents={ideaAgents}
                      coverImageUrls={coverImageUrls}
                      suggestionsByTask={suggestionsByTask}
                      canUseAi={canUseAi}
                      ideaDescription={ideaDescription}
                      isReadOnly={isReadOnly}
                      isDragTarget={dragOverColumnId === filteredCol.id}
                      isWiring={isWiring}
                    />
                  );
                })}
              </SortableContext>
              {!isReadOnly && <AddColumnButton ideaId={ideaId} />}
            </div>
            {/* Right-edge fade gradient — visible on mobile when more columns exist off-screen */}
            {canScrollRight && (
              <div className="pointer-events-none absolute right-0 top-0 h-full w-8 bg-gradient-to-l from-background to-transparent sm:hidden" />
            )}
            {/* Sideways scrollbar pinned to the bottom of the window — the row's own
                scrollbar sits under the full-height columns, off-screen. Columns and
                the page's vertical scroll are deliberately untouched. */}
            <BoardHorizontalScrollbar scrollContainerRef={scrollContainerRef} />
          </div>
          {!isReadOnly && (
            <DragOverlay dropAnimation={null}>
              <OverlayContent activeTask={activeTask} activeColumn={activeColumn} targetColumnName={dragTargetColumnName} />
            </DragOverlay>
          )}
        </DndContext>
      )}

      {/* Empty-state overlay — opens automatically over the (placeholder or real) board */}
      {!isReadOnly && (
        <Dialog
          open={showEmptyState}
          onOpenChange={(open) => {
            if (!open) setEmptyStateDismissed(true);
          }}
        >
          <DialogContent
            className="sm:max-w-md"
            onPointerDownOutside={(e) => e.preventDefault()}
          >
            <DialogHeader className="sr-only">
              <DialogTitle>Get started with AI</DialogTitle>
            </DialogHeader>
            <BoardEmptyStateContent
              canUseAi={canUseAi}
              hasByokKey={hasByokKey}
              starterCredits={starterCredits}
              onAiGenerate={() => setAiGenerateOpen(true)}
              onDismiss={() => setEmptyStateDismissed(true)}
              onImport={() => setEmptyStateDismissed(true)}
              onApplyKit={() => {
                // Per design Flow A: close the empty-state dialog and open the
                // kit dialog directly (do NOT re-open the empty state on cancel).
                setEmptyStateDismissed(true);
                setKitDialogOpen(true);
              }}
              hasAgents={ideaAgents.length > 0}
              hasWorkflows={hasWorkflowTemplates}
              hasKit={hasKit}
            />
          </DialogContent>
        </Dialog>
      )}

      {/* Apply-a-Kit dialog — opened directly from the empty-state tile and the
          setup banner (AC-2 / AC-8). On apply, refresh so the kit affordances
          disappear without a hard reload (AC-7). */}
      {!isReadOnly && (
        <ApplyKitDialog
          open={kitDialogOpen}
          onOpenChange={setKitDialogOpen}
          ideaId={ideaId}
          appliedKitId={appliedKitId}
          onApplied={() => router.refresh()}
        />
      )}
    </div>
    </BoardLaunchProvider>
    </BotRolesProvider>
    </TaskAutoOpenContext.Provider>
    </BoardOpsContext.Provider>
  );
}
