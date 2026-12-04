"use client";

import { useState, useMemo, useEffect, useCallback, useRef, useContext, memo } from "react";
import dynamic from "next/dynamic";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  GripVertical,
  Play,
  Paperclip,
  MessageSquare,
  Archive,
  X,
  Bot,
  Loader2,
  AlertTriangle,
  Clock,
  CircleCheck,
  Bell,
  Lightbulb,
  Sparkles,
  CircleDashed,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { useBotRoles } from "@/components/bot-roles-context";
import { getRoleColor } from "@/lib/agent-colors";
import { getInitials } from "@/lib/utils";
import { workflowDisplayName, workflowProgressPct } from "@/lib/workflow-helpers";
import { useNow } from "@/hooks/use-now";
import { TaskLabelBadges } from "./task-label-badges";
import { LabelPicker } from "./label-picker";
import { DueDateBadge } from "./due-date-badge";
import { createClient } from "@/lib/supabase/client";
import { TaskAutoOpenContext } from "./kanban-board";
import { TaskCardMenu } from "./task-card-menu";
import { shouldShowNoWorkflowBadge } from "@/lib/no-workflow-mark";
import type { BoardTaskWithAssignee, BoardLabel, User, BoardSuggestionIndicator } from "@/types";

const TaskDetailDialog = dynamic(() => import("./task-detail-dialog").then((m) => m.TaskDetailDialog), { ssr: false });

interface BoardTaskCardProps {
  task: BoardTaskWithAssignee;
  ideaId: string;
  columnId: string;
  /** Sibling tasks in this column (id + position) — for the ⋯ menu's move actions. */
  columnTasks: { id: string; position: number }[];
  teamMembers: User[];
  boardLabels: BoardLabel[];
  highlightQuery?: string;
  currentUserId: string;
  autoOpen?: boolean;
  ideaAgents?: User[];
  initialCoverUrl?: string;
  isReadOnly?: boolean;
  canUseAi?: boolean;
  hasByokKey?: boolean;
  starterCredits?: number;
  isWiring?: boolean;
  /**
   * True when this card's column is the "actively being worked" column (In
   * Progress). A non-workflow task only shows the live "X working" chip while it
   * sits here — assigning a bot in any other column records ownership only and
   * must never fake live activity (board cards 74699f20 / 61a127fb).
   */
  columnIsInProgress?: boolean;
  /** True when this card's column is a Done column — the "No workflow" pill stays hidden there. */
  columnIsDone?: boolean;
  /** Open workflow suggestion for this task, if any — drives the card indicator. */
  suggestion?: BoardSuggestionIndicator;
}

/**
 * Distinct indicator for a task carrying an open workflow suggestion. Visually
 * separate from the active-run progress chip so the two can sit side by side.
 *
 * - `adjudicating` → calm violet "Checking workflow fit…" while the async AI
 *   verdict is still in flight.
 * - `hasRun` (a workflow is already attached) → an amber AlertTriangle
 *   "Workflow may be wrong" — the suggestion is a mismatch warning against the
 *   attached run, so it must read as a flag, not a gentle hint.
 * - otherwise → amber Lightbulb "Workflow suggested" for a task with no run.
 *
 * Icon + text — never colour alone (WCAG).
 */
function SuggestionBadge({ suggestion, hasRun }: { suggestion: BoardSuggestionIndicator; hasRun: boolean }) {
  if (suggestion.adjudicating) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-live="polite"
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300"
          >
            <Sparkles className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">Checking workflow fit&hellip;</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>Checking whether the matched workflow fits this task</TooltipContent>
      </Tooltip>
    );
  }
  if (hasRun) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">Workflow may be wrong</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>The attached workflow looks mismatched — open the task to Keep, Replace, or Remove it</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
          <Lightbulb className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">Workflow suggested</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>A workflow was suggested for this task — open it to Keep, Replace, or Remove</TooltipContent>
    </Tooltip>
  );
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;

  const regex = new RegExp(
    `(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
    "gi",
  );
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, i) =>
        regex.test(part) ? (
          <mark key={i} className="bg-yellow-500/30 rounded-sm">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

const STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours

function getWorkflowStatus(task: BoardTaskWithAssignee, now: number) {
  const { workflow_step_total, workflow_step_completed, workflow_step_failed, workflow_step_awaiting_approval, workflow_step_in_progress, workflow_step_started_at, workflow_active_step_title, workflow_active_agent_name } = task;
  if (workflow_step_total === 0) return null;

  // Priority: Failed > Approval > Stale > Active > Complete > Idle
  if (workflow_step_failed > 0) {
    return { type: "failed" as const, title: workflow_active_step_title };
  }
  if (workflow_step_awaiting_approval > 0) {
    return { type: "approval" as const, title: workflow_active_step_title };
  }
  if (workflow_step_in_progress > 0 && workflow_step_started_at) {
    const elapsed = now - new Date(workflow_step_started_at).getTime();
    if (elapsed >= STALE_THRESHOLD_MS) {
      const hours = Math.floor(elapsed / (60 * 60 * 1000));
      const timeLabel = hours >= 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
      return { type: "stale" as const, title: workflow_active_step_title, timeLabel, agent: workflow_active_agent_name };
    }
    return { type: "active" as const, title: workflow_active_step_title, agent: workflow_active_agent_name };
  }
  if (workflow_step_completed === workflow_step_total) {
    return { type: "complete" as const, title: null };
  }
  return { type: "idle" as const, title: null };
}

function WiringWorkflowBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/20 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-400">
      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-violet-400" />
      Wiring workflow&hellip;
    </span>
  );
}

/** Grey dashed pill for a card with no workflow, no suggestion. Same shape as its neighbours. */
function NoWorkflowBadge() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
          <CircleDashed className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">No workflow</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        No workflow attached. Open the card to apply one, or an agent will suggest one when it picks it up.
      </TooltipContent>
    </Tooltip>
  );
}

function WorkflowStatusBadge({ task, isWiring }: { task: BoardTaskWithAssignee; isWiring?: boolean }) {
  // Tick live only while a step is in progress — the only branch whose stale
  // computation depends on the clock. Idle/complete/failed badges stay static.
  const now = useNow(60000, task.workflow_step_in_progress > 0 && Boolean(task.workflow_step_started_at));
  const status = getWorkflowStatus(task, now);
  if (!status) {
    // Show wiring indicator if background auto-rules are running and task has labels
    if (isWiring && task.labels.length > 0) return <WiringWorkflowBadge />;
    return null;
  }

  const { workflow_step_completed, workflow_step_total } = task;
  const fraction = `${workflow_step_completed}/${workflow_step_total}`;

  switch (status.type) {
    case "active":
      return (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-blue-500/25 bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold text-blue-400">
                <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                <span className="truncate min-w-0">{status.title ?? "In progress"} in progress</span>
              </span>
            </TooltipTrigger>
            <TooltipContent>{status.title ? `${status.title} — in progress` : "Workflow step in progress"}{status.agent ? ` (${status.agent})` : ""} ({fraction})</TooltipContent>
          </Tooltip>
          <span className="text-[10px] font-medium text-muted-foreground font-mono">{fraction}</span>
        </>
      );
    case "approval":
      return (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
                <Bell className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate min-w-0">{status.title ?? "Needs approval"} needs approval</span>
              </span>
            </TooltipTrigger>
            <TooltipContent>{status.title ? `${status.title} — needs approval` : "Workflow step needs approval"} ({fraction})</TooltipContent>
          </Tooltip>
          <span className="text-[10px] font-medium text-muted-foreground font-mono">{fraction}</span>
        </>
      );
    case "failed":
      return (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-red-500/20 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold text-red-400">
                <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate min-w-0">{status.title ?? "Failed"} failed</span>
              </span>
            </TooltipTrigger>
            <TooltipContent>{status.title ? `${status.title} — failed` : "Workflow step failed"} ({fraction})</TooltipContent>
          </Tooltip>
          <span className="text-[10px] font-medium text-muted-foreground font-mono">{fraction}</span>
        </>
      );
    case "stale":
      return (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
                <Clock className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate min-w-0">{status.title ?? "Stale"} stale &middot; {status.timeLabel}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent>{status.title ? `${status.title} — stale for ${status.timeLabel}` : `Stale for ${status.timeLabel}`}{status.agent ? ` (${status.agent})` : ""} ({fraction})</TooltipContent>
          </Tooltip>
          <span className="text-[10px] font-medium text-muted-foreground font-mono">{fraction}</span>
        </>
      );
    case "complete":
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
              <CircleCheck className="h-2.5 w-2.5 shrink-0" />
              {fraction}
            </span>
          </TooltipTrigger>
          <TooltipContent>All workflow steps complete</TooltipContent>
        </Tooltip>
      );
    case "idle": {
      const name = workflowDisplayName(task.workflow_template_name);
      const pct = workflowProgressPct(workflow_step_completed, workflow_step_total);
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className="inline-flex max-w-full flex-col gap-0.5"
              role="img"
              aria-label={`Workflow: ${name}, ${workflow_step_completed} of ${workflow_step_total} steps complete`}
            >
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-blue-500/25 bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold text-blue-400">
                <Play className="h-2.5 w-2.5 shrink-0 fill-current" />
                <span className="truncate min-w-0">{name}</span>
                <span className="shrink-0" aria-hidden>&middot;</span>
                <span className="shrink-0 tabular-nums">{fraction}</span>
              </span>
              <span aria-hidden className="h-[3px] w-full overflow-hidden rounded-full bg-blue-500/15">
                <span className="block h-full rounded-full bg-blue-500/70" style={{ width: `${pct}%` }} />
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent>{name} &mdash; not started ({fraction})</TooltipContent>
        </Tooltip>
      );
    }
  }
}

export const BoardTaskCard = memo(function BoardTaskCard({
  task,
  ideaId,
  columnId,
  columnTasks,
  teamMembers,
  boardLabels,
  highlightQuery,
  currentUserId,
  autoOpen = false,
  ideaAgents = [],
  initialCoverUrl,
  isReadOnly = false,
  canUseAi = false,
  hasByokKey = false,
  starterCredits = 0,
  isWiring = false,
  columnIsInProgress = false,
  columnIsDone = false,
  suggestion,
}: BoardTaskCardProps) {
  const botRoles = useBotRoles();
  // A non-workflow task counts as "actively being worked" ONLY while it sits in
  // the In Progress column with a bot owner and a recorded start time. Gating on
  // the column (not just the timestamp) is what stops a finished card that was
  // moved to Verify — or a bot assigned as an after-the-fact credit — from
  // spinning forever (board cards 74699f20 / 61a127fb).
  const isManuallyWorking = Boolean(
    columnIsInProgress &&
      task.working_started_at &&
      task.assignee?.is_bot &&
      !task.workflow_step_total
  );
  // Live clock for the card's working/stale borders. Subscribe only when there
  // is an active workflow step or an actively-working bot — idle cards never
  // re-render. Shared singleton ticker, so all live cards share one interval.
  const liveTimerEnabled =
    Boolean(task.workflow_step_started_at) || isManuallyWorking;
  const now = useNow(60000, liveTimerEnabled);
  // Use context for auto-open — bypasses memo chain and reacts to URL navigation
  const { autoOpenTaskId, onAutoOpenConsumed } = useContext(TaskAutoOpenContext);
  const shouldAutoOpen = autoOpen || task.id === autoOpenTaskId;

  const [detailOpen, setDetailOpen] = useState(shouldAutoOpen);
  const [initialTab, setInitialTab] = useState<string | undefined>(undefined);
  const [coverUrl, setCoverUrl] = useState<string | null>(
    initialCoverUrl ?? null,
  );
  const [coverPreviewOpen, setCoverPreviewOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const wasAutoOpenRef = useRef(shouldAutoOpen);

  // Sync auto-open from both prop and context (e.g. notification click while on the same board)
  useEffect(() => {
    if (shouldAutoOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- open dialog when prop/context-driven auto-open fires (e.g. notification click on the same board)
      setDetailOpen(true);
      wasAutoOpenRef.current = true;
    }
  }, [shouldAutoOpen]);

  // When the auto-opened detail dialog closes, scroll into view and highlight
  useEffect(() => {
    if (wasAutoOpenRef.current && !detailOpen) {
      wasAutoOpenRef.current = false;
      onAutoOpenConsumed();
      const el = cardRef.current;
      if (el) {
        // Small delay to let the dialog unmount and DOM settle
        requestAnimationFrame(() => {
          el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
          setHighlighted(true);
          setTimeout(() => setHighlighted(false), 2000);
        });
      }
    }
  }, [detailOpen, onAutoOpenConsumed]);

  // Update URL when dialog opens/closes
  const handleOpenChange = useCallback(
    (open: boolean) => {
      setDetailOpen(open);
      const url = new URL(window.location.href);
      if (open) {
        url.searchParams.set("taskId", task.id);
      } else {
        url.searchParams.delete("taskId");
      }
      // Use replaceState to avoid polluting browser history
      window.history.replaceState({}, "", url.toString());
    },
    [task.id],
  );

  const isArchived = task.archived;
  const attachmentCount = task.attachment_count;
  const commentCount = task.comment_count;
  const coverImagePath = task.cover_image_path;

  // Close lightbox on Escape
  const closeLightbox = useCallback(() => setCoverPreviewOpen(false), []);
  useEffect(() => {
    if (!coverPreviewOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeLightbox();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [coverPreviewOpen, closeLightbox]);

  // Fetch signed URL for cover image only when path changes after mount
  // (initial URL is provided server-side via batch creation)
  const prevCoverPathRef = useRef(coverImagePath);
  useEffect(() => {
    // Skip if path hasn't changed (initial render uses server-provided URL)
    if (coverImagePath === prevCoverPathRef.current && coverUrl) return;
    prevCoverPathRef.current = coverImagePath;

    if (!coverImagePath) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale cover when the path prop is removed after mount
      setCoverUrl(null);
      return;
    }
    let cancelled = false;
    const supabase = createClient();
    supabase.storage
      .from("task-attachments")
      .createSignedUrl(coverImagePath, 3600)
      .then(({ data }) => {
        if (!cancelled && data?.signedUrl) setCoverUrl(data.signedUrl);
      });
    return () => {
      cancelled = true;
    };
  }, [coverImagePath]); // eslint-disable-line react-hooks/exhaustive-deps

  const sortableData = useMemo(
    () => ({ type: "task" as const, columnId }),
    [columnId]
  );
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: task.id,
    data: sortableData,
    disabled: !!isArchived || isReadOnly,
    transition: {
      duration: 120,
      easing: "cubic-bezier(0.25, 1, 0.5, 1)",
    },
  });

  const style = transform
    ? { transform: CSS.Transform.toString(transform), transition }
    : undefined;

  const assigneeInitials = useMemo(
    () =>
      task.assignee ? getInitials(task.assignee.full_name) : null,
    [task.assignee],
  );

  // Derive current label display data from boardLabels prop (always up-to-date)
  // instead of task.labels snapshot (stale after label edits until full page reload)
  const currentLabels = useMemo(() => {
    const labelMap = new Map(boardLabels.map((l) => [l.id, l]));
    return task.labels
      .map((tl) => labelMap.get(tl.id))
      .filter((l): l is BoardLabel => l !== undefined);
  }, [task.labels, boardLabels]);

  return (
    <>
      <div
        ref={(node) => {
          setNodeRef(node);
          (cardRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }}
        style={style}
        data-testid={`task-card-${task.id}`}
        className={`group relative cursor-pointer overflow-hidden rounded-md border bg-background shadow-sm transition-all duration-500 ${
          highlighted
            ? "border-primary ring-2 ring-primary/50"
            : task.workflow_step_awaiting_approval > 0
              ? "border-amber-500/40 ring-1 ring-amber-500/20 shadow-[0_0_12px_rgba(251,191,36,0.2)]"
              : task.workflow_step_in_progress > 0 && task.workflow_step_started_at && (now - new Date(task.workflow_step_started_at).getTime()) < STALE_THRESHOLD_MS
                ? "border-blue-500/40 ring-1 ring-blue-500/20 animate-workflow-in-progress"
                : task.workflow_step_failed > 0
                  ? "border-l-2 border-l-red-500 border-border"
                  : task.workflow_step_in_progress > 0 && task.workflow_step_started_at && (now - new Date(task.workflow_step_started_at).getTime()) >= STALE_THRESHOLD_MS
                    ? "border-l-2 border-l-amber-500 border-border"
                    : isManuallyWorking && (now - new Date(task.working_started_at!).getTime()) < STALE_THRESHOLD_MS
                      ? "border-blue-500/40 ring-1 ring-blue-500/20 animate-workflow-in-progress"
                      : isManuallyWorking && (now - new Date(task.working_started_at!).getTime()) >= STALE_THRESHOLD_MS
                        ? "border-l-2 border-l-amber-500 border-border"
                        : "border-border"
        } ${isDragging ? "opacity-50" : ""} ${isArchived ? "border-dashed bg-muted/30" : ""}`}
        onClick={() => {
          setInitialTab(undefined);
          handleOpenChange(true);
        }}
      >
        {!isReadOnly && (
          <TaskCardMenu
            task={task}
            ideaId={ideaId}
            columnId={columnId}
            currentUserId={currentUserId}
            columnTasks={columnTasks}
          />
        )}
        {coverUrl && (
          <div
            className="h-32 w-full cursor-zoom-in"
            onClick={(e) => {
              e.stopPropagation();
              setCoverPreviewOpen(true);
            }}
          >
            <img
              src={coverUrl}
              alt=""
              className={`h-full w-full object-cover ${isArchived ? "opacity-60 grayscale" : ""}`}
            />
          </div>
        )}
        <div className="flex items-start gap-2 p-3">
          {!isArchived && !isReadOnly && (
            <button
              data-testid="task-drag-handle"
              className="-ml-2 -mt-1 cursor-grab p-2 text-muted-foreground opacity-100 transition-opacity sm:-ml-0.5 sm:-mt-0.5 sm:p-0.5 sm:opacity-0 sm:group-hover:opacity-100 active:cursor-grabbing touch-none"
              {...attributes}
              {...listeners}
              onClick={(e) => e.stopPropagation()}
            >
              <GripVertical className="h-4 w-4" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            {/* Labels */}
            {currentLabels.length > 0 && (
              <div className="mb-1.5">
                {isReadOnly ? (
                  <TaskLabelBadges labels={currentLabels} />
                ) : (
                  <LabelPicker
                    boardLabels={boardLabels}
                    taskLabels={currentLabels}
                    taskId={task.id}
                    ideaId={ideaId}
                    currentUserId={currentUserId}
                  >
                    <div onClick={(e) => e.stopPropagation()} className="cursor-pointer">
                      <TaskLabelBadges labels={currentLabels} />
                    </div>
                  </LabelPicker>
                )}
              </div>
            )}

            <p className={`text-sm font-medium leading-snug ${isArchived ? "text-muted-foreground" : ""}`}>
              {highlightQuery ? <HighlightedText text={task.title} query={highlightQuery} /> : task.title}
            </p>

            {task.description && (
              <p className="mt-1 text-xs text-muted-foreground line-clamp-2">
                {highlightQuery ? <HighlightedText text={task.description} query={highlightQuery} /> : task.description}
              </p>
            )}

            {/* Metadata row */}
            <div className="mt-2 flex items-center gap-2">
              <div className="flex flex-1 flex-wrap items-center gap-1.5 min-w-0">
                {task.task_number > 0 && (
                  <span
                    className="text-[10px] font-medium font-mono text-muted-foreground"
                    data-testid="card-number"
                  >
                    #{task.task_number}
                  </span>
                )}
                {isArchived && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    <Archive className="h-3 w-3" />
                    Archived
                  </span>
                )}
                {task.due_date && <DueDateBadge dueDate={task.due_date} />}
                {/* Open suggestion — shows alongside a run when one is attached
                    (a mismatch flag), or on its own when there's no run yet. */}
                {suggestion && (
                  <SuggestionBadge suggestion={suggestion} hasRun={task.workflow_step_total > 0} />
                )}
                {task.workflow_step_total > 0 && (
                  <WorkflowStatusBadge task={task} isWiring={isWiring} />
                )}
                {shouldShowNoWorkflowBadge({
                  workflowStepTotal: task.workflow_step_total,
                  hasSuggestion: !!suggestion,
                  isArchived: !!isArchived,
                  columnIsDone,
                  isWiring,
                }) && <NoWorkflowBadge />}
                {isManuallyWorking && (() => {
                  const elapsed = now - new Date(task.working_started_at!).getTime();
                  const isStale = elapsed >= STALE_THRESHOLD_MS;
                  const hours = Math.floor(elapsed / (60 * 60 * 1000));
                  const timeLabel = hours >= 24 ? `${Math.floor(hours / 24)}d` : `${hours}h`;
                  return (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          isStale
                            ? "border border-amber-500/25 bg-amber-500/10 text-amber-400"
                            : "border border-blue-500/25 bg-blue-500/15 text-blue-400"
                        }`}>
                          {isStale ? null : <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />}
                          <span className="truncate min-w-0">
                            {task.assignee?.full_name ?? "Agent"} {isStale ? `stale (${timeLabel})` : "working"}
                          </span>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        {task.assignee?.full_name ?? "Agent"} {isStale ? `has been working for ${timeLabel} — may be stuck` : "is actively working on this task"}
                      </TooltipContent>
                    </Tooltip>
                  );
                })()}
                {!!attachmentCount && attachmentCount > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-medium text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInitialTab("files");
                          handleOpenChange(true);
                        }}
                      >
                        <Paperclip className="h-3 w-3" />
                        {attachmentCount}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>Attachments</TooltipContent>
                  </Tooltip>
                )}
                {!!commentCount && commentCount > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-medium text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInitialTab("comments");
                          handleOpenChange(true);
                        }}
                      >
                        <MessageSquare className="h-3 w-3" />
                        {commentCount}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>Comments</TooltipContent>
                  </Tooltip>
                )}
              </div>
              {task.assignee && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="relative">
                      {(() => {
                        const ac = task.assignee.is_bot ? getRoleColor(botRoles?.[task.assignee.id]) : null;
                        return (
                          <Avatar className="h-5 w-5">
                            <AvatarImage src={task.assignee.avatar_url ?? undefined} />
                            <AvatarFallback className={`text-[10px] ${ac ? `${ac.avatarBg} ${ac.avatarText}` : ""}`}>{assigneeInitials}</AvatarFallback>
                          </Avatar>
                        );
                      })()}
                      {task.assignee.is_bot && (
                        <Bot className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 text-primary" />
                      )}
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    {task.assignee.full_name ?? "Assigned"}
                    {task.assignee.is_bot
                      ? ` (${botRoles?.[task.assignee.id] ?? "Agent"})`
                      : ""}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>

            {/* Active agent row — shown when an agent is working on a step */}
            {task.workflow_active_agent_name && task.workflow_step_in_progress > 0 && (
              <div className="mt-1.5 flex items-center gap-1.5 border-t border-border/50 pt-1.5">
                <Bot className="h-3 w-3 shrink-0 text-blue-400" />
                <span className="text-[10px] text-muted-foreground">{task.workflow_active_agent_name}</span>
              </div>
            )}
          </div>
        </div>
      </div>
      {detailOpen && (
        <TaskDetailDialog
          open={detailOpen}
          onOpenChange={handleOpenChange}
          task={task}
          ideaId={ideaId}
          boardLabels={boardLabels}
          teamMembers={teamMembers}
          currentUserId={currentUserId}
          initialTab={initialTab}
          ideaAgents={ideaAgents}
          isReadOnly={isReadOnly}
          canUseAi={canUseAi}
          hasByokKey={hasByokKey}
          starterCredits={starterCredits}

        />
      )}
      {/* Cover image lightbox */}
      {coverPreviewOpen && coverUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80"
          onClick={() => setCoverPreviewOpen(false)}
        >
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-4 top-4 text-white hover:bg-white/20"
            onClick={() => setCoverPreviewOpen(false)}
          >
            <X className="h-5 w-5" />
          </Button>
          <img
            src={coverUrl}
            alt=""
            className="max-h-[80vh] max-w-[90vw] rounded-lg object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
});
