"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { Markdown, type MarkdownAttachment } from "@/components/ui/markdown";
import { toast } from "sonner";
import {
  Check,
  Clock,
  Loader2,
  XCircle,
  CircleDot,
  Send,
  ChevronRight,
  Bot,
  MessageSquare,
  RotateCcw,
  Play,
  CheckCircle2,
  X,
  SkipForward,
  Pencil,
  TriangleAlert,
  CircleHelp,
  Info,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { RoleCombobox } from "@/components/ui/role-combobox";
import { StepSkillsLine } from "./step-skills-line";
import { ModelTierSelect, ModelTierBadge } from "@/components/shared/model-tier-select";
import { Textarea } from "@/components/ui/textarea";
import { formatDeliverablesText, parseDeliverablesText } from "@/lib/deliverables-text";
import { Separator } from "@/components/ui/separator";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createClient } from "@/lib/supabase/client";
import {
  startWorkflowStep,
  completeWorkflowStep,
  failWorkflowStep,
  requestStepChanges,
  approveWorkflowStep,
  retryWorkflowStep,
  skipWorkflowStep,
  updateWorkflowStep,
  addStepComment,
} from "@/actions/workflow";
import { displayName, getInitials } from "@/lib/utils";
import {
  modelTierLabel,
  tierMismatchSentence,
  TIER_ADHERENCE_DISCLOSURE,
  type ModelTierValue,
} from "@/lib/constants";
import { executedModelLabel, inferExecutedAgent } from "@/lib/executed-model";
import { antigravityIdLabel, isKnownAntigravityModel, parseAntigravityModelId } from "@/lib/antigravity-models";
import { usePlatformAgentAwareModelDefaults } from "@/hooks/use-platform-model-defaults";
import type { AgentKind } from "@/lib/platform-model-defaults";
import type { TaskWorkflowStep, WorkflowStepComment } from "@/types";
import { ApprovalLockIcon } from "./approval-lock-icon";

/**
 * P2c — the step-detail dialog's "Execution" line (design §02): the only
 * place that shows all three tier-adherence states (honored / not honored /
 * not reported). Only rendered for tiered, terminal (completed/failed) steps
 * — Auto steps made no promise, and in-flight steps have nothing to report
 * yet. Unknown is deliberately built to differ from dishonored on icon,
 * border, tint, AND words (never colour alone) so it can never read as a
 * failure — most legacy/non-reporting completions land here.
 */
const AGENT_CHIP_LABEL: Record<AgentKind, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

function AgentChip({ agent }: { agent: AgentKind }) {
  return (
    <span className="ml-1.5 inline-flex items-center rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300">
      {AGENT_CHIP_LABEL[agent]}
    </span>
  );
}

function StepExecutionLine({ step }: { step: TaskWorkflowStep }) {
  // Called unconditionally (Rules of Hooks) — cheap no-op on the early-return paths below.
  const { defaults: platformDefaults } = usePlatformAgentAwareModelDefaults();

  if (!step.model_tier) return null;
  if (step.status !== "completed" && step.status !== "failed") return null;

  const tierLabel = modelTierLabel(step.model_tier);
  const agent = inferExecutedAgent(step.executed_model);
  // Effort would go in brackets after the model (design §4), but
  // task_workflow_steps has no reported-effort column yet — that's backend
  // work out of scope here (mcp-server/telemetry is not part of this UI
  // task), so effort always reads as "not reported" for now rather than
  // guessing or fabricating a value.
  const effortSuffix = "";

  if (step.tier_honored === true) {
    const rawModel = step.executed_model ?? "unknown";
    const modelLabel = executedModelLabel(rawModel);
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs"
        aria-label={`Execution: ran on ${modelLabel}${effortSuffix}, tier honored`}
      >
        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <span className="min-w-0">
          <span className="font-medium">
            Ran on {modelLabel}
            {effortSuffix}
          </span>{" "}
          <span className="text-muted-foreground">· tier honored</span>
          {agent && <AgentChip agent={agent} />}
          <Tooltip>
            <TooltipTrigger asChild>
              <Info className="ml-1 inline h-3 w-3 cursor-help align-middle text-muted-foreground" />
            </TooltipTrigger>
            <TooltipContent className="max-w-72 text-xs">
              {/* An Antigravity tick is only given on its own records; the others are what the orchestrator said. */}
              {agent === "antigravity"
                ? `Antigravity's records show this step ran on ${antigravityIdLabel(rawModel)} — the model ${tierLabel} defaults to, or that tier's allowed fallback.`
                : `The orchestrator reported running this step on ${modelLabel}${effortSuffix} — the model ${tierLabel} defaults to, or that tier's allowed fallback. ${TIER_ADHERENCE_DISCLOSURE}`}
            </TooltipContent>
          </Tooltip>
        </span>
      </div>
    );
  }

  if (step.tier_honored === false) {
    const rawModel = step.executed_model ?? "unknown";
    const modelLabel = executedModelLabel(rawModel);
    const platformEntry = platformDefaults.defaults[step.model_tier as ModelTierValue]?.[agent ?? "claude"];
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
        aria-label={`Execution: ran on ${modelLabel}${effortSuffix}, tier not honored`}
      >
        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span className="min-w-0">
          <span className="font-medium">
            Ran on{" "}
            <em className="not-italic text-amber-500">
              {modelLabel}
              {effortSuffix}
            </em>
          </span>{" "}
          <span className="text-muted-foreground">· tier not honored</span>
          {agent && <AgentChip agent={agent} />}
          <span className="block text-[11px] text-muted-foreground">
            {tierMismatchSentence(step.model_tier, rawModel, platformEntry?.model, agent ?? "claude")}
          </span>
        </span>
      </div>
    );
  }

  // Antigravity says which model ran but VibeCodes couldn't check it: not a failure either.
  if (agent === "antigravity" && step.executed_model) {
    const modelLabel = executedModelLabel(step.executed_model);
    const known = isKnownAntigravityModel(parseAntigravityModelId(step.executed_model)?.model ?? step.executed_model);
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-dashed border-border px-3 py-2 text-xs"
        aria-label={`Execution: ran on ${modelLabel}, tier not confirmed`}
      >
        <CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="font-medium">Ran on {modelLabel}</span>{" "}
          <span className="text-muted-foreground">· tier not confirmed</span>
          <AgentChip agent={agent} />
          <span className="block text-[11px] text-muted-foreground">
            {known
              ? "Not a failure — Antigravity's records didn't confirm which model ran."
              : "Not a failure — VibeCodes doesn't know this model yet."}
          </span>
        </span>
      </div>
    );
  }

  // Unknown (tier_honored IS NULL): must never read as failure — different
  // icon, border style, fill, AND wording from the dishonored state above.
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-dashed border-border px-3 py-2 text-xs"
      aria-label="Execution: model not reported"
    >
      <CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="font-medium text-muted-foreground">Model not reported</span>
        <span className="block text-[11px] text-muted-foreground">
          Not a failure — the orchestrator completed this step without saying which model ran it. {TIER_ADHERENCE_DISCLOSURE}
        </span>
      </span>
    </div>
  );
}

/**
 * Persona-attestation design §C — the sibling of StepExecutionLine: whether
 * this step's subagent actually ran on the persona_prompt embedded by
 * claim_next_step (self-reported by the orchestrator). The "Skills sent" line
 * is not self-reported: claim_next_step records the skills it sent (task
 * d04408b0); steps from before that hold the agent's own report. Gated purely on
 * `persona_honored` — that column is set ONLY by complete_step/fail_step, so
 * this one null-check alone hides in-flight steps, unreported completions,
 * AND every legacy row (no model_tier equivalent to check, unlike
 * StepExecutionLine). Reuses StepExecutionLine's exact badge classes.
 */
function StepPersonaLine({ step }: { step: TaskWorkflowStep }) {
  if (step.persona_honored == null) return null;

  const skillsLine =
    step.skills_used != null ? (
      <span className="block text-[11px] text-muted-foreground">
        Skills sent: {step.skills_used.length > 0 ? step.skills_used.join(", ") : "none"}
      </span>
    ) : null;

  if (step.persona_honored === true) {
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs"
        aria-label="Persona: verbatim, adopted as assigned"
      >
        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <span className="min-w-0">
          <span className="font-medium">Persona: verbatim</span>{" "}
          <span className="text-muted-foreground">· adopted as assigned</span>
          {skillsLine}
        </span>
      </div>
    );
  }

  // Not honored — "adapted" or "none" ("not used"), both self-reported and
  // never verified (design §C truth table).
  const copy = step.persona_used === "adapted" ? "Persona: adapted" : "Persona: not used";
  const detail =
    step.persona_used === "adapted" ? "persona modified" : "ran without the assigned persona";

  return (
    <div
      className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
      aria-label={`${copy}, ${detail}`}
    >
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
      <span className="min-w-0">
        <span className="font-medium">{copy}</span>{" "}
        <span className="text-muted-foreground">· {detail}</span>
        <span className="block text-[11px] text-muted-foreground">Self-reported — not verified.</span>
        {skillsLine}
      </span>
    </div>
  );
}

/**
 * Card 24936814 — the third sibling: did this step really run in its own agent?
 * Unlike the Persona line (the agent's own claim), this comes from Claude Code,
 * which reports which agent made a board call (/api/workflow/attest). Shown
 * only once complete_step / fail_step has set `ran_in_own_agent`, so steps
 * finished before the feature show nothing. Four results, matching the
 * approved mock (docs/step-own-agent-mock.html): green confirmed, amber for a
 * different agent, amber not confirmed, grey dashed can't confirm (never a failure).
 */
export function StepOwnAgentLine({
  step,
  agentName,
}: {
  step: TaskWorkflowStep;
  agentName: string | null;
}) {
  const result = step.ran_in_own_agent;
  if (result == null) return null;

  const name = agentName ?? "its own agent";
  // Card 1138: an Antigravity step (Gemini model) is reported by the Antigravity session, not Claude Code.
  const viaAgy = /^gemini/i.test(step.executed_model ?? "");
  const reporter = viaAgy ? "Antigravity" : "Claude Code";
  const sub = "block text-[11px] text-muted-foreground";

  if (result === "confirmed") {
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs"
        aria-label={`Own agent: confirmed, ran as ${name}`}
      >
        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <span className="min-w-0">
          <span className="font-medium">Own agent: confirmed</span>{" "}
          <span className="text-muted-foreground">· ran as {name}</span>
          <span className={sub}>Reported by {reporter}, not by the agent.</span>
        </span>
      </div>
    );
  }

  if (result === "other_agent") {
    const general = !step.attested_agent_type || !step.attested_agent_type.startsWith("vc-");
    const detail = general
      ? `ran in a general helper, not ${name}`
      : `ran in another board agent, not ${name}`;
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
        aria-label={`Own agent: a different one, ${detail}`}
      >
        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span className="min-w-0">
          <span className="font-medium">Own agent: a different one</span>{" "}
          <span className="text-muted-foreground">· {detail}</span>
          <span className={sub}>Reported by {reporter}. The work was still done by a separate agent.</span>
        </span>
      </div>
    );
  }

  if (result === "not_confirmed") {
    return (
      <div
        className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
        aria-label="Own agent: not confirmed, may have been done in the main session"
      >
        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span className="min-w-0">
          <span className="font-medium">Own agent: not confirmed</span>{" "}
          <span className="text-muted-foreground">· may have been done in the main session</span>
          <span className={sub}>
            {reporter} didn&apos;t report a separate agent. An older helper, or a session without the board&apos;s agents, also shows this.
          </span>
        </span>
      </div>
    );
  }

  // cant_confirm: Codex, or a claim that named no board agent. Never a failure.
  const codex = !viaAgy && inferExecutedAgent(step.executed_model) === "codex";
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-dashed border-border px-3 py-2 text-xs"
      aria-label="Own agent: can't confirm"
    >
      <CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="font-medium text-muted-foreground">Own agent: can&apos;t confirm</span>
        {codex && <AgentChip agent="codex" />}
        <span className={sub}>
          {codex
            ? "Not a failure — Codex doesn't tell VibeCodes which agent did the work."
            : "Not a failure — this step wasn't sent to its own board agent, so there was nothing to check."}
        </span>
      </span>
    </div>
  );
}

const STATUS_CONFIG = {
  pending: {
    bg: "bg-zinc-500/10",
    border: "border-zinc-500/20",
    text: "text-zinc-400",
    label: "Pending",
    icon: Clock,
  },
  in_progress: {
    bg: "bg-blue-500/10",
    border: "border-blue-500/20",
    text: "text-blue-400",
    label: "In Progress",
    icon: Loader2,
  },
  completed: {
    bg: "bg-emerald-500/10",
    border: "border-emerald-500/20",
    text: "text-emerald-400",
    label: "Completed",
    icon: Check,
  },
  failed: {
    bg: "bg-red-500/10",
    border: "border-red-500/20",
    text: "text-red-400",
    label: "Failed",
    icon: XCircle,
  },
  awaiting_approval: {
    bg: "bg-amber-500/10",
    border: "border-amber-500/20",
    text: "text-amber-400",
    label: "Awaiting Approval",
    icon: CircleDot,
  },
  skipped: {
    bg: "bg-zinc-500/10",
    border: "border-zinc-500/20",
    text: "text-zinc-500",
    label: "Skipped",
    icon: SkipForward,
  },
} as const;

type CommentWithAuthor = WorkflowStepComment & {
  author?: {
    full_name: string | null;
    email: string | null;
    avatar_url: string | null;
    is_bot: boolean;
    bot_role?: string | null;
  } | null;
};

interface StepDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  step: TaskWorkflowStep;
  stepNumber: number;
  ideaId: string;
  /** Short number of the card this step belongs to (shown above the step title). */
  cardNumber?: number;
  allSteps?: TaskWorkflowStep[];
  isReadOnly?: boolean;
  /** Called after a successful in-dialog edit so the parent can refetch and the
   *  dialog re-renders the freshest step (not the pre-edit snapshot). */
  onStepUpdated?: () => void;
}

export function StepDetailDialog({
  open,
  onOpenChange,
  step,
  stepNumber,
  ideaId,
  cardNumber,
  allSteps = [],
  isReadOnly = false,
  onStepUpdated,
}: StepDetailDialogProps) {
  const [comments, setComments] = useState<CommentWithAuthor[]>([]);
  const [loadingComments, setLoadingComments] = useState(true);
  const [newComment, setNewComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [activeAction, setActiveAction] = useState<"complete" | "fail" | "reject" | null>(null);
  const [actionText, setActionText] = useState("");
  const [resetToStepId, setResetToStepId] = useState<string>("");
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editRole, setEditRole] = useState("");
  const [editDeliverables, setEditDeliverables] = useState("");
  const [editModelTier, setEditModelTier] = useState<string | null>(null);
  const [editEffort, setEditEffort] = useState<string | null>(null);
  const [editHumanCheck, setEditHumanCheck] = useState(false);
  const [saving, setSaving] = useState(false);
  const [assignedAgent, setAssignedAgent] = useState<{ name: string; avatar_url: string | null; role: string | null } | null>(null);
  const [agentSkillNames, setAgentSkillNames] = useState<string[] | null>(null);
  const [attachments, setAttachments] = useState<MarkdownAttachment[]>([]);
  const supabaseRef = useRef(createClient());
  const commentsEndRef = useRef<HTMLDivElement>(null);

  // Fetch assigned agent profile
  useEffect(() => {
    if (!step.bot_id) {
      setAssignedAgent(null);
      setAgentSkillNames(null);
      return;
    }
    const supabase = supabaseRef.current;
    let cancelled = false;
    // What the agent will be sent with this step (shown until the step has run)
    supabase
      .from("agent_skills")
      .select("name")
      .eq("bot_id", step.bot_id)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) toast.error("Failed to load agent skills");
        setAgentSkillNames(error || !data ? null : data.map((s) => s.name));
      });
    supabase
      .from("bot_profiles")
      .select("name, avatar_url, role")
      .eq("id", step.bot_id)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        setAssignedAgent(data ? { name: data.name ?? "Unknown", avatar_url: data.avatar_url, role: data.role } : null);
      });
    return () => { cancelled = true; };
  }, [step.bot_id]);

  // Fetch task attachments — used to linkify attachment filenames referenced
  // in the step output/comments (see Markdown's `attachments` prop).
  useEffect(() => {
    if (!open) return;

    const supabase = supabaseRef.current;
    supabase
      .from("board_task_attachments")
      .select("id, file_name, content_type, storage_path")
      .eq("task_id", step.task_id)
      .then(({ data }) => {
        setAttachments(data ?? []);
      });
  }, [open, step.task_id]);

  // Card 1145 (D6): tell the approver that a session is waiting on this step and
  // will carry on by itself. One look-up; the table only lets a person read
  // their own rows. A failed look-up just leaves the line out (it is only a hint).
  const [sessionWaiting, setSessionWaiting] = useState(false);
  useEffect(() => {
    if (!open || step.status !== "awaiting_approval") {
      setSessionWaiting(false);
      return;
    }
    let cancelled = false;
    supabaseRef.current
      .from("terminal_session_approvals")
      .select("step_id")
      .eq("step_id", step.id)
      .eq("status", "waiting")
      .limit(1)
      .then(({ data, error }) => {
        if (cancelled) return;
        setSessionWaiting(!error && (data?.length ?? 0) > 0);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step.id, step.status]);
  // On the last step of a run there is nothing to carry on with, so no promise.
  const moreStepsToDo =
    allSteps.length === 0 ||
    allSteps.some((s) => s.id !== step.id && s.status !== "completed" && s.status !== "skipped");

  // Earlier completed/in_progress steps that can be targeted for cascade rejection
  const earlierSteps = allSteps.filter(
    (s) =>
      s.id !== step.id &&
      (s.step_order ?? 0) < (step.step_order ?? 0) &&
      (s.status === "completed" || s.status === "in_progress")
  );

  const config = STATUS_CONFIG[step.status];
  const StatusIcon = config.icon;

  // Fetch comments
  useEffect(() => {
    if (!open) return;

    const supabase = supabaseRef.current;

    async function fetchComments() {
      const { data } = await supabase
        .from("workflow_step_comments")
        .select("*, users!workflow_step_comments_author_id_fkey(full_name, email, avatar_url, is_bot)")
        .eq("step_id", step.id)
        .order("created_at", { ascending: true });

      if (data) {
        // Fetch bot roles for bot authors
        const botAuthorIds = data
          .filter((c) => (c.users as { is_bot: boolean } | null)?.is_bot)
          .map((c) => c.author_id);

        let botRoles: Record<string, string | null> = {};
        if (botAuthorIds.length > 0) {
          const { data: profiles } = await supabase
            .from("bot_profiles")
            .select("id, role")
            .in("id", botAuthorIds);
          if (profiles) {
            botRoles = Object.fromEntries(profiles.map((p) => [p.id, p.role]));
          }
        }

        setComments(
          data.map((c) => {
            const user = c.users as { full_name: string | null; email: string | null; avatar_url: string | null; is_bot: boolean } | null;
            return {
              ...c,
              author: user ? { ...user, bot_role: user.is_bot ? (botRoles[c.author_id] ?? null) : null } : null,
              users: undefined,
            };
          }) as CommentWithAuthor[]
        );
      }
      setLoadingComments(false);
    }

    fetchComments();

    // Realtime subscription for comments
    const channel = supabase
      .channel(`step-comments-${step.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "workflow_step_comments",
          filter: `step_id=eq.${step.id}`,
        },
        () => { fetchComments(); }
      )
      .subscribe();

    return () => { channel.unsubscribe(); };
  }, [open, step.id]);

  // Auto-scroll to bottom when new comments arrive
  useEffect(() => {
    commentsEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [comments.length]);

  // Reset edit state when step changes
  useEffect(() => {
    setIsEditing(false);
  }, [step.id]);

  function startEditing() {
    setEditTitle(step.title);
    setEditDescription(step.description ?? "");
    setEditRole(step.agent_role ?? "");
    setEditDeliverables(formatDeliverablesText(step.expected_deliverables));
    setEditModelTier(step.model_tier ?? null);
    setEditEffort(step.model_tier ? (step.effort_override ?? null) : null);
    setEditHumanCheck(step.human_check_required);
    setIsEditing(true);
  }

  async function handleSaveEdit() {
    setSaving(true);
    try {
      const deliverables =
        editDeliverables === formatDeliverablesText(step.expected_deliverables)
          ? (step.expected_deliverables ?? [])
          : parseDeliverablesText(editDeliverables);
      await updateWorkflowStep(step.id, {
        title: editTitle,
        description: editDescription || null,
        agent_role: editRole || null,
        model_tier: editModelTier,
        effort: editModelTier ? editEffort : null,
        human_check_required: editHumanCheck,
        expected_deliverables: deliverables,
      });
      toast.success("Step updated");
      setIsEditing(false);
      onStepUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update step");
    } finally {
      setSaving(false);
    }
  }

  async function handleAddComment() {
    if (!newComment.trim()) return;
    setSubmitting(true);
    try {
      await addStepComment(step.id, ideaId, newComment.trim());
      setNewComment("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to add comment");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAction(
    action: "start" | "complete" | "fail" | "approve" | "reject" | "retry" | "skip"
  ) {
    setActionLoading(true);
    try {
      switch (action) {
        case "start":
          await startWorkflowStep(step.id);
          toast.success("Step started");
          onOpenChange(false);
          break;
        case "skip":
          await skipWorkflowStep(step.id);
          toast.success("Step skipped");
          onOpenChange(false);
          break;
        case "complete":
          await completeWorkflowStep(step.id, actionText.trim() || undefined);
          toast.success(
            step.human_check_required ? "Step submitted for approval" : "Step completed"
          );
          setActiveAction(null);
          setActionText("");
          onOpenChange(false);
          break;
        case "fail":
          await failWorkflowStep(step.id, actionText.trim() || undefined);
          toast.success("Step marked as failed");
          setActiveAction(null);
          setActionText("");
          onOpenChange(false);
          break;
        case "approve":
          await approveWorkflowStep(step.id);
          toast.success("Step approved");
          onOpenChange(false);
          break;
        case "reject": {
          const cascadeTarget = resetToStepId && resetToStepId !== "__none" ? resetToStepId : undefined;
          const rejectMessage = actionText.trim() || "Changes requested";
          // Sends the step back and restarts it: the note becomes its sent-back
          // feedback and the run keeps going (a waiting session redoes it).
          await requestStepChanges(step.id, rejectMessage, cascadeTarget);
          toast.success(
            cascadeTarget
              ? "Sent back to an earlier step. It restarts with your note."
              : "Sent back. The step restarts with your note."
          );
          onOpenChange(false);
          break;
        }
        case "retry":
          await retryWorkflowStep(step.id);
          toast.success("Step reset for retry");
          onOpenChange(false);
          break;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    } finally {
      setActionLoading(false);
    }
  }

  const commentTypeStyles: Record<string, string> = {
    output: "border-l-2 border-l-blue-500/50 bg-blue-500/5",
    failure: "border-l-2 border-l-red-500/50 bg-red-500/5",
    approval: "border-l-2 border-l-emerald-500/50 bg-emerald-500/5",
    changes_requested: "border-l-2 border-l-amber-500/50 bg-amber-500/5",
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Widen on desktop to match the task detail dialog (was sm:max-w-md / 448px —
          too narrow for step output, which is often long markdown). */}
      <DialogContent className="flex max-h-[80vh] flex-col gap-0 p-0 sm:max-w-2xl lg:max-w-3xl">
        <DialogHeader className="px-5 pt-5 pb-0">
          <DialogTitle className="sr-only">Step Details</DialogTitle>

          {/* Step number + status */}
          <div className="flex items-center gap-3">
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${config.bg} text-sm font-bold ${config.text}`}
            >
              {step.status === "completed" ? (
                <Check className="h-4 w-4" />
              ) : (
                stepNumber
              )}
            </span>
            <div className="min-w-0 flex-1">
              {cardNumber !== undefined && cardNumber > 0 && (
                <p className="font-mono text-[10px] font-medium text-muted-foreground">#{cardNumber}</p>
              )}
              <p className="truncate text-base font-semibold">{step.title}</p>
              <div className="flex items-center gap-2">
                <Badge
                  variant="outline"
                  className={`text-[10px] ${config.bg} ${config.text} ${config.border}`}
                >
                  {step.status === "in_progress" && (
                    <Loader2 className="mr-1 h-2.5 w-2.5 animate-spin" />
                  )}
                  {config.label}
                </Badge>
                {step.agent_role && (
                  <Badge variant="outline" className="text-[10px]">
                    {step.agent_role}
                  </Badge>
                )}
                <ModelTierBadge tier={step.model_tier} effort={step.effort_override} />
                {step.bot_id && assignedAgent ? (
                  <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Avatar className="h-4 w-4">
                      <AvatarImage src={assignedAgent.avatar_url ?? undefined} />
                      <AvatarFallback className="text-[8px]">
                        {assignedAgent.name[0]?.toUpperCase() ?? "?"}
                      </AvatarFallback>
                    </Avatar>
                    {assignedAgent.name}
                    {step.match_tier && step.match_tier !== "exact" && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Badge
                            variant="outline"
                            className={`cursor-help text-[10px] py-0 h-4 ${
                              step.match_tier === "ai"
                                ? "border-violet-500/30 text-violet-400"
                                : "border-amber-500/30 text-amber-400"
                            }`}
                          >
                            {step.match_tier === "ai" ? "AI matched" : "Approximate"}
                          </Badge>
                        </TooltipTrigger>
                        <TooltipContent>
                          {step.match_tier === "ai"
                            ? "Role matched by AI semantic understanding"
                            : "Matched by similar role name — verify this is correct"}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </span>
                ) : step.agent_role && !step.bot_id ? (
                  <span className="text-[11px] text-amber-400">Unassigned</span>
                ) : null}
                {step.human_check_required && <ApprovalLockIcon className="h-3 w-3" />}
              </div>
              {step.bot_id &&
                agentSkillNames &&
                (step.status === "pending" || step.status === "in_progress" || step.status === "failed") && (
                  <StepSkillsLine names={agentSkillNames} />
                )}
            </div>
            {step.status === "pending" && !isReadOnly && !isEditing && (
              <Button
                size="icon"
                variant="ghost"
                className="shrink-0 h-7 w-7"
                onClick={startEditing}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </DialogHeader>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {isEditing ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="edit-title" className="text-xs">Title</Label>
                <Input
                  id="edit-title"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="text-sm"
                  maxLength={200}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-description" className="text-xs">Description</Label>
                <Textarea
                  id="edit-description"
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="text-sm min-h-[60px] max-h-[45vh] overflow-y-auto"
                  rows={3}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-role" className="text-xs">Agent Role</Label>
                <RoleCombobox
                  value={editRole}
                  onChange={setEditRole}
                  placeholder="e.g. developer, designer"
                  maxLength={100}
                  ideaId={ideaId}
                  showHelperText
                  helperText="Matched against agents when template is applied"
                />
              </div>
              <ModelTierSelect
                variant="full"
                value={editModelTier}
                onChange={setEditModelTier}
                effort={editEffort}
                onEffortChange={setEditEffort}
              />
              <div className="space-y-1.5">
                <Label htmlFor="edit-deliverables" className="text-xs">Expected Deliverables</Label>
                <Textarea
                  id="edit-deliverables"
                  value={editDeliverables}
                  onChange={(e) => setEditDeliverables(e.target.value)}
                  className="max-h-[30vh] min-h-9 overflow-y-auto text-sm"
                  rows={1}
                  placeholder="Comma-separated, e.g. Design doc, API schema"
                />
                <p className="text-[11px] text-muted-foreground">
                  Separate items with commas or new lines.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="edit-human-check"
                  checked={editHumanCheck}
                  onCheckedChange={setEditHumanCheck}
                />
                <Label htmlFor="edit-human-check" className="text-xs">Requires human approval</Label>
              </div>
              <div className="flex gap-2 pt-1">
                <Button
                  size="sm"
                  className="text-xs"
                  onClick={handleSaveEdit}
                  disabled={saving || !editTitle.trim()}
                >
                  {saving ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                  Save
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs"
                  onClick={() => setIsEditing(false)}
                  disabled={saving}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Description */}
              {step.description && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">Description</p>
                  <p className="text-sm whitespace-pre-wrap">{step.description}</p>
                </div>
              )}

              {/* Expected Deliverables */}
              {step.expected_deliverables && step.expected_deliverables.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">Expected Deliverables</p>
                  <div className="flex flex-wrap gap-1.5">
                    {step.expected_deliverables.map((d, i) => (
                      <Badge
                        key={i}
                        variant="outline"
                        className="text-[10px] bg-violet-500/10 text-violet-400 border-violet-500/20"
                      >
                        {d}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {/* Execution — P2c self-reported tier adherence (design §02) */}
              <StepExecutionLine step={step} />
              {/* Persona — self-reported persona fidelity (design-persona-attestation §C) */}
              <StepPersonaLine step={step} />
              {/* Own agent — reported by Claude Code (card 24936814) */}
              <StepOwnAgentLine step={step} agentName={assignedAgent?.name ?? null} />

              {/* Output */}
              {step.output && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">Output</p>
                  <div className="rounded-md border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-sm prose-sm">
                    <Markdown attachments={attachments} cardLinkIdeaId={ideaId}>{step.output}</Markdown>
                  </div>
                </div>
              )}

              {/* Timestamps */}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                {step.started_at && (
                  <span>Started: {new Date(step.started_at).toLocaleString()}</span>
                )}
                {step.completed_at && (
                  <span>
                    {step.status === "failed" ? "Failed" : "Completed"}:{" "}
                    {new Date(step.completed_at).toLocaleString()}
                  </span>
                )}
              </div>
            </>
          )}

          {/* Action buttons */}
          {!isReadOnly && !isEditing && (
            <div className="flex flex-wrap gap-2">
              {step.status === "pending" && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-xs"
                    onClick={() => handleAction("start")}
                    disabled={actionLoading}
                  >
                    <Play className="h-3 w-3" />
                    Start Step
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-xs text-zinc-400 border-zinc-500/30 hover:bg-zinc-500/10"
                    onClick={() => handleAction("skip")}
                    disabled={actionLoading}
                  >
                    <SkipForward className="h-3 w-3" />
                    Skip
                  </Button>
                </>
              )}
              {step.status === "in_progress" && (
                <>
                  {activeAction === "complete" ? (
                    <div className="flex flex-col gap-2 w-full">
                      <Textarea
                        value={actionText}
                        onChange={(e) => setActionText(e.target.value)}
                        placeholder="Output / Deliverable (optional)"
                        rows={3}
                        className="text-xs min-h-[60px]"
                      />
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-xs text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                          onClick={() => handleAction("complete")}
                          disabled={actionLoading}
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {step.human_check_required ? "Submit" : "Confirm"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-xs"
                          onClick={() => { setActiveAction(null); setActionText(""); }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : activeAction === "fail" ? (
                    <div className="flex flex-col gap-2 w-full">
                      <Textarea
                        value={actionText}
                        onChange={(e) => setActionText(e.target.value)}
                        placeholder="What went wrong? (optional)"
                        rows={3}
                        className="text-xs min-h-[60px]"
                      />
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-xs text-red-400 border-red-500/30 hover:bg-red-500/10"
                          onClick={() => handleAction("fail")}
                          disabled={actionLoading}
                        >
                          <XCircle className="h-3 w-3" />
                          Confirm Failure
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-xs"
                          onClick={() => { setActiveAction(null); setActionText(""); }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5 text-xs text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                        onClick={() => setActiveAction("complete")}
                        disabled={actionLoading}
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {step.human_check_required ? "Submit for Approval" : "Complete"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5 text-xs text-red-400 border-red-500/30 hover:bg-red-500/10"
                        onClick={() => setActiveAction("fail")}
                        disabled={actionLoading}
                      >
                        <XCircle className="h-3 w-3" />
                        Fail
                      </Button>
                    </>
                  )}
                </>
              )}
              {step.status === "awaiting_approval" && (
                <>
                  {activeAction !== "reject" && (
                    <Button
                      size="sm"
                      className="gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-700"
                      onClick={() => handleAction("approve")}
                      disabled={actionLoading}
                    >
                      <Check className="h-3 w-3" />
                      Approve
                    </Button>
                  )}
                  {activeAction === "reject" ? (
                    <div className="flex flex-col gap-2 w-full">
                      <Textarea
                        value={actionText}
                        onChange={(e) => setActionText(e.target.value)}
                        placeholder="Explain what needs to change..."
                        rows={2}
                        className="text-xs min-h-[50px]"
                      />
                      {earlierSteps.length > 0 && (
                        <Select value={resetToStepId} onValueChange={setResetToStepId}>
                          <SelectTrigger className="h-7 text-xs">
                            <SelectValue placeholder="Reset pipeline to step... (optional)" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none">This step only</SelectItem>
                            {earlierSteps.map((s, i) => (
                              <SelectItem key={s.id} value={s.id}>
                                Step {(s.step_order ?? i + 1)}: {s.title}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-xs text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
                          onClick={() => {
                            if (resetToStepId === "__none") setResetToStepId("");
                            handleAction("reject");
                          }}
                          disabled={actionLoading}
                        >
                          <X className="h-3 w-3" />
                          Reject
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-xs"
                          onClick={() => { setActiveAction(null); setActionText(""); setResetToStepId(""); }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 text-xs text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
                      onClick={() => setActiveAction("reject")}
                      disabled={actionLoading}
                    >
                      <X className="h-3 w-3" />
                      Request Changes
                    </Button>
                  )}
                  {sessionWaiting && moreStepsToDo && activeAction !== "reject" && (
                    <p className="w-full text-xs text-zinc-500" data-testid="session-waiting-note">
                      The session waiting on this step will carry on by itself when you approve.
                    </p>
                  )}
                </>
              )}
              {step.status === "failed" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-xs"
                  onClick={() => handleAction("retry")}
                  disabled={actionLoading}
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry
                </Button>
              )}
            </div>
          )}

          <Separator />

          {/* Comments section */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
              <p className="text-xs font-medium text-muted-foreground">
                Comments {comments.length > 0 && `(${comments.length})`}
              </p>
            </div>

            {loadingComments ? (
              <div className="flex items-center gap-2 py-2">
                <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                <span className="text-xs text-muted-foreground">Loading...</span>
              </div>
            ) : comments.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2">No comments yet</p>
            ) : (
              <div className="space-y-2">
                {comments.map((comment) => (
                  <div
                    key={comment.id}
                    className={`rounded-md px-3 py-2 text-sm ${
                      commentTypeStyles[comment.type] ?? "bg-muted/30"
                    }`}
                  >
                    <div className="mb-1 flex items-center gap-2">
                      <Avatar className="h-4 w-4 shrink-0">
                        <AvatarImage src={comment.author?.avatar_url ?? undefined} />
                        <AvatarFallback className="text-[8px]">
                          {getInitials(displayName(comment.author))}
                        </AvatarFallback>
                      </Avatar>
                      <span
                        className="min-w-0 truncate text-xs font-medium"
                        data-testid="step-comment-author"
                        title={displayName(comment.author)}
                      >
                        {displayName(comment.author)}
                      </span>
                      {comment.author?.is_bot && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Bot
                              className="h-2.5 w-2.5 shrink-0 text-primary cursor-help"
                              data-testid="step-comment-bot-badge"
                              aria-label="Bot"
                            />
                          </TooltipTrigger>
                          <TooltipContent>
                            {comment.author.bot_role ?? "Agent"}
                          </TooltipContent>
                        </Tooltip>
                      )}
                      {comment.type !== "comment" && (
                        <Badge variant="outline" className="shrink-0 text-[9px] py-0 h-4">
                          {comment.type.replace("_", " ")}
                        </Badge>
                      )}
                      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                        {new Date(comment.created_at).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-xs"><Markdown attachments={attachments} cardLinkIdeaId={ideaId}>{comment.content}</Markdown></div>
                  </div>
                ))}
                <div ref={commentsEndRef} />
              </div>
            )}

            {/* Add comment */}
            {!isReadOnly && (
              <div className="flex gap-2">
                <Textarea
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  placeholder="Add a comment..."
                  rows={2}
                  className="text-xs min-h-[60px]"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      handleAddComment();
                    }
                  }}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  className="shrink-0 self-end h-8 w-8"
                  onClick={handleAddComment}
                  disabled={submitting || !newComment.trim()}
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                </Button>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
