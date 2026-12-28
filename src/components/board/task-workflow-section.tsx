"use client";

import { useState, useEffect, useRef, useCallback, useContext, useMemo } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { HelpLink } from "@/components/shared/help-link";
import {
  Check,
  Loader2,
  XCircle,
  Clock,
  CircleDot,
  ChevronRight,
  Play,
  RotateCcw,
  AlertTriangle,
  Workflow,
  X,
  SkipForward,
  MoreHorizontal,
  Trash2,
  FileText,
  MessageSquare,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { createClient } from "@/lib/supabase/client";
import { logger } from "@/lib/logger";
import { flaggedRuns, type UnmeasuredAlertRow } from "@/lib/step-cost/unmeasured-alert";
import {
  approveWorkflowStep,
  retryWorkflowStep,
  startWorkflowStep,
  failWorkflowStep,
  skipWorkflowStep,
  resetWorkflow,
  removeWorkflow,
} from "@/actions/workflow";
import { applyWorkflowTemplate, listWorkflowTemplates, rematchWorkflowAgents } from "@/actions/workflow-templates";
import { StepDetailDialog } from "./step-detail-dialog";
import { WorkflowSuggestionPanel } from "./workflow-suggestion-panel";
import { TaskAutoOpenContext } from "./kanban-board";
import { switchBoardTab } from "@/lib/board-tab-nav";
import { ApprovalLockIcon } from "./approval-lock-icon";
import { ModelTierBadge } from "@/components/shared/model-tier-select";
import { splitRunsByRecency } from "@/lib/workflow-current-run";
import type { TaskWorkflowStep, WorkflowRun, WorkflowTemplate } from "@/types";

/** Map a role string to a color class for the role badge. */
export function getRoleBadgeClasses(role: string): string {
  const r = role.toLowerCase();
  if (/\bba\b|business|analyst|product|pm\b/.test(r))
    return "bg-blue-500/15 text-blue-400 border-blue-500/25";
  if (/\bux\b|design|ui\b|front|css/.test(r))
    return "bg-pink-500/15 text-pink-400 border-pink-500/25";
  if (/\bdev\b|engineer|code|back|full/.test(r))
    return "bg-violet-500/15 text-violet-400 border-violet-500/25";
  if (/\bqa\b|test|quality/.test(r))
    return "bg-cyan-500/15 text-cyan-400 border-cyan-500/25";
  if (/\bhuman\b|review|approv|manual/.test(r))
    return "bg-amber-500/15 text-amber-400 border-amber-500/25";
  return "bg-zinc-500/15 text-zinc-400 border-zinc-500/25";
}

const STATUS_CONFIG = {
  pending: {
    numBg: "bg-muted",
    numText: "text-muted-foreground",
    border: "border-border",
    badgeCls: "bg-zinc-500/15 text-zinc-400 border-zinc-500/25",
    label: "Pending",
    icon: Clock,
  },
  in_progress: {
    numBg: "bg-blue-500/20",
    numText: "text-blue-400",
    border: "border-blue-500/30",
    badgeCls: "bg-blue-500/15 text-blue-400 border-blue-500/25",
    label: "In Progress",
    icon: Loader2,
  },
  completed: {
    numBg: "bg-emerald-500/20",
    numText: "text-emerald-400",
    border: "border-emerald-500/30",
    badgeCls: "bg-emerald-500/15 text-emerald-400 border-emerald-500/25",
    label: "Done",
    icon: Check,
  },
  failed: {
    numBg: "bg-red-500/20",
    numText: "text-red-400",
    border: "border-red-500/30",
    badgeCls: "bg-red-500/15 text-red-400 border-red-500/25",
    label: "Failed",
    icon: XCircle,
  },
  awaiting_approval: {
    numBg: "bg-amber-500/20",
    numText: "text-amber-400",
    border: "border-amber-500/30",
    badgeCls: "bg-amber-500/15 text-amber-400 border-amber-500/25",
    label: "Awaiting Approval",
    icon: CircleDot,
  },
  skipped: {
    numBg: "bg-zinc-500/20",
    numText: "text-zinc-500",
    border: "border-zinc-500/30",
    badgeCls: "bg-zinc-500/15 text-zinc-500 border-zinc-500/25",
    label: "Skipped",
    icon: SkipForward,
  },
} as const;

const RUN_STATUS_BADGE: Record<WorkflowRun["status"], { cls: string; label: string }> = {
  pending: { cls: "bg-zinc-500/15 text-zinc-400 border-zinc-500/25", label: "Pending" },
  running: { cls: "bg-blue-500/15 text-blue-400 border-blue-500/25", label: "Running" },
  paused: { cls: "bg-amber-500/15 text-amber-400 border-amber-500/25", label: "Paused" },
  completed: { cls: "bg-emerald-500/15 text-emerald-400 border-emerald-500/25", label: "Completed" },
  failed: { cls: "bg-red-500/15 text-red-400 border-red-500/25", label: "Failed" },
};

function WorkflowStepRow({
  step,
  number,
  readOnly,
  earlier = false,
  isActionLoading,
  onOpen,
  onRetry,
}: {
  step: TaskWorkflowStep;
  number: number;
  readOnly: boolean;
  earlier?: boolean;
  isActionLoading: boolean;
  onOpen: () => void;
  onRetry: () => void;
}) {
  const config = STATUS_CONFIG[step.status];
  return (
    <div
      className={`group flex items-center gap-3 rounded-md border ${config.border} bg-muted/30 px-3 ${earlier ? "py-2 opacity-75 hover:opacity-100" : "py-2.5"} cursor-pointer transition-colors hover:bg-muted/60`}
      onClick={onOpen}
    >
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${config.numBg} text-xs font-semibold ${config.numText}`}
      >
        {step.status === "completed" ? (
          <Check className="h-3.5 w-3.5" />
        ) : step.status === "skipped" ? (
          <SkipForward className="h-3.5 w-3.5" />
        ) : (
          number
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">
        {step.title}
      </span>

      {/* Inline action buttons — shown on hover for key statuses */}
      {!readOnly && step.status === "failed" && (
        <Button
          size="sm"
          variant="ghost"
          className="h-6 gap-1 px-2 text-xs opacity-0 group-hover:opacity-100 transition-opacity"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
          disabled={isActionLoading}
        >
          {isActionLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
          Retry
        </Button>
      )}

      {step.output && (
        <span className="shrink-0 text-blue-400" title="Has output">
          <FileText className="h-3.5 w-3.5" />
        </span>
      )}
      {(step.comment_count ?? 0) > 0 && (
        <span className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground" title={`${step.comment_count} comment${step.comment_count === 1 ? "" : "s"}`}>
          <MessageSquare className="h-3 w-3" />
          {step.comment_count}
        </span>
      )}

      <ModelTierBadge
        tier={step.model_tier}
        effort={step.effort_override}
        executedModel={step.executed_model}
        tierHonored={step.tier_honored}
      />
      {step.agent_role && (
        <Badge
          variant="outline"
          className={`shrink-0 text-[10px] ${getRoleBadgeClasses(step.agent_role)}`}
        >
          {step.agent_role}
        </Badge>
      )}
      <Badge
        variant="outline"
        className={`shrink-0 text-[10px] ${config.badgeCls}`}
      >
        {step.status === "in_progress" && (
          <Loader2 className="mr-1 h-2.5 w-2.5 animate-spin" />
        )}
        {step.status === "completed" && (
          <Check className="mr-1 h-2.5 w-2.5" />
        )}
        {step.status === "failed" && (
          <XCircle className="mr-1 h-2.5 w-2.5" />
        )}
        {config.label}
      </Badge>
      {step.human_check_required && <ApprovalLockIcon />}
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
    </div>
  );
}

interface TaskWorkflowSectionProps {
  taskId: string;
  /** The card's short number, shown in the step pop-up. */
  taskNumber?: number;
  ideaId: string;
  isReadOnly?: boolean;
  /** Closes the card, so a link to another board tab can show that tab. */
  onRequestClose?: () => void;
}

export function TaskWorkflowSection({
  taskId,
  taskNumber,
  ideaId,
  isReadOnly = false,
  onRequestClose,
}: TaskWorkflowSectionProps) {
  // Card #443: links to the AI Team / Workflows tabs close the card first,
  // then switch tab (a ?tab= link changed the address but not the tab).
  const goToTab = (tab: "workflows" | "agents") => {
    onRequestClose?.();
    switchBoardTab(tab);
  };
  const [steps, setSteps] = useState<TaskWorkflowStep[] | null>(null);
  const [runs, setRuns] = useState<Array<WorkflowRun & { template_name?: string }>>([]);
  const [showEarlier, setShowEarlier] = useState(false);
  // Card fe1896ee: finished attempts with no cost recorded, for the note under the template name.
  const [unmeasuredRows, setUnmeasuredRows] = useState<UnmeasuredAlertRow[]>([]);
  const [loading, setLoading] = useState(true);
  // Track the OPEN step by id, not by a captured object — the dialog then always
  // renders the freshest copy from `steps`, so an edit saved inside the dialog
  // (or any realtime update) shows immediately instead of the pre-edit snapshot.
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Apply workflow state
  const [templates, setTemplates] = useState<WorkflowTemplate[] | null>(null);
  const [showApply, setShowApply] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [applying, setApplying] = useState(false);

  // Inline action loading state
  const [actionStepId, setActionStepId] = useState<string | null>(null);

  // Workflow reset/remove confirmation
  const [confirmAction, setConfirmAction] = useState<"reset" | "remove" | null>(null);
  const [workflowActionLoading, setWorkflowActionLoading] = useState(false);

  // Track whether we've already attempted a rematch for this task to avoid loops
  const rematchAttemptedRef = useRef(false);

  // Auto-open a specific step when arriving via ?stepId= deep link
  const { autoOpenStepId, onStepAutoOpened } = useContext(TaskAutoOpenContext);
  const autoOpenStepHandledRef = useRef(false);

  const supabaseRef = useRef(createClient());

  // Derived from the live `steps` list so it re-syncs on every refetch.
  const selectedStep = selectedStepId
    ? steps?.find((s) => s.id === selectedStepId) ?? null
    : null;

  // The card shows only its live (newest) run; earlier runs sit behind a
  // read-only disclosure. Same recency rule as get_task / claim_next_step.
  const { liveKey, live: liveSteps, earlier: earlierGroups } = useMemo(
    () => splitRunsByRecency(steps ?? []),
    [steps]
  );
  const run = useMemo(() => runs.find((r) => r.id === liveKey) ?? null, [runs, liveKey]);
  const earlierRuns = useMemo(
    () =>
      earlierGroups.map((g) => ({
        key: g.runKey,
        steps: g.steps,
        run: runs.find((r) => r.id === g.runKey) ?? null,
      })),
    [earlierGroups, runs]
  );
  const selectedIsEarlier = !!selectedStep && !liveSteps.some((s) => s.id === selectedStep.id);

  // Only the live (newest) run is flagged here; records on earlier runs don't count.
  const unmeasuredNote = useMemo(
    () => (liveKey ? flaggedRuns(unmeasuredRows.filter((r) => r.run_id === liveKey))[0] ?? null : null),
    [unmeasuredRows, liveKey]
  );

  const fetchData = useCallback(async () => {
    const supabase = supabaseRef.current;
    const [stepsRes, runRes] = await Promise.all([
      supabase
        .from("task_workflow_steps")
        .select("*")
        .eq("task_id", taskId)
        .order("step_order", { ascending: true }),
      supabase
        .from("workflow_runs")
        .select("*, workflow_templates(name)")
        .eq("task_id", taskId)
        .order("created_at", { ascending: false }),
    ]);

    if (stepsRes.data) setSteps(stepsRes.data);
    else setSteps([]);
    setRuns(
      (runRes.data ?? []).map((r) => {
        const templateData = r.workflow_templates as { name: string } | null;
        return {
          ...r,
          template_name: templateData?.name ?? undefined,
          workflow_templates: undefined,
        } as WorkflowRun & { template_name?: string };
      })
    );
    // Hint only: a failed read shows no note and no toast. This is the one deliberate
    // exception to "never fail silently", because nothing here is an action; it is logged.
    const runIds = (runRes.data ?? []).map((r) => r.id);
    if (runIds.length > 0) {
      try {
        const { data, error } = await supabase
          .from("workflow_step_unmeasured")
          .select("run_id, kind, reason, created_at")
          .in("run_id", runIds);
        if (error) {
          logger.warn("Unmeasured-cost note read failed", { taskId, message: error.message });
          setUnmeasuredRows([]);
        } else {
          setUnmeasuredRows((data ?? []) as UnmeasuredAlertRow[]);
        }
      } catch (err) {
        logger.warn("Unmeasured-cost note read failed", { taskId, message: String(err) });
        setUnmeasuredRows([]);
      }
    } else {
      setUnmeasuredRows([]);
    }
    setLoading(false);
  }, [taskId]);

  useEffect(() => {
    fetchData();

    const supabase = supabaseRef.current;
    const channel = supabase
      .channel(`workflow-steps-${taskId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "task_workflow_steps", filter: `task_id=eq.${taskId}` },
        () => { fetchData(); }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "workflow_runs", filter: `task_id=eq.${taskId}` },
        () => { fetchData(); }
      )
      .subscribe();

    return () => { channel.unsubscribe(); };
  }, [taskId, fetchData]);

  // Auto-rematch: if there are unmatched pending steps, trigger a rematch once
  // This catches cases where the background after() rematch failed or hasn't run yet
  useEffect(() => {
    if (loading || rematchAttemptedRef.current) return;
    const unmatched = liveSteps.filter(
      (s) => s.agent_role && !s.bot_id && s.status === "pending"
    );
    if (unmatched.length === 0) return;
    rematchAttemptedRef.current = true;
    rematchWorkflowAgents(taskId)
      .then(() => fetchData())
      .catch(() => { /* silently ignore — warning will still show */ });
  }, [loading, liveSteps, taskId, fetchData]);

  // Reset rematch flag when task changes
  useEffect(() => {
    rematchAttemptedRef.current = false;
  }, [taskId]);

  // Auto-open the step dialog when arriving via ?stepId= deep link from the
  // dashboard My Agents panel. Only fire once per mount to avoid re-opening
  // after the user manually closes the dialog.
  useEffect(() => {
    if (!autoOpenStepId) {
      // Used up: asking for the step again, with this window still open, opens it again.
      autoOpenStepHandledRef.current = false;
      return;
    }
    if (!steps || autoOpenStepHandledRef.current) return;
    const target = steps.find((s) => s.id === autoOpenStepId);
    if (!target) return;
    autoOpenStepHandledRef.current = true;
    if ((target.run_id ?? null) !== liveKey) setShowEarlier(true);
    setSelectedStepId(target.id);
    onStepAutoOpened();
  }, [autoOpenStepId, steps, liveKey, onStepAutoOpened]);

  // Load templates when user opens apply UI
  useEffect(() => {
    if (!showApply || templates !== null) return;
    listWorkflowTemplates(ideaId)
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, [showApply, ideaId, templates]);

  async function handleApplyTemplate() {
    if (!selectedTemplateId) return;
    setApplying(true);
    try {
      await applyWorkflowTemplate(taskId, selectedTemplateId);
      toast.success("Workflow applied");
      setShowApply(false);
      setSelectedTemplateId("");
      await fetchData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to apply workflow");
    } finally {
      setApplying(false);
    }
  }

  async function handleInlineAction(
    stepId: string,
    action: "approve" | "retry" | "start" | "fail" | "skip"
  ) {
    setActionStepId(stepId);
    try {
      switch (action) {
        case "approve":
          await approveWorkflowStep(stepId);
          toast.success("Step approved");
          break;
        case "retry":
          await retryWorkflowStep(stepId);
          toast.success("Step reset for retry");
          break;
        case "start":
          await startWorkflowStep(stepId);
          toast.success("Step started");
          break;
        case "fail":
          await failWorkflowStep(stepId);
          toast.success("Step marked as failed");
          break;
        case "skip":
          await skipWorkflowStep(stepId);
          toast.success("Step skipped");
          break;
      }
      await fetchData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    } finally {
      setActionStepId(null);
    }
  }

  async function handleWorkflowAction(action: "reset" | "remove") {
    if (!run) return;
    setWorkflowActionLoading(true);
    try {
      if (action === "reset") {
        await resetWorkflow(run.id);
        toast.success("Workflow reset — all steps are now pending");
      } else {
        await removeWorkflow(run.id);
        toast.success("Workflow removed");
      }
      await fetchData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    } finally {
      setWorkflowActionLoading(false);
      setConfirmAction(null);
    }
  }

  const noWorkflow = !loading && liveSteps.length === 0;

  // Agent match feedback: count live-run steps with no bot assigned
  const unmatchedSteps = liveSteps.filter(
    (s) => s.agent_role && !s.bot_id && s.status === "pending"
  );

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-4">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        <span className="text-xs text-muted-foreground">Loading workflow...</span>
      </div>
    );
  }

  // No workflow — show "Apply Workflow" CTA (for non-read-only users)
  if (noWorkflow) {
    if (isReadOnly) return null;

    return (
      <>
        <div className="space-y-3">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">Workflow <HelpLink href="/guide/workflows" tooltip="How workflows work" /></h3>
          <WorkflowSuggestionPanel
            taskId={taskId}
            ideaId={ideaId}
            isReadOnly={isReadOnly}
            onResolved={fetchData}
          />
          {showApply && templates !== null && templates.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              This board has no workflows yet.{" "}
              <button
                type="button"
                onClick={() => goToTab("workflows")}
                className="text-violet-400 underline-offset-2 hover:underline"
              >
                Open the Workflows tab
              </button>
            </p>
          ) : showApply ? (
            <div className="space-y-2">
              <Select value={selectedTemplateId} onValueChange={setSelectedTemplateId}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Select a template..." />
                </SelectTrigger>
                <SelectContent>
                  {templates === null ? (
                    <SelectItem value="__loading" disabled>Loading...</SelectItem>
                  ) : (
                    templates.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name} ({(t.steps as unknown[]).length} steps)
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-xs"
                  onClick={handleApplyTemplate}
                  disabled={!selectedTemplateId || applying}
                >
                  {applying ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  Apply
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs"
                  onClick={() => { setShowApply(false); setSelectedTemplateId(""); }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs border-primary/50 text-primary hover:bg-primary/10"
              onClick={() => setShowApply(true)}
            >
              <Workflow className="h-3.5 w-3.5" />
              Apply Workflow
            </Button>
          )}
        </div>
        <Separator />
      </>
    );
  }

  const dialogSteps = selectedStep && selectedIsEarlier
    ? earlierRuns.find((er) => er.steps.some((x) => x.id === selectedStep.id))?.steps ?? []
    : liveSteps;
  const stepNumberInRun = selectedStep ? dialogSteps.findIndex((x) => x.id === selectedStep.id) + 1 : 0;
  const earlierCount = earlierRuns.length;
  const completedCount = liveSteps.filter((s) => s.status === "completed" || s.status === "skipped").length;
  const totalCount = liveSteps.length;

  return (
    <>
      <div className="space-y-3">
        <WorkflowSuggestionPanel
          taskId={taskId}
          ideaId={ideaId}
          isReadOnly={isReadOnly}
          onResolved={fetchData}
        />
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">Workflow</h3>
            <HelpLink href="/guide/workflows" tooltip="How workflows work" />
            {run && (
              <Badge
                variant="outline"
                className={`text-[10px] ${RUN_STATUS_BADGE[run.status].cls}`}
              >
                {RUN_STATUS_BADGE[run.status].label}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {completedCount} of {totalCount} steps completed
            </span>
            {!isReadOnly && run && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-6 w-6">
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setConfirmAction("reset")}>
                    <RotateCcw className="mr-2 h-3.5 w-3.5" />
                    Reset Workflow
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-destructive"
                    onClick={() => setConfirmAction("remove")}
                  >
                    <Trash2 className="mr-2 h-3.5 w-3.5" />
                    Remove Workflow
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>

        {/* Template name */}
        {run?.template_name && (
          <p className="text-xs text-muted-foreground">
            Template: {run.template_name}
          </p>
        )}

        {/* Agent match warning */}
        {unmatchedSteps.length > 0 && (
          <div className="flex items-start gap-2 rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5" />
            <p className="text-xs text-amber-400">
              {unmatchedSteps.length} step{unmatchedSteps.length > 1 ? "s have" : " has"} no
              matching agent:{" "}
              {unmatchedSteps.map((s) => s.agent_role).join(", ")}.
              Add agents with these roles on the{" "}
              <button type="button" onClick={() => goToTab("agents")} className="underline hover:text-amber-300">
                AI Team tab
              </button>
              .
            </p>
          </div>
        )}

        {/* Missing cost note (live run) */}
        {unmeasuredNote && (
          <div
            className="flex items-start gap-2 rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2"
            data-testid="unmeasured-cost-note"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5" />
            <p className="text-xs text-amber-400">
              {unmeasuredNote.count} finished step{unmeasuredNote.count > 1 ? "s" : ""} in this run{" "}
              {unmeasuredNote.count > 1 ? "have" : "has"} no cost recorded (a step that was redone counts
              each time).{" "}
              {unmeasuredNote.topReason.label.quote ? (
                <>The session said: &ldquo;{unmeasuredNote.topReason.label.quote}&rdquo;</>
              ) : (
                <>{unmeasuredNote.topReason.label.text.replace(/:$/, "")}</>
              )}
              {unmeasuredNote.otherReasons > 0 &&
                ` and ${unmeasuredNote.otherReasons} other reason${unmeasuredNote.otherReasons > 1 ? "s" : ""}`}
              .
            </p>
          </div>
        )}

        {/* Progress bar */}
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all duration-300"
            style={{ width: `${totalCount > 0 ? (completedCount / totalCount) * 100 : 0}%` }}
          />
        </div>

        {/* Step list (live run) */}
        <div className="space-y-1.5">
          {liveSteps.map((step, idx) => (
            <WorkflowStepRow
              key={step.id}
              step={step}
              number={idx + 1}
              readOnly={isReadOnly}
              isActionLoading={actionStepId === step.id}
              onOpen={() => setSelectedStepId(step.id)}
              onRetry={() => handleInlineAction(step.id, "retry")}
            />
          ))}
        </div>

        {/* Earlier runs: closed by default, read-only */}
        {earlierRuns.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={showEarlier}
              onClick={() => setShowEarlier((v) => !v)}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ChevronRight
                className={`h-3.5 w-3.5 transition-transform ${showEarlier ? "rotate-90" : ""}`}
              />
              {earlierRuns.length} earlier run{earlierRuns.length === 1 ? "" : "s"}
            </button>
            {showEarlier && (
              <div className="space-y-3 sm:rounded-md sm:border sm:border-border/60 sm:bg-background/40 sm:px-3 sm:py-2.5">
                {earlierRuns.map((er, i) => {
                  const done = er.steps.filter((s) => s.status === "completed" || s.status === "skipped").length;
                  const number = earlierRuns.length - i;
                  const started = er.run?.created_at ?? er.steps[0]?.created_at;
                  return (
                    <div key={er.key ?? "none"} className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                          <span>
                            Run {number}
                            {er.run?.template_name ? ` · ${er.run.template_name}` : ""}
                            {started ? ` · started ${format(new Date(started), "d MMM")}` : ""}
                          </span>
                          {er.run && (
                            <Badge
                              variant="outline"
                              className={`text-[10px] ${RUN_STATUS_BADGE[er.run.status].cls}`}
                            >
                              {RUN_STATUS_BADGE[er.run.status].label}
                            </Badge>
                          )}
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {done} of {er.steps.length} steps completed
                        </span>
                      </div>
                      {er.steps.map((step, idx) => (
                        <WorkflowStepRow
                          key={step.id}
                          step={step}
                          number={idx + 1}
                          readOnly
                          earlier
                          isActionLoading={false}
                          onOpen={() => setSelectedStepId(step.id)}
                          onRetry={() => {}}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      <Separator />

      {/* Step Detail Dialog */}
      {selectedStep && (
        <StepDetailDialog
          open={!!selectedStep}
          onOpenChange={(open) => { if (!open) { setSelectedStepId(null); fetchData(); } }}
          step={selectedStep}
          stepNumber={stepNumberInRun}
          ideaId={ideaId}
          cardNumber={taskNumber}
          allSteps={dialogSteps}
          isReadOnly={isReadOnly || selectedIsEarlier}
          onStepUpdated={fetchData}
        />
      )}

      {/* Reset/Remove Confirmation Dialogs */}
      <AlertDialog open={confirmAction === "reset"} onOpenChange={(open) => { if (!open) setConfirmAction(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset Workflow?</AlertDialogTitle>
            <AlertDialogDescription>
              This will reset all steps back to pending and clear any outputs. The workflow template stays applied.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={workflowActionLoading}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => handleWorkflowAction("reset")}
              disabled={workflowActionLoading}
            >
              {workflowActionLoading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
              Reset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmAction === "remove"} onOpenChange={(open) => { if (!open) setConfirmAction(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Workflow?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the workflow and all its steps from this task
              {earlierCount > 0 ? `, including ${earlierCount} earlier run${earlierCount === 1 ? "" : "s"}` : ""}. You can apply a new template afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={workflowActionLoading}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => handleWorkflowAction("remove")}
              disabled={workflowActionLoading}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {workflowActionLoading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
