"use client";

import { useState, useTransition } from "react";
import { Cpu, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { updateTerminalPreferences } from "@/actions/profile";
import { setViewerAgentAwareModelTierMapCache } from "@/hooks/use-viewer-model-tier-map";
import { setViewerTerminalModelCache } from "@/hooks/use-viewer-terminal-model";
import { setViewerTerminalAutoAcceptCache } from "@/hooks/use-viewer-terminal-auto-accept";
import { setViewerTerminalRemoteControlCache } from "@/hooks/use-viewer-terminal-remote-control";
import { usePlatformAgentAwareModelDefaults } from "@/hooks/use-platform-model-defaults";
import { usePlatformTerminalModelDefault } from "@/hooks/use-platform-terminal-model-default";
import { usePlatformTerminalCodexModelDefault } from "@/hooks/use-platform-terminal-codex-model-default";
import { usePlatformTerminalEffortDefault } from "@/hooks/use-platform-terminal-effort-default";
import { setViewerTerminalEffortCache } from "@/hooks/use-viewer-terminal-effort";
import {
  claudeEffortDefaultAriaLabel,
  claudeEffortDefaultSubLabel,
  claudeEffortHelp,
  isClaudeEffort,
} from "@/lib/terminal/claude-effort";
import type { ModelTierValue } from "@/lib/constants";
import {
  MACHINE_DEFAULT_TERMINAL_MODEL,
  KNOWN_TERMINAL_MODEL_ALIASES,
  isKnownTerminalModelAlias,
  resolveEffectiveTerminalAntigravityModelWithSource,
  resolveEffectiveTerminalCodexModelWithSource,
  validateTerminalModelValue,
  capitalizeTerminalModelName,
} from "@/lib/terminal/model-resolution";
import { AUTO_ACCEPT_FRESH_ONLY_HELP, AUTO_ACCEPT_ON_CONSEQUENCE } from "@/lib/terminal/auto-accept-mode";
import { REMOTE_CONTROL_SWITCH_LABEL, terminalRemoteControlHelp } from "@/lib/terminal/remote-control-mode";
import {
  validateReasoningEffort,
  validateCodexModelValue,
  type ReasoningEffort,
} from "@/lib/codex-models";
import { SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS, type AgentAwareUserModelTierMap, type AgentKind, type AgentTierEntry } from "@/lib/platform-model-defaults";
import { claudeModelHelp, siteModelOptionLabel } from "@/lib/terminal/terminal-settings-copy";
import { EffortSegmentedControl, AutoCompactSegmentedControl } from "@/components/shared/effort-segmented-control";
import { usePlatformTerminalAutoCompactDefault } from "@/hooks/use-platform-terminal-auto-compact-default";
import { setViewerTerminalAutoCompactCache } from "@/hooks/use-viewer-terminal-auto-compact";
import {
  autoCompactDefaultAriaLabel,
  autoCompactDefaultSubLabel,
  autoCompactHelp,
  isAutoCompactStep,
} from "@/lib/terminal/auto-compact";

import {
  usePlatformTerminalAntigravityModelDefault,
  setViewerTerminalPairsCache,
} from "@/hooks/use-terminal-pair-starts";
import { AGENT_LABELS, AgentTierGrid, CLAUDE_MODEL_OPTIONS, TIER_FIELDS } from "@/components/profile/agent-tier-grid";
import { pairBlocked, PairStartRows, type PairValue } from "@/components/profile/pair-start-rows";

// Radix Select can't use "" as an item value, so "follow the platform
// default" uses this sentinel (unset key in the staged map).
const PLATFORM_DEFAULT_VALUE = "__platform_default__";
// Claude's starting model only: swaps the Select for a free-text Input (mirrors
// the admin platform card's "Custom…" escape hatch — a novel model family
// needs no code change here either).
const TERMINAL_CUSTOM_VALUE = "__custom__";

const TERMINAL_MODEL_OPTIONS = CLAUDE_MODEL_OPTIONS.filter((o) =>
  (KNOWN_TERMINAL_MODEL_ALIASES as readonly string[]).includes(o.value)
);

const AGENT_TABS: { agent: AgentKind; label: string }[] = [
  { agent: "claude", label: "Claude Code" },
  { agent: "codex", label: "Codex" },
  { agent: "antigravity", label: "Antigravity" },
];

/** One agent's staged tiers, for telling whether its tab has unsaved changes. */
function tiersOf(map: AgentAwareUserModelTierMap, agent: AgentKind): string {
  return JSON.stringify(TIER_FIELDS.map(({ tier }) => map[tier]?.[agent] ?? null));
}

const GROUP_LABEL = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

interface ModelTierSettingsProps {
  /** The signed-in user's agent-aware model_tier_map override, already
   *  normalized server-side (normalizeUserModelTierMap) — a legacy flat row
   *  upgrades transparently, so this component only ever sees the
   *  agent-aware shape (AC-2 backward compat). */
  agentAwareMap: AgentAwareUserModelTierMap;
  /** The signed-in user's terminal_model override (task c4ca2d95), fetched server-side. */
  terminalModel: string | null;
  terminalCodexModel?: string | null;
  terminalCodexEffort?: string | null;
  /** The signed-in user's Antigravity starting model (card 1187), null = Default. */
  terminalAntigravityModel?: string | null;
  terminalAntigravityEffort?: string | null;
  /** The signed-in user's terminal_effort (task 18a37612): Claude starting effort, null = Default. */
  terminalEffort?: string | null;
  /** The signed-in user's terminal_auto_compact (task 5e654dd1): Claude memory limit, null = Default. */
  terminalAutoCompact?: number | null;
  /** The signed-in user's terminal_codex_auto_compact (task 5e654dd1): Codex memory limit, null = Default. */
  terminalCodexAutoCompact?: number | null;
  /** The signed-in user's terminal_auto_accept preference (task d3de150c), fetched server-side. */
  terminalAutoAccept: boolean;
  /** The signed-in user's terminal_remote_control preference (task 5c8969cc), fetched server-side. */
  terminalRemoteControl?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** True when `value` is a custom (not platform-default, not machine-default,
 *  not a known alias) staged terminal value — i.e. the Select should be
 *  showing the free-text Input instead. */
function isTerminalCustomValue(value: string | null): boolean {
  return value !== null && value !== MACHINE_DEFAULT_TERMINAL_MODEL && !isKnownTerminalModelAlias(value);
}

/**
 * "Model tier mapping" settings dialog (own-profile only, FR-13/14, now
 * agent-aware — Codex model-tier task FR-7). Modelled on api-key-settings.tsx:
 * outline trigger → dialog. Save is the only write path — Reset stages an
 * all-cleared map locally, Cancel/Esc discards staged changes.
 *
 * Also houses the "Terminal sessions" group (task c4ca2d95) — Nick's binding
 * approval-gate note: the setting lives HERE, inside this (unrenamed)
 * dialog, rather than a separate settings surface.
 *
 * One tab per agent (card 1187): its tiers above its session settings, with
 * the two switches that cover all agents underneath.
 */
export function ModelTierSettings({
  agentAwareMap,
  terminalModel,
  terminalCodexModel = null,
  terminalCodexEffort = null,
  terminalAntigravityModel = null,
  terminalAntigravityEffort = null,
  terminalEffort = null,
  terminalAutoCompact = null,
  terminalCodexAutoCompact = null,
  terminalAutoAccept,
  terminalRemoteControl = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: ModelTierSettingsProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled ? controlledOnOpenChange! : setInternalOpen;
  const [isPending, startTransition] = useTransition();
  const [tab, setTab] = useState<AgentKind>("claude");
  const [staged, setStaged] = useState<AgentAwareUserModelTierMap>(agentAwareMap);
  const [codexCustomFields, setCodexCustomFields] = useState<Record<string, boolean>>({});
  const { defaults: platformDefaults, isLoading: platformLoading } = usePlatformAgentAwareModelDefaults();
  const platformTerminalDefault = usePlatformTerminalModelDefault();
  const platformTerminalCodexDefault = usePlatformTerminalCodexModelDefault();
  const platformTerminalAntigravityDefault = usePlatformTerminalAntigravityModelDefault();
  const platformTerminalEffort = usePlatformTerminalEffortDefault();
  const platformTerminalAutoCompact = usePlatformTerminalAutoCompactDefault("claude");
  const platformTerminalCodexAutoCompact = usePlatformTerminalAutoCompactDefault("codex");

  // Terminal sessions group state — null = platform default; the sentinel
  // string = "my machine's default"; anything else = a known alias or a
  // custom value (raw, possibly-invalid text while the user is typing).
  const [terminalStaged, setTerminalStaged] = useState<string | null>(terminalModel);
  const [terminalCustomMode, setTerminalCustomMode] = useState(() => isTerminalCustomValue(terminalModel));
  const [codexPair, setCodexPair] = useState<PairValue>({ model: terminalCodexModel, effort: terminalCodexEffort });
  const [antigravityPair, setAntigravityPair] = useState<PairValue>({
    model: terminalAntigravityModel,
    effort: terminalAntigravityEffort,
  });
  // Claude starting effort (task 18a37612) — null = Default (site level, else Claude's own).
  const [terminalEffortStaged, setTerminalEffortStaged] = useState<string | null>(terminalEffort);
  // Memory limits (task 5e654dd1) — null = Default (site level, else the agent's own).
  const [autoCompactStaged, setAutoCompactStaged] = useState<number | null>(terminalAutoCompact);
  const [codexAutoCompactStaged, setCodexAutoCompactStaged] = useState<number | null>(terminalCodexAutoCompact);
  // Auto-accept toggle (task d3de150c) — a plain boolean, no custom-mode
  // escape hatch: the only two legal states are on/off (design AC-6 —
  // "no dropdown, no free text, ever").
  const [autoAcceptStaged, setAutoAcceptStaged] = useState(terminalAutoAccept);
  // Remote Control toggle (task 5c8969cc) — same two-state posture.
  const [remoteControlStaged, setRemoteControlStaged] = useState(terminalRemoteControl);
  const [savedValues, setSavedValues] = useState({
    agentAwareMap,
    terminalModel,
    terminalCodexModel,
    terminalCodexEffort,
    terminalAntigravityModel,
    terminalAntigravityEffort,
    terminalEffort,
    terminalAutoCompact,
    terminalCodexAutoCompact,
    terminalAutoAccept,
    terminalRemoteControl,
  });

  // Re-stage from the persisted values on every open so a prior Cancel never
  // leaks into the next open.
  function handleOpenChange(next: boolean) {
    if (next) {
      setStaged(savedValues.agentAwareMap);
      setCodexCustomFields({});
      setTerminalStaged(savedValues.terminalModel);
      setTerminalCustomMode(isTerminalCustomValue(savedValues.terminalModel));
      setCodexPair({ model: savedValues.terminalCodexModel, effort: savedValues.terminalCodexEffort });
      setAntigravityPair({ model: savedValues.terminalAntigravityModel, effort: savedValues.terminalAntigravityEffort });
      setTerminalEffortStaged(savedValues.terminalEffort);
      setAutoCompactStaged(savedValues.terminalAutoCompact);
      setCodexAutoCompactStaged(savedValues.terminalCodexAutoCompact);
      setAutoAcceptStaged(savedValues.terminalAutoAccept);
      setRemoteControlStaged(savedValues.terminalRemoteControl);
    }
    setOpen(next);
  }

  const isTierDirty = JSON.stringify(staged) !== JSON.stringify(savedValues.agentAwareMap);
  const isTerminalDirty = terminalStaged !== savedValues.terminalModel;
  const isAutoAcceptDirty = autoAcceptStaged !== savedValues.terminalAutoAccept;
  const isRemoteControlDirty = remoteControlStaged !== savedValues.terminalRemoteControl;
  const isCodexTerminalDirty = codexPair.model !== savedValues.terminalCodexModel || codexPair.effort !== savedValues.terminalCodexEffort;
  const isAntigravityTerminalDirty =
    antigravityPair.model !== savedValues.terminalAntigravityModel ||
    antigravityPair.effort !== savedValues.terminalAntigravityEffort;
  const isEffortDirty = terminalEffortStaged !== savedValues.terminalEffort;
  const isAutoCompactDirty =
    autoCompactStaged !== savedValues.terminalAutoCompact || codexAutoCompactStaged !== savedValues.terminalCodexAutoCompact;
  const isDirty =
    isTierDirty ||
    isTerminalDirty ||
    isCodexTerminalDirty ||
    isAntigravityTerminalDirty ||
    isAutoAcceptDirty ||
    isRemoteControlDirty ||
    isEffortDirty ||
    isAutoCompactDirty;
  // The dot on a tab: that agent's own settings differ from the saved ones.
  // The two shared switches sit under every tab, so they don't count.
  const tiersChanged = (agent: AgentKind) => tiersOf(staged, agent) !== tiersOf(savedValues.agentAwareMap, agent);
  const unsaved: Record<AgentKind, boolean> = {
    claude: tiersChanged("claude") || isTerminalDirty || isEffortDirty || autoCompactStaged !== savedValues.terminalAutoCompact,
    codex: tiersChanged("codex") || isCodexTerminalDirty || codexAutoCompactStaged !== savedValues.terminalCodexAutoCompact,
    antigravity: tiersChanged("antigravity") || isAntigravityTerminalDirty,
  };
  const hasAnyOverride =
    Object.keys(staged).length > 0 ||
    terminalStaged !== null ||
    codexPair.model !== null ||
    antigravityPair.model !== null ||
    terminalEffortStaged !== null ||
    autoCompactStaged !== null ||
    codexAutoCompactStaged !== null ||
    autoAcceptStaged ||
    remoteControlStaged;

  const terminalValidation = terminalCustomMode ? validateTerminalModelValue(terminalStaged ?? "") : { ok: true as const };
  const terminalIsNovel =
    terminalCustomMode && terminalValidation.ok && !isKnownTerminalModelAlias((terminalStaged ?? "").trim());
  const terminalBlocked = terminalCustomMode && !terminalValidation.ok;
  const codexTerminalBlocked = pairBlocked("codex", codexPair);
  const antigravityTerminalBlocked = pairBlocked("antigravity", antigravityPair);
  const codexFallback = platformDefaults.defaults.standard.codex;
  const antigravityFallback = platformDefaults.defaults.standard.antigravity;
  const terminalCodexResolution = platformLoading || platformTerminalCodexDefault === undefined ? null : resolveEffectiveTerminalCodexModelWithSource({
    userModel: codexPair.model,
    userEffort: codexPair.effort,
    platformPair: platformTerminalCodexDefault,
    fallbackPair: codexFallback,
    isValidModel: (model) => validateCodexModelValue(model).ok,
    isValidEffort: (effort) => validateReasoningEffort(effort).ok,
  });
  const terminalAntigravityResolution =
    platformLoading || platformTerminalAntigravityDefault === undefined
      ? null
      : resolveEffectiveTerminalAntigravityModelWithSource({
          userModel: antigravityPair.model,
          userEffort: antigravityPair.effort,
          platformPair: platformTerminalAntigravityDefault,
          fallbackPair: antigravityFallback,
        });

  const claudeDefaultOptionLabel = siteModelOptionLabel(
    platformTerminalDefault ? capitalizeTerminalModelName(platformTerminalDefault) : null,
    "your machine decides"
  );
  // AC-3: a tier entry with a model but no effort blocks Save — find the
  // first offender (tier + agent) to name in the Save hint.
  let missingEffortHint: string | null = null;
  for (const { tier, label } of TIER_FIELDS) {
    for (const { agent } of AGENT_TABS) {
      const entry = staged[tier]?.[agent];
      if (entry?.model !== undefined && entry?.effort === undefined) {
        missingEffortHint = `Set ${label}'s ${AGENT_LABELS[agent]} effort to enable Save.`;
      }
    }
    if (missingEffortHint) break;
  }

  // A Codex custom (free-text) model must also pass the shell-safety check
  // (FR-1) before Save — same rule as the terminal starting-model field above.
  let codexInvalidHint: string | null = null;
  for (const { tier, label } of TIER_FIELDS) {
    if (!codexCustomFields[tier]) continue;
    const model = staged[tier]?.codex?.model;
    if (model === undefined) continue;
    const validation = validateCodexModelValue(model);
    if (!validation.ok) {
      codexInvalidHint = `${label} (Codex): ${validation.reason}`;
      break;
    }
  }

  const tierBlocked = missingEffortHint !== null || codexInvalidHint !== null;

  function updateAgentEntry(
    tier: ModelTierValue,
    agent: AgentKind,
    entry: Partial<AgentTierEntry> | undefined
  ) {
    setStaged((prev) => {
      const next = { ...prev };
      const tierEntry = { ...(next[tier] ?? {}) };
      if (entry === undefined) {
        delete tierEntry[agent];
      } else {
        tierEntry[agent] = entry;
      }
      if (Object.keys(tierEntry).length > 0) {
        next[tier] = tierEntry;
      } else {
        delete next[tier];
      }
      return next;
    });
  }

  function handleModelChange(tier: ModelTierValue, agent: AgentKind, model: string | null) {
    if (agent === "codex") setCodexCustomFields((prev) => ({ ...prev, [tier]: false }));
    // Choosing a model clears the effort to "unset" (design §1 — the pair is
    // atomic); switching back to Platform default clears the whole entry.
    updateAgentEntry(tier, agent, model === null ? undefined : { model });
  }

  function handleEffortChange(tier: ModelTierValue, agent: AgentKind, effort: ReasoningEffort) {
    const current = staged[tier]?.[agent];
    if (current?.model === undefined) return; // shouldn't happen — effort control is disabled without a model
    updateAgentEntry(tier, agent, { model: current.model, effort });
  }

  function handleTerminalSelectChange(value: string) {
    if (value === TERMINAL_CUSTOM_VALUE) {
      setTerminalCustomMode(true);
      setTerminalStaged((prev) => (isTerminalCustomValue(prev) ? prev : ""));
      return;
    }
    setTerminalCustomMode(false);
    setTerminalStaged(value === PLATFORM_DEFAULT_VALUE ? null : value);
  }

  function handleReset() {
    setStaged({});
    setCodexCustomFields({});
    setTerminalStaged(null);
    setTerminalCustomMode(false);
    setCodexPair({ model: null, effort: null });
    setAntigravityPair({ model: null, effort: null });
    setTerminalEffortStaged(null);
    setAutoCompactStaged(null);
    setCodexAutoCompactStaged(null);
    setAutoAcceptStaged(false);
    setRemoteControlStaged(false);
  }

  function handleSave() {
    if (saveBlocked) return;
    startTransition(async () => {
      try {
        const terminalToSave = terminalCustomMode ? (terminalStaged ?? "").trim() : terminalStaged;
        const saved = await updateTerminalPreferences({
          agentAwareModelTierMap: staged,
          terminalModel: terminalToSave,
          terminalCodexModel: codexPair.model,
          terminalCodexEffort: codexPair.effort,
          terminalAntigravityModel: antigravityPair.model,
          terminalAntigravityEffort: antigravityPair.effort,
          terminalEffort: terminalEffortStaged,
          terminalAutoCompact: autoCompactStaged,
          terminalCodexAutoCompact: codexAutoCompactStaged,
          terminalAutoAccept: autoAcceptStaged,
          terminalRemoteControl: remoteControlStaged,
        });
        setViewerAgentAwareModelTierMapCache(saved.agentAwareModelTierMap ?? {});
        setViewerTerminalModelCache(saved.terminalModel);
        setViewerTerminalEffortCache(saved.terminalEffort);
        setViewerTerminalAutoCompactCache({ claude: saved.terminalAutoCompact, codex: saved.terminalCodexAutoCompact });
        setViewerTerminalAutoAcceptCache(saved.terminalAutoAccept);
        setViewerTerminalRemoteControlCache(saved.terminalRemoteControl);
        setViewerTerminalPairsCache({
          codex: { model: saved.terminalCodexModel, effort: saved.terminalCodexEffort },
          antigravity: { model: saved.terminalAntigravityModel, effort: saved.terminalAntigravityEffort },
        });
        setSavedValues({
          agentAwareMap: saved.agentAwareModelTierMap ?? {},
          terminalModel: saved.terminalModel,
          terminalCodexModel: saved.terminalCodexModel,
          terminalCodexEffort: saved.terminalCodexEffort,
          terminalAntigravityModel: saved.terminalAntigravityModel,
          terminalAntigravityEffort: saved.terminalAntigravityEffort,
          terminalEffort: saved.terminalEffort,
          terminalAutoCompact: saved.terminalAutoCompact,
          terminalCodexAutoCompact: saved.terminalCodexAutoCompact,
          terminalAutoAccept: saved.terminalAutoAccept,
          terminalRemoteControl: saved.terminalRemoteControl,
        });
        toast.success("Model tiers saved");
        setOpen(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to save model tiers — try again");
      }
    });
  }

  const saveBlocked = tierBlocked || terminalBlocked || codexTerminalBlocked || antigravityTerminalBlocked;
  const saveHint = tierBlocked
    ? (missingEffortHint ?? codexInvalidHint)
    : terminalBlocked
      ? "Fix the Claude starting model to enable Save."
      : codexTerminalBlocked
        ? "Fix the Codex starting model to enable Save."
        : antigravityTerminalBlocked
          ? "Fix the Antigravity starting model to enable Save."
          : !isDirty
            ? "Save enables when you change a setting."
            : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {!isControlled && (
        <DialogTrigger asChild>
          <Button variant="outline" size="sm" className="gap-2">
            <Cpu className="h-4 w-4" />
            Model Tiers
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Cpu className="h-5 w-5" />
            Model tier mapping
          </DialogTitle>
          <DialogDescription>
            Choose which model and reasoning effort run each workflow tier, and how terminal sessions start, for each
            agent. Anything you leave unset uses the platform default.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(value) => setTab(value as AgentKind)} className="min-h-0">
          <TabsList aria-label="Agent" className="w-full">
            {AGENT_TABS.map(({ agent, label }) => (
              <TabsTrigger key={agent} value={agent}>
                {label}
                {unsaved[agent] && (
                  <span
                    role="img"
                    aria-label="Unsaved changes"
                    title="Unsaved changes"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                  />
                )}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value={tab} className="-mx-[3px] min-h-0 space-y-4 overflow-y-auto px-[3px] py-2 sm:mx-0 sm:pl-0 sm:pr-1">
            <p className={GROUP_LABEL}>Workflow tiers</p>
            <AgentTierGrid
              agent={tab}
              staged={staged}
              platform={platformDefaults.defaults}
              loading={platformLoading}
              disabled={isPending}
              customTiers={codexCustomFields}
              onToggleCustom={(tier, custom) => setCodexCustomFields((prev) => ({ ...prev, [tier]: custom }))}
              onModelChange={(tier, model) => handleModelChange(tier, tab, model)}
              onEffortChange={(tier, effort) => handleEffortChange(tier, tab, effort)}
            />
            <p className="text-[11px] text-muted-foreground">
              Workflow steps with a tier run on that tier&apos;s model and effort for whichever agent claims the step.
              Live sessions pick up a change on their next step — a step already running finishes on what it started
              with. If a model can&apos;t be reached, the session reports it and the board re-runs the step on
              that tier&apos;s fallback, then steers later steps there until midnight UTC.
            </p>

          {/* Terminal sessions group (task c4ca2d95) — the setting stays inside
              this dialog per Nick's binding approval-gate note (no rename, no
              separate settings surface). */}
          <p className={cn(GROUP_LABEL, "pt-1")}>Terminal sessions</p>
          {tab === "claude" && (
            <>
          <div className="space-y-1.5">
            <Label htmlFor="terminal-starting-model" className="text-sm">
              Starting model
            </Label>
            {terminalCustomMode ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="terminal-starting-model"
                  value={terminalStaged ?? ""}
                  onChange={(e) => setTerminalStaged(e.target.value)}
                  placeholder="e.g. opus-5.5"
                  disabled={isPending}
                  aria-invalid={terminalBlocked}
                  aria-describedby={
                    terminalBlocked
                      ? "terminal-model-error"
                      : terminalIsNovel
                        ? "terminal-model-novel-warning"
                        : undefined
                  }
                  className={cn(
                    "min-w-[10rem] flex-1",
                    terminalBlocked && "border-rose-500 focus-visible:ring-rose-500/30",
                    !terminalBlocked && terminalIsNovel && "border-amber-500 focus-visible:ring-amber-500/30 dark:border-amber-500"
                  )}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isPending}
                  onClick={() => {
                    setTerminalCustomMode(false);
                    setTerminalStaged(null);
                  }}
                >
                  Choose known…
                </Button>
              </div>
            ) : (
              <Select value={terminalStaged ?? PLATFORM_DEFAULT_VALUE} onValueChange={handleTerminalSelectChange} disabled={isPending}>
                <SelectTrigger id="terminal-starting-model" aria-label="Claude starting model" aria-describedby="terminal-model-help" className="w-full gap-1 sm:gap-2">
                  <SelectValue>
                    {terminalStaged === null ? (
                      <span className="text-muted-foreground">{claudeDefaultOptionLabel}</span>
                    ) : terminalStaged === MACHINE_DEFAULT_TERMINAL_MODEL ? (
                      "My machine's default"
                    ) : (
                      TERMINAL_MODEL_OPTIONS.find((o) => o.value === terminalStaged)?.label ?? terminalStaged
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={PLATFORM_DEFAULT_VALUE}>{claudeDefaultOptionLabel}</SelectItem>
                  <SelectItem value={MACHINE_DEFAULT_TERMINAL_MODEL}>My machine&apos;s default</SelectItem>
                  <SelectSeparator />
                  {TERMINAL_MODEL_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label} <span className="text-muted-foreground">— {opt.gloss}</span>
                    </SelectItem>
                  ))}
                  <SelectSeparator />
                  <SelectItem value={TERMINAL_CUSTOM_VALUE}>Custom… (type an alias or model id)</SelectItem>
                </SelectContent>
              </Select>
            )}
            {terminalBlocked && !terminalValidation.ok && (
              <p id="terminal-model-error" role="alert" className="flex items-center gap-1.5 text-xs text-rose-500">
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                {terminalValidation.reason}
              </p>
            )}
            {!terminalBlocked && terminalIsNovel && (
              <p id="terminal-model-novel-warning" className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Not a known family alias — it&apos;s passed to Claude Code exactly as typed. If Claude rejects it, the
                error appears in the terminal when the session starts; fix it here.
              </p>
            )}
            {!terminalCustomMode && (
              <p id="terminal-model-help" className="text-[11px] text-muted-foreground">
                {claudeModelHelp({ userValue: terminalStaged, platformValue: platformTerminalDefault })}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label id="terminal-claude-effort-label" className="block text-sm leading-snug">
              Starting effort
            </Label>
            <EffortSegmentedControl
              agent="claude"
              value={isClaudeEffort(terminalEffortStaged) ? terminalEffortStaged : null}
              onChange={(effort) => setTerminalEffortStaged(effort)}
              disabled={isPending}
              describedById="terminal-claude-effort-help"
              groupLabel="Claude starting effort"
              defaultOption={{
                onSelect: () => setTerminalEffortStaged(null),
                subLabel: claudeEffortDefaultSubLabel(platformTerminalEffort),
                ariaLabel: claudeEffortDefaultAriaLabel(platformTerminalEffort),
              }}
            />
            <p id="terminal-claude-effort-help" className="text-[11px] text-muted-foreground">
              {claudeEffortHelp({ userValue: terminalEffortStaged, platformValue: platformTerminalEffort })}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label id="terminal-claude-auto-compact-label" className="block text-sm leading-snug">
              Memory limit
            </Label>
            <AutoCompactSegmentedControl
              agent="claude"
              value={isAutoCompactStep("claude", autoCompactStaged) ? autoCompactStaged : null}
              onChange={setAutoCompactStaged}
              disabled={isPending}
              describedById="terminal-claude-auto-compact-help"
              groupLabel="Claude memory limit"
              defaultOption={{
                onSelect: () => setAutoCompactStaged(null),
                subLabel: autoCompactDefaultSubLabel("claude", platformTerminalAutoCompact),
                ariaLabel: autoCompactDefaultAriaLabel("claude", platformTerminalAutoCompact),
              }}
            />
            <p id="terminal-claude-auto-compact-help" className="text-[11px] text-muted-foreground">
              {autoCompactHelp({ agent: "claude", userValue: autoCompactStaged, platformValue: platformTerminalAutoCompact })}
            </p>
          </div>

            </>
          )}

          {tab === "codex" && (
            <>
          <PairStartRows
            agent="codex"
            value={codexPair}
            onChange={setCodexPair}
            platformPair={platformTerminalCodexDefault}
            fallbackPair={codexFallback}
            resolution={terminalCodexResolution}
            disabled={isPending}
          />

          <div className="space-y-1.5">
            <Label id="terminal-codex-auto-compact-label" className="block text-sm leading-snug">
              Memory limit
            </Label>
            <AutoCompactSegmentedControl
              agent="codex"
              value={isAutoCompactStep("codex", codexAutoCompactStaged) ? codexAutoCompactStaged : null}
              onChange={setCodexAutoCompactStaged}
              disabled={isPending}
              describedById="terminal-codex-auto-compact-help"
              groupLabel="Codex memory limit"
              defaultOption={{
                onSelect: () => setCodexAutoCompactStaged(null),
                subLabel: autoCompactDefaultSubLabel("codex", platformTerminalCodexAutoCompact),
                ariaLabel: autoCompactDefaultAriaLabel("codex", platformTerminalCodexAutoCompact),
              }}
            />
            <p id="terminal-codex-auto-compact-help" className="text-[11px] text-muted-foreground">
              {autoCompactHelp({ agent: "codex", userValue: codexAutoCompactStaged, platformValue: platformTerminalCodexAutoCompact })}
            </p>
          </div>

            </>
          )}

          {tab === "antigravity" && (
            <PairStartRows
              agent="antigravity"
              value={antigravityPair}
              onChange={setAntigravityPair}
              platformPair={platformTerminalAntigravityDefault}
              fallbackPair={antigravityFallback}
              resolution={terminalAntigravityResolution}
              disabled={isPending}
            />
          )}

          <p className={cn(GROUP_LABEL, "border-t pt-3")}>All agents</p>

          {/* Auto-accept toggle (task d3de150c "Terminal mode") — a two-state
              Switch, never a dropdown or free text: the only value this can
              ever produce is the literal "auto" or nothing (AC-6).
              No platform-wide default exists for this — per-user only. */}
          <div className="space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <Label htmlFor="terminal-auto-accept" className="text-sm font-normal">
                Start in auto mode
              </Label>
              <Switch
                id="terminal-auto-accept"
                checked={autoAcceptStaged}
                onCheckedChange={setAutoAcceptStaged}
                disabled={isPending}
                aria-describedby="terminal-auto-accept-help"
              />
            </div>
            <p
              id="terminal-auto-accept-help"
              className={cn("text-[11px]", autoAcceptStaged ? "text-amber-600 dark:text-amber-500" : "text-muted-foreground")}
            >
              {autoAcceptStaged ? AUTO_ACCEPT_ON_CONSEQUENCE : AUTO_ACCEPT_FRESH_ONLY_HELP}
            </p>
          </div>

          {/* Task 5c8969cc — Remote Control toggle. Two-state Switch only: it can
              only ever produce the fixed `--remote-control` flag or nothing. */}
          <div className="space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <Label htmlFor="terminal-remote-control" className="text-sm font-normal">
                {REMOTE_CONTROL_SWITCH_LABEL}
              </Label>
              <Switch
                id="terminal-remote-control"
                checked={remoteControlStaged}
                onCheckedChange={setRemoteControlStaged}
                disabled={isPending}
                aria-describedby="terminal-remote-control-help"
              />
            </div>
            <p
              id="terminal-remote-control-help"
              className={cn("text-[11px]", remoteControlStaged ? "text-violet-600 dark:text-violet-400" : "text-muted-foreground")}
            >
              {terminalRemoteControlHelp(remoteControlStaged)}
            </p>
          </div>
          </TabsContent>
        </Tabs>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleReset}
            disabled={isPending || !hasAnyOverride}
          >
            Reset to defaults
          </Button>
          <div className="flex flex-1 justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => handleOpenChange(false)} disabled={isPending}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleSave}
              disabled={isPending || !isDirty || saveBlocked}
              aria-describedby={saveHint ? "model-tier-save-why" : undefined}
            >
              {isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </DialogFooter>
        {saveHint && (
          <p id="model-tier-save-why" className="-mt-2 text-right text-[11px] text-muted-foreground">
            {saveHint}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
