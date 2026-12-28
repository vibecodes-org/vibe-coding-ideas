"use client";

import * as React from "react";
import { CheckIcon, ChevronDownIcon, TriangleAlert } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { SelectContent } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useViewerModelTierMap, useViewerAgentAwareModelTierMap } from "@/hooks/use-viewer-model-tier-map";
import { usePlatformModelDefaults, usePlatformAgentAwareModelDefaults } from "@/hooks/use-platform-model-defaults";
import {
  MODEL_TIERS,
  MODEL_TIER_AUTO_GLOSS,
  modelTierLabel,
  modelTierGloss,
  tierMismatchSentence,
  tierResolutionLine,
  type ModelTierMap,
  type ModelTierValue,
} from "@/lib/constants";
import {
  isStepEffort,
  stepEffortForAgent,
  type AgentAwarePlatformModelDefaults,
  type AgentAwareUserModelTierMap,
  type AgentTierEntry,
  type ReasoningEffort,
} from "@/lib/platform-model-defaults";
import { antigravityEffortWithin, type AntigravityEffort } from "@/lib/antigravity-models";
import { executedModelLabel, inferExecutedAgent } from "@/lib/executed-model";
import { EFFORT_LABELS } from "@/lib/terminal/claude-effort";

// Radix Select can't use "" as an item value, so Auto (null) uses this sentinel.
const AUTO_VALUE = "__auto__";
// Same for the effort control's "Tier's own" (null).
const TIER_OWN_VALUE = "__tier__";

/** Step effort levels, lowest to highest, with the one-line gloss under each (stage 5 mock). */
const STEP_EFFORT_OPTIONS = [
  { value: "low", gloss: "Quick, light checking" },
  { value: "medium", gloss: "Everyday work with a clear scope" },
  { value: "high", gloss: "Where checking matters most" },
  { value: "xhigh", gloss: "Deeper thinking, more of your allowance" },
  { value: "max", gloss: "Deepest. Codex and Antigravity run this at their highest level" },
] as const;

interface TierOption {
  value: string;
  label: React.ReactNode;
  gloss: string;
}

/**
 * Tier options with viewer-resolved glosses (Design-Review CONDITION 3) — a
 * user mapped frontier→opus must read "Runs on Opus", never the platform
 * default. `viewerMap` is undefined while loading, which modelTierGloss
 * falls back to the LIVE platform default (`platformDefaults`) for, and to
 * the seed constant only if that hasn't resolved either.
 */
function buildOptions(
  viewerMap: ModelTierMap | null | undefined,
  platformDefaults: Record<ModelTierValue, string>
): TierOption[] {
  return [
    {
      value: AUTO_VALUE,
      label: (
        <>
          Auto
        </>
      ),
      gloss: MODEL_TIER_AUTO_GLOSS,
    },
    ...MODEL_TIERS.map((t) => ({
      value: t.value,
      label: t.label,
      gloss: modelTierGloss(t.value, viewerMap?.[t.value], platformDefaults[t.value]),
    })),
  ];
}

/**
 * Two-line option (name + gloss). Only the name sits inside ItemText, so the
 * closed trigger shows the name alone while the listbox shows name + gloss.
 */
function TierItem({ value, label, gloss }: TierOption) {
  return (
    <SelectPrimitive.Item
      value={value}
      className={cn(
        "focus:bg-accent focus:text-accent-foreground relative flex w-full cursor-default select-none flex-col items-start gap-0.5 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        "[@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:justify-center",
      )}
    >
      <span className="text-sm font-medium leading-tight">
        <SelectPrimitive.ItemText>{label}</SelectPrimitive.ItemText>
      </span>
      <span className="text-[11px] text-muted-foreground leading-tight">{gloss}</span>
      <span className="absolute right-2 top-1.5 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}

/** Auto's gloss, reworded for the agent-aware helper (design §3 note: "make
 *  clear no tier is promised on either agent, so a later 'model not
 *  reported' reads as expected rather than as a gap"). */
const AUTO_HELPER_TEXT = "Auto — orchestrator picks freely on any agent. No tier is promised, so nothing is honoured or not.";

/**
 * "<Tier> → <Claude model> (<effort>) on Claude · <codex model> (<effort>) on
 * Codex · <Gemini model> (<effort>) on Antigravity. Whichever agent claims this
 * step runs it on that model." — the
 * tier picker's helper text (design §3: format is fixed, viewer-resolved
 * first, then the live platform default, then seed). Reuses
 * tierResolutionLine (constants.ts) rather than inventing new copy logic.
 */
/** Every agent's resolved model + effort for a tier, as the claim will resolve them. */
function resolveTierEntries(
  tier: ModelTierValue,
  viewerMap: AgentAwareUserModelTierMap | undefined,
  platformDefaults: AgentAwarePlatformModelDefaults,
  stepEffort?: string | null
) {
  const platformEntry = platformDefaults.defaults[tier];
  const viewerEntry = viewerMap?.[tier];
  const tierClaude: AgentTierEntry = {
    model: viewerEntry?.claude?.model ?? platformEntry.claude.model,
    effort: viewerEntry?.claude?.effort ?? platformEntry.claude.effort,
  };
  const tierCodex: AgentTierEntry = {
    model: viewerEntry?.codex?.model ?? platformEntry.codex.model,
    effort: viewerEntry?.codex?.effort ?? platformEntry.codex.effort,
  };
  // Not every Antigravity model offers every level, so its effort is the one the model really runs at.
  const antigravityModel = viewerEntry?.antigravity?.model ?? platformEntry.antigravity.model;
  const antigravityEntry = (effort: ReasoningEffort): AgentTierEntry => ({
    model: antigravityModel,
    effort: antigravityEffortWithin(antigravityModel, effort as AntigravityEffort),
  });
  const tierAntigravity = antigravityEntry(viewerEntry?.antigravity?.effort ?? platformEntry.antigravity.effort);
  return {
    tierClaude,
    tierCodex,
    tierAntigravity,
    claude: { ...tierClaude, effort: stepEffortForAgent("claude", stepEffort) ?? tierClaude.effort },
    codex: { ...tierCodex, effort: stepEffortForAgent("codex", stepEffort) ?? tierCodex.effort },
    antigravity: antigravityEntry(stepEffortForAgent("antigravity", stepEffort) ?? tierAntigravity.effort),
  };
}

function buildTierHelperText(
  tierValue: string | null,
  viewerMap: AgentAwareUserModelTierMap | undefined,
  platformDefaults: AgentAwarePlatformModelDefaults,
  stepEffort?: string | null,
  showEffort?: boolean
): string {
  if (tierValue === null) {
    return showEffort ? `${AUTO_HELPER_TEXT} Pick a tier to set an effort.` : AUTO_HELPER_TEXT;
  }

  const tier = tierValue as ModelTierValue;
  const { claude, codex, antigravity } = resolveTierEntries(tier, viewerMap, platformDefaults, stepEffort);
  const hasStepLevel = isStepEffort(stepEffort);

  return `${tierResolutionLine(tier, claude, codex, antigravity, hasStepLevel)}. Whichever agent claims this step runs it on that model. Live sessions pick up a tier change on their next step.`;
}

/** "Medium on Claude · High on Codex · High on Antigravity, from your Model Tiers setting" - the "Tier's own" gloss. */
function tierOwnGloss(
  tierValue: string | null,
  viewerMap: AgentAwareUserModelTierMap | undefined,
  platformDefaults: AgentAwarePlatformModelDefaults
): string {
  if (tierValue === null) return "Pick a tier first";
  const { tierClaude, tierCodex, tierAntigravity } = resolveTierEntries(tierValue as ModelTierValue, viewerMap, platformDefaults);
  return `${EFFORT_LABELS[tierClaude.effort]} on Claude · ${EFFORT_LABELS[tierCodex.effort]} on Codex · ${EFFORT_LABELS[tierAntigravity.effort]} on Antigravity, from your Model Tiers setting`;
}

export interface ModelTierSelectProps {
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  /** "compact" = inline template-editor row; "full" = stacked dialog field. */
  variant?: "compact" | "full";
  id?: string;
  className?: string;
  /**
   * The step's own effort level (null/undefined = "Tier's own"). The Effort
   * dropdown renders only when `onEffortChange` is given, so mounts that
   * don't carry a per-step level are unchanged.
   */
  effort?: string | null;
  onEffortChange?: (effort: string | null) => void;
}

/**
 * Shared model-tier control. Auto = null (stored as absent/NULL). Steps with a
 * tier now run on that tier's mapped model (P2b — mandatory, not advisory);
 * same four options, viewer-resolved glosses, and always-visible helper in
 * every mount; only the layout differs between the compact template-editor
 * row and the full dialog field.
 */
export function ModelTierSelect({
  value,
  onChange,
  disabled,
  variant = "compact",
  id,
  className,
  effort,
  onEffortChange,
}: ModelTierSelectProps) {
  const reactId = React.useId();
  const triggerId = id ?? `model-tier-${reactId}`;
  const helperId = `${triggerId}-helper`;
  const viewerMap = useViewerModelTierMap();
  const platformDefaults = usePlatformModelDefaults();
  const viewerAgentAwareMap = useViewerAgentAwareModelTierMap();
  const { defaults: agentAwarePlatformDefaults, isLoading: agentAwareLoading } = usePlatformAgentAwareModelDefaults();
  const options = React.useMemo(
    () => buildOptions(viewerMap, platformDefaults.defaults),
    [viewerMap, platformDefaults]
  );
  const showEffort = !!onEffortChange;
  const stepEffort = value && isStepEffort(effort) ? effort : null;
  const helperText = agentAwareLoading
    ? "Loading…"
    : buildTierHelperText(value, viewerAgentAwareMap, agentAwarePlatformDefaults, stepEffort, showEffort);

  const selectValue = value ?? AUTO_VALUE;
  const handleChange = (v: string) => {
    const next = v === AUTO_VALUE ? null : v;
    onChange(next);
    // Auto promises no model, so it carries no level of its own.
    if (next === null && effort) onEffortChange?.(null);
  };

  const effortId = `${triggerId}-effort`;
  const effortOptions: TierOption[] = [
    {
      value: TIER_OWN_VALUE,
      label: <>Tier&apos;s own</>,
      gloss: tierOwnGloss(value, viewerAgentAwareMap, agentAwarePlatformDefaults),
    },
    ...STEP_EFFORT_OPTIONS.map((o) => ({ value: o.value, label: EFFORT_LABELS[o.value], gloss: o.gloss })),
  ];
  const effortSelectValue = stepEffort ?? TIER_OWN_VALUE;
  const effortDisplay = stepEffort ? EFFORT_LABELS[stepEffort] : <>Tier&apos;s own</>;
  const effortListbox = (
    <SelectContent aria-label="Effort" className="min-w-[16rem]">
      {effortOptions.map((opt) => (
        <TierItem key={opt.value} {...opt} />
      ))}
    </SelectContent>
  );
  const handleEffortChange = (v: string) => onEffortChange?.(v === TIER_OWN_VALUE ? null : v);

  const displayLabel =
    value === null || value === undefined ? (
      <>
        Auto
      </>
    ) : (
      modelTierLabel(value)
    );

  const listbox = (
    <SelectContent aria-label="Model tier" className="min-w-[16rem]">
      {options.map((opt) => (
        <TierItem key={opt.value} {...opt} />
      ))}
    </SelectContent>
  );

  // Shared trigger chrome (mirrors shadcn SelectTrigger) with a coarse-pointer
  // 44px min height for touch.
  const triggerClass = cn(
    "border-input dark:bg-input/30 dark:hover:bg-input/50 focus-visible:border-ring focus-visible:ring-ring/50 flex items-center justify-between gap-2 rounded-md border bg-transparent text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:min-h-11",
    "[&>span]:line-clamp-1 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  );

  if (variant === "full") {
    return (
      <div className={cn("space-y-1.5", className)}>
        <Label htmlFor={triggerId} className="text-xs">
          Model tier
        </Label>
        <SelectPrimitive.Root value={selectValue} onValueChange={handleChange} disabled={disabled}>
          <SelectPrimitive.Trigger
            id={triggerId}
            aria-describedby={helperId}
            className={cn(triggerClass, "h-8 w-full px-3 text-sm")}
          >
            <SelectPrimitive.Value>{displayLabel}</SelectPrimitive.Value>
            <SelectPrimitive.Icon asChild>
              <ChevronDownIcon className="size-4 opacity-50" />
            </SelectPrimitive.Icon>
          </SelectPrimitive.Trigger>
          {listbox}
        </SelectPrimitive.Root>
        {showEffort && (
          <div className="space-y-1.5 pt-1.5">
            <Label htmlFor={effortId} className="text-xs">
              Effort
            </Label>
            <SelectPrimitive.Root value={effortSelectValue} onValueChange={handleEffortChange} disabled={disabled || value === null}>
              <SelectPrimitive.Trigger
                id={effortId}
                aria-describedby={helperId}
                className={cn(triggerClass, "h-8 w-full px-3 text-sm")}
              >
                <SelectPrimitive.Value>{effortDisplay}</SelectPrimitive.Value>
                <SelectPrimitive.Icon asChild>
                  <ChevronDownIcon className="size-4 opacity-50" />
                </SelectPrimitive.Icon>
              </SelectPrimitive.Trigger>
              {effortListbox}
            </SelectPrimitive.Root>
          </div>
        )}
        <p id={helperId} className="text-[11px] text-muted-foreground" aria-busy={agentAwareLoading || undefined}>
          {helperText}
        </p>
      </div>
    );
  }

  // Compact inline row — matches the sibling Title/Role/Deliverables rows.
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-7", className)}>
      <Label htmlFor={triggerId} className="text-[10px] text-muted-foreground whitespace-nowrap">
        Model tier
      </Label>
      <SelectPrimitive.Root value={selectValue} onValueChange={handleChange} disabled={disabled}>
        <SelectPrimitive.Trigger
          id={triggerId}
          aria-describedby={helperId}
          className={cn(triggerClass, "h-7 w-[150px] px-2 text-xs")}
        >
          <SelectPrimitive.Value>{displayLabel}</SelectPrimitive.Value>
          <SelectPrimitive.Icon asChild>
            <ChevronDownIcon className="size-3.5 opacity-50" />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
        {listbox}
      </SelectPrimitive.Root>
      {showEffort && (
        <>
          <Label htmlFor={effortId} className="text-[10px] text-muted-foreground whitespace-nowrap">
            Effort
          </Label>
          <SelectPrimitive.Root value={effortSelectValue} onValueChange={handleEffortChange} disabled={disabled || value === null}>
            <SelectPrimitive.Trigger
              id={effortId}
              aria-describedby={helperId}
              className={cn(triggerClass, "h-7 w-[150px] px-2 text-xs")}
            >
              <SelectPrimitive.Value>{effortDisplay}</SelectPrimitive.Value>
              <SelectPrimitive.Icon asChild>
                <ChevronDownIcon className="size-3.5 opacity-50" />
              </SelectPrimitive.Icon>
            </SelectPrimitive.Trigger>
            {effortListbox}
          </SelectPrimitive.Root>
        </>
      )}
      <span
        id={helperId}
        className={cn("min-w-0 text-[10px] text-muted-foreground", showEffort ? "basis-full" : "flex-1")}
        aria-busy={agentAwareLoading || undefined}
      >
        {helperText}
      </span>
    </div>
  );
}

/**
 * Read-only tier badge for step cards and dialog headers. Renders nothing for
 * Auto (null) — silence is the default. Monochrome outline so it never competes
 * with the colour-coded role/status badges.
 *
 * P2c (design §03, exception-only row indicator): pass `executedModel` +
 * `tierHonored` to surface adherence — but ONLY `tierHonored === false`
 * changes anything (an amber triangle + "ran on <model>" suffix, wrapped in a
 * tooltip carrying the full self-reported disclosure). Honored and unknown
 * (tierHonored true/null/undefined) render exactly as before — row-level
 * silence is deliberate; the full three-state detail lives in the step-detail
 * dialog's Execution line, not here.
 */
export function ModelTierBadge({
  tier,
  executedModel,
  tierHonored,
  effort,
  className,
}: {
  tier: string | null | undefined;
  executedModel?: string | null;
  tierHonored?: boolean | null;
  /** The step's own effort level; shown as "Frontier · High" only when set. */
  effort?: string | null;
  className?: string;
}) {
  // Called unconditionally (before the early `!tier` return) per the Rules of
  // Hooks — cheap no-op when the badge renders nothing anyway.
  const { defaults: platformDefaults } = usePlatformAgentAwareModelDefaults();

  if (!tier) return null;
  const tierName = modelTierLabel(tier);
  const label = isStepEffort(effort) ? `${tierName} · ${EFFORT_LABELS[effort]}` : tierName;
  const dishonored = tierHonored === false;
  const executedLabel = executedModelLabel(executedModel ?? "unknown");
  // The sentence names the default for the agent that ran it, not always Claude's.
  const executedAgent = inferExecutedAgent(executedModel) ?? "claude";

  const badge = (
    <Badge
      variant="outline"
      aria-label={
        dishonored
          ? `Model tier ${label} — not honored: orchestrator reported ${executedLabel}`
          : `Model tier: ${label}`
      }
      className={cn(
        "shrink-0 gap-1 text-[10px] font-normal border-zinc-300 text-zinc-700 dark:border-zinc-700 dark:text-zinc-200",
        dishonored && "cursor-help border-amber-500/40 text-amber-700 dark:border-amber-500/40 dark:text-amber-400",
        className,
      )}
    >
      <span className="text-muted-foreground">tier:</span>
      {label}
      {dishonored && (
        <span className="inline-flex items-center gap-0.5">
          <TriangleAlert className="size-2.5" />
          {`ran on ${executedLabel}`}
        </span>
      )}
    </Badge>
  );

  if (!dishonored) return badge;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-72 text-xs">
        {tierMismatchSentence(
          tier,
          executedModel ?? "unknown",
          platformDefaults.defaults[tier as ModelTierValue]?.[executedAgent]?.model,
          executedAgent
        )}
      </TooltipContent>
    </Tooltip>
  );
}
