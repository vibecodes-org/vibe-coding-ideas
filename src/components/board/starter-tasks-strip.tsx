"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import { Check, Loader2, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { logger } from "@/lib/logger";
import { refreshBoard } from "./board-refresh-registry";
import {
  STARTER_RUN_COLUMNS,
  STARTER_TASKS_MAX_ATTEMPTS,
  effectiveStarterStatus,
  starterFailureText,
  type StarterRun,
  type StarterRunStatus,
} from "@/lib/starter-tasks";

// Card 34c59f67: strip above the board while the AI writes the starter tasks in
// the background. Same shape as the other board strips (UnmeasuredCostBanner).

const POLL_MS = 15_000;

interface StarterTasksStripProps {
  ideaId: string;
  initialRun: StarterRun | null;
  currentUserId: string;
  /** Tells the board what the strip is showing, so it can hold back the empty-board pop-up. */
  onStatusChange?: (status: StarterRunStatus | null) => void;
  className?: string;
}

const STYLES = {
  generating: {
    bg: "bg-violet-500/[0.05]",
    border: "border-violet-500/[0.22]",
    iconBg: "bg-violet-500/[0.14] text-violet-400",
  },
  done: {
    bg: "bg-emerald-500/[0.05]",
    border: "border-emerald-500/20",
    iconBg: "bg-emerald-500/[0.14] text-emerald-400",
  },
  failed: {
    bg: "bg-amber-500/[0.04]",
    border: "border-amber-500/15",
    iconBg: "bg-amber-500/10",
  },
};
const FAILED_BTN = "bg-amber-500/10 border-amber-500/30 text-amber-400 hover:bg-amber-500/20";

function getDismissKey(ideaId: string) {
  return `starter-tasks-strip-dismissed-${ideaId}`;
}

// sessionStorage can be blocked: a failed read just means "not dismissed".
function readDismissed(ideaId: string): boolean {
  try {
    return sessionStorage.getItem(getDismissKey(ideaId)) === "1";
  } catch {
    return false;
  }
}

export function StarterTasksStrip({
  ideaId,
  initialRun,
  currentUserId,
  onStatusChange,
  className,
}: StarterTasksStripProps) {
  const [run, setRun] = useState<StarterRun | null>(initialRun);
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // The "ready" strip only shows when this page view watched the run finish.
  const [sawGenerating, setSawGenerating] = useState(false);
  const refreshedForDoneRef = useRef(false);

  const status = effectiveStarterStatus(run, now);

  useEffect(() => {
    setDismissed(readDismissed(ideaId));
  }, [ideaId]);

  useEffect(() => {
    if (status === "generating") {
      setSawGenerating(true);
      refreshedForDoneRef.current = false;
    }
  }, [status]);

  // Tell the board what we are showing (it holds back the empty-board pop-up while generating).
  useEffect(() => {
    onStatusChange?.(dismissed && status !== "generating" ? null : status);
  }, [status, dismissed, onStatusChange]);

  const readRun = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("starter_task_runs")
      .select(STARTER_RUN_COLUMNS)
      .eq("idea_id", ideaId)
      .maybeSingle();
    if (error) {
      logger.warn("Starter tasks strip: could not read the run", { ideaId, error: error.message });
      return;
    }
    if (data) setRun(data as StarterRun);
  }, [ideaId]);

  // Live updates to the run row, plus a safety-net poll while it is generating.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`starter-tasks-${ideaId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "starter_task_runs", filter: `idea_id=eq.${ideaId}` },
        (payload) => {
          if (payload.eventType === "DELETE") return;
          setRun(payload.new as StarterRun);
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [ideaId]);

  useEffect(() => {
    if (status !== "generating") return;
    const id = setInterval(() => {
      setNow(Date.now());
      void readRun();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [status, readRun]);

  // When the run turns done, reload the cards once in case a new-card event was missed.
  useEffect(() => {
    if (status === "done" && sawGenerating && !refreshedForDoneRef.current) {
      refreshedForDoneRef.current = true;
      refreshBoard(ideaId).catch((err) => {
        logger.warn("Starter tasks strip: board refresh failed", {
          ideaId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }, [status, sawGenerating, ideaId]);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    try {
      sessionStorage.setItem(getDismissKey(ideaId), "1");
    } catch {
      // Blocked storage: the strip is hidden for this page view only.
    }
  }, [ideaId]);

  const handleRetry = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      const res = await fetch("/api/onboarding/starter-tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ideaId }),
      });
      if (res.status === 202) {
        const body = (await res.json().catch(() => ({}))) as { attempts?: number };
        setRun((prev) => ({
          status: "generating",
          attempts: body.attempts ?? (prev?.attempts ?? 0) + 1,
          task_count: null,
          error: null,
          started_at: new Date().toISOString(),
          user_id: prev?.user_id ?? currentUserId,
        }));
        setNow(Date.now());
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      toast.error(body.error ?? "Couldn't start writing your starter tasks. Please try again.");
      // The row may have moved on (for example it is already running): show what is true.
      void readRun();
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setRetrying(false);
    }
  }, [retrying, ideaId, currentUserId, readRun]);

  if (!run || !status) return null;
  if (status === "done" && !sawGenerating) return null;
  if (dismissed && status !== "generating") return null;

  const styles = STYLES[status];
  const isOwner = run.user_id === currentUserId;
  const triesLeft = run.attempts < STARTER_TASKS_MAX_ATTEMPTS;
  const canRetry = status === "failed" && isOwner && triesLeft;

  let title: string;
  let detail: string;
  let icon: React.ReactNode;
  let ariaLabel: string;
  if (status === "generating") {
    title = "Writing your starter tasks...";
    detail =
      "They'll appear on this board by themselves, usually within a minute. You can look around or leave this page; the AI keeps going.";
    icon = <Loader2 className="h-4 w-4 animate-spin" />;
    ariaLabel = "Writing starter tasks";
  } else if (status === "done") {
    const n = run.task_count ?? 0;
    title = `Your ${n} starter ${n === 1 ? "task is" : "tasks are"} ready`;
    detail = "Each one already has its workflow steps and agents. Open any task to see them.";
    icon = <Check className="h-4 w-4" />;
    ariaLabel = "Starter tasks ready";
  } else {
    title = "Couldn't write your starter tasks";
    detail =
      !isOwner || triesLeft
        ? starterFailureText(run.error)
        : "Use AI Generate Tasks at the top of the board, or add your own tasks.";
    icon = <span aria-hidden="true">{"⚠️"}</span>;
    ariaLabel = "Starter tasks failed";
  }

  return (
    <div className={cn("shrink-0", className)}>
      <div
        className={cn(
          "flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3",
          styles.bg,
          styles.border
        )}
        role="status"
        aria-label={ariaLabel}
      >
        <div
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm",
            styles.iconBg
          )}
          aria-hidden="true"
        >
          {icon}
        </div>

        <div className="min-w-0 flex-1 basis-60">
          <div className="text-sm font-semibold">{title}</div>
          <div className="text-xs text-muted-foreground">{detail}</div>
        </div>

        {status !== "generating" && (
          <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
            {canRetry && (
              <Button
                size="sm"
                variant="outline"
                className={cn("h-7 text-xs", FAILED_BTN)}
                onClick={handleRetry}
                disabled={retrying}
              >
                {retrying ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RotateCw className="h-3 w-3" />
                )}{" "}
                Try again
              </Button>
            )}
            {!canRetry && (
              <button
                onClick={handleDismiss}
                className="ml-auto text-muted-foreground/60 hover:text-muted-foreground transition-colors p-0.5 sm:ml-0"
                aria-label="Dismiss starter tasks message"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
