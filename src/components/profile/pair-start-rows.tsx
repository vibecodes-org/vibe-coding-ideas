"use client";

import { TriangleAlert } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EffortSegmentedControl } from "@/components/shared/effort-segmented-control";
import {
  KNOWN_CODEX_MODELS,
  validateCodexModelValue,
  validateReasoningEffort,
} from "@/lib/codex-models";
import {
  antigravityEffortsFor,
  isAntigravityEffort,
  KNOWN_ANTIGRAVITY_MODELS,
  nextAntigravityEffort,
  validateAntigravityPair,
} from "@/lib/antigravity-models";
import type { ReasoningEffort } from "@/lib/platform-model-defaults";
import { MACHINE_DEFAULT_TERMINAL_MODEL } from "@/lib/terminal/model-resolution";
import {
  antigravityClaudeModelWarning,
  antigravityEffortHelp,
  antigravityModelHelp,
  codexEffortHelp,
  codexModelHelp,
  codexPrefillEffort,
  pairEffortDefaultSubLabel,
  siteModelOptionLabel,
} from "@/lib/terminal/terminal-settings-copy";
import type { ResolvedTerminalAntigravityModel, ResolvedTerminalCodexModel } from "@/lib/terminal/model-resolution";

/** The two agents whose starting model and effort are saved as one pair. */
export type PairAgent = "codex" | "antigravity";

export type PairValue = { model: string | null; effort: string | null };

const DEFAULT_VALUE = "__platform_default__";
const NAMES: Record<PairAgent, string> = { codex: "Codex", antigravity: "Antigravity" };

function modelOptions(agent: PairAgent): readonly { value: string; label: string }[] {
  return agent === "codex" ? KNOWN_CODEX_MODELS : KNOWN_ANTIGRAVITY_MODELS;
}

function modelLabel(agent: PairAgent, model: string): string {
  return modelOptions(agent).find((option) => option.value === model)?.label ?? model;
}

/** Whether a staged pair can't be saved. */
export function pairBlocked(agent: PairAgent, { model, effort }: PairValue): boolean {
  if (model === null) return false;
  if (model === MACHINE_DEFAULT_TERMINAL_MODEL) return effort !== null;
  if (agent === "antigravity") return !validateAntigravityPair(model, effort).ok;
  return !validateCodexModelValue(model).ok || effort === null;
}

/** The effort to stage with a newly picked model, so the pair a person sees doesn't jump. */
function effortFor(
  agent: PairAgent,
  model: string,
  current: string | null,
  platformPair: { model: string; effort: string | null } | null | undefined,
  fallbackPair: { model: string; effort: string }
): string | null {
  if (agent === "codex") {
    return (
      current ??
      codexPrefillEffort(
        platformPair?.effort != null ? { model: platformPair.model, effort: platformPair.effort } : null,
        fallbackPair,
        (effort) => validateReasoningEffort(effort).ok
      )
    );
  }
  const site = platformPair?.effort ?? fallbackPair.effort;
  return nextAntigravityEffort(
    model,
    isAntigravityEffort(current) ? current : null,
    isAntigravityEffort(site) ? site : null
  );
}

/**
 * "Starting model" and "Starting effort" for Codex and Antigravity: one
 * component, so the two can't drift apart.
 */
export function PairStartRows({
  agent,
  value,
  onChange,
  platformPair,
  fallbackPair,
  resolution,
  disabled,
}: {
  agent: PairAgent;
  value: PairValue;
  onChange: (next: PairValue) => void;
  /** The site default: undefined while loading, null when none is set. */
  platformPair: { model: string; effort: string | null } | null | undefined;
  /** The Standard tier's pair, used with no site default. */
  fallbackPair: { model: string; effort: string };
  /** What a fresh session really starts on; null while loading. */
  resolution: ResolvedTerminalCodexModel | ResolvedTerminalAntigravityModel | null;
  disabled: boolean;
}) {
  const name = NAMES[agent];
  const idBase = `terminal-${agent}`;
  const onDefault = value.model === null;
  const machine = value.model === MACHINE_DEFAULT_TERMINAL_MODEL;
  const blocked = pairBlocked(agent, value);
  const defaultOptionLabel = platformPair
    ? siteModelOptionLabel(modelLabel(agent, platformPair.model), "")
    : `Default (Standard tier: ${modelLabel(agent, fallbackPair.model)})`;
  const modelHelp =
    agent === "codex"
      ? codexModelHelp(resolution as ResolvedTerminalCodexModel | null)
      : antigravityModelHelp(resolution);
  const effortHelp =
    agent === "codex"
      ? codexEffortHelp(resolution as ResolvedTerminalCodexModel | null)
      : antigravityEffortHelp(resolution);
  const warning = agent === "antigravity" ? antigravityClaudeModelWarning(resolution?.pair?.model) : null;

  function handleModelChange(next: string) {
    if (next === DEFAULT_VALUE) onChange({ model: null, effort: null });
    else if (next === MACHINE_DEFAULT_TERMINAL_MODEL) onChange({ model: next, effort: null });
    else onChange({ model: next, effort: effortFor(agent, next, value.effort, platformPair, fallbackPair) });
  }

  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${idBase}-starting-model`} className="text-sm">
          Starting model
        </Label>
        <Select value={value.model ?? DEFAULT_VALUE} onValueChange={handleModelChange} disabled={disabled}>
          <SelectTrigger
            id={`${idBase}-starting-model`}
            aria-label={`${name} starting model`}
            aria-describedby={`${idBase}-model-help`}
            className="w-full gap-1 sm:gap-2"
          >
            <SelectValue>
              {onDefault ? (
                <span className="text-muted-foreground">{defaultOptionLabel}</span>
              ) : machine ? (
                "My machine's default"
              ) : (
                modelLabel(agent, value.model!)
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={DEFAULT_VALUE}>{defaultOptionLabel}</SelectItem>
            <SelectItem value={MACHINE_DEFAULT_TERMINAL_MODEL}>My machine&apos;s default</SelectItem>
            <SelectSeparator />
            {modelOptions(agent).map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {blocked && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-rose-500">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            Choose a valid {name} model and reasoning effort.
          </p>
        )}
        <p id={`${idBase}-model-help`} className="text-[11px] text-muted-foreground">
          {modelHelp}
        </p>
        {warning && (
          <p className="flex items-start gap-1.5 text-[11px] text-amber-600 dark:text-amber-500">
            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
            {warning}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label id={`${idBase}-effort-label`} className="block text-sm leading-snug">
          Starting effort
        </Label>
        <EffortSegmentedControl
          agent={agent}
          value={onDefault ? null : machine ? undefined : ((value.effort ?? undefined) as ReasoningEffort | undefined)}
          showDefaultPressed={onDefault ? ((resolution?.pair?.effort ?? undefined) as ReasoningEffort | undefined) : undefined}
          levelsDisabled={onDefault || machine}
          availableLevels={agent === "antigravity" && !onDefault && !machine ? antigravityEffortsFor(value.model!) : undefined}
          onChange={(effort) => onChange({ model: value.model, effort })}
          disabled={disabled}
          describedById={`${idBase}-effort-help`}
          groupLabel={`${name} starting effort`}
          defaultOption={{
            onSelect: () => onChange({ model: null, effort: null }),
            subLabel: pairEffortDefaultSubLabel(platformPair, machine),
            disabled: machine,
          }}
        />
        <p id={`${idBase}-effort-help`} className="text-[11px] text-muted-foreground">
          {effortHelp}
        </p>
      </div>
    </>
  );
}
