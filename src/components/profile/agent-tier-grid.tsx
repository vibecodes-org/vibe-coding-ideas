"use client";

import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EffortSegmentedControl } from "@/components/shared/effort-segmented-control";
import { cn } from "@/lib/utils";
import { capitalizeModelName, MODEL_TIER_WHEN_TO_USE, type ModelAlias, type ModelTierValue } from "@/lib/constants";
import { isKnownCodexModel, KNOWN_CODEX_MODELS, validateCodexModelValue, type ReasoningEffort } from "@/lib/codex-models";
import {
  ANTIGRAVITY_TIER_MODELS,
  antigravityEffortsFor,
  antigravityModelLabel,
} from "@/lib/antigravity-models";
import type {
  AgentAwarePlatformModelDefaults,
  AgentAwareUserModelTierMap,
  AgentKind,
  AgentTierEntry,
} from "@/lib/platform-model-defaults";

// Radix Select can't use "" as an item value, so "follow the platform
// default" uses this sentinel (unset key in the staged map).
const PLATFORM_DEFAULT_VALUE = "__platform_default__";
// The Codex model column's "Custom…" escape hatch.
const CODEX_CUSTOM_VALUE = "__codex_custom__";

export const CLAUDE_MODEL_OPTIONS: { value: ModelAlias; label: string; gloss: string }[] = [
  { value: "fable", label: "Fable", gloss: "Most capable — frontier reasoning" },
  { value: "opus", label: "Opus", gloss: "Deep reasoning — previous flagship" },
  { value: "sonnet", label: "Sonnet", gloss: "Balanced speed & quality" },
  { value: "haiku", label: "Haiku", gloss: "Fastest & lowest cost" },
];

export const TIER_FIELDS: { tier: ModelTierValue; label: string }[] = [
  { tier: "frontier", label: "Frontier" },
  { tier: "standard", label: "Standard" },
  { tier: "cheap", label: "Cheap" },
];

export const AGENT_LABELS: Record<AgentKind, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** How a model reads on screen for each agent. */
function modelName(agent: AgentKind, model: string): string {
  if (agent === "claude") return capitalizeModelName(model);
  return agent === "antigravity" ? antigravityModelLabel(model) : model;
}

/**
 * One agent's tier: the model control and the effort control, as two cells of
 * the grid (stacked on a phone). Choosing a model clears the effort to unset;
 * switching back to Platform default clears both (FR-7 — the pair is atomic).
 */
function AgentTierCells({
  tier,
  agent,
  staged,
  platformEntry,
  disabled,
  customMode,
  onToggleCustom,
  onModelChange,
  onEffortChange,
}: {
  tier: ModelTierValue;
  agent: AgentKind;
  staged: Partial<AgentTierEntry> | undefined;
  platformEntry: AgentTierEntry;
  disabled: boolean;
  customMode: boolean;
  onToggleCustom: (custom: boolean) => void;
  onModelChange: (model: string | null) => void;
  onEffortChange: (effort: ReasoningEffort) => void;
}) {
  const idBase = `model-tier-${tier}-${agent}`;
  const errorId = `${idBase}-error`;
  const codexErrorId = `${idBase}-codex-error`;
  const codexNovelId = `${idBase}-codex-novel`;
  const hasOverride = staged?.model !== undefined;
  const missingEffort = hasOverride && staged?.effort === undefined;
  const platformLabel = modelName(agent, platformEntry.model);
  // Carbon has no X-High, so Antigravity's strip follows the chosen model.
  const availableLevels =
    agent === "antigravity" && staged?.model !== undefined ? antigravityEffortsFor(staged.model) : undefined;

  const codexValidation =
    agent === "codex" && customMode && staged?.model !== undefined
      ? validateCodexModelValue(staged.model)
      : { ok: true as const };
  const codexBlocked = agent === "codex" && customMode && !codexValidation.ok;
  const codexIsNovel =
    agent === "codex" &&
    customMode &&
    codexValidation.ok &&
    staged?.model !== undefined &&
    staged.model.trim().length > 0 &&
    !isKnownCodexModel(staged.model.trim());

  const options: { value: string; label: string; gloss?: string }[] =
    agent === "claude"
      ? CLAUDE_MODEL_OPTIONS
      : agent === "codex"
        ? [...KNOWN_CODEX_MODELS]
        : ANTIGRAVITY_TIER_MODELS.map((value) => ({ value, label: antigravityModelLabel(value) }));

  const modelControl =
    agent === "codex" && customMode ? (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={idBase}
            value={staged?.model ?? ""}
            onChange={(e) => onModelChange(e.target.value)}
            placeholder="e.g. gpt-6.2-astra"
            disabled={disabled}
            aria-invalid={codexBlocked || undefined}
            aria-describedby={codexBlocked ? codexErrorId : codexIsNovel ? codexNovelId : undefined}
            className={cn(
              "min-w-0 flex-1",
              codexBlocked && "border-rose-500 focus-visible:ring-rose-500/30",
              !codexBlocked && codexIsNovel && "border-amber-500 focus-visible:ring-amber-500/30 dark:border-amber-500"
            )}
          />
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onToggleCustom(false)}>
            Choose known…
          </Button>
        </div>
        {codexBlocked && !codexValidation.ok && (
          <p id={codexErrorId} role="alert" className="flex items-center gap-1.5 text-[11px] text-rose-500">
            <TriangleAlert className="h-3 w-3 shrink-0" />
            {codexValidation.reason}
          </p>
        )}
        {!codexBlocked && codexIsNovel && (
          <p id={codexNovelId} className="flex items-start gap-1.5 text-[11px] text-amber-600 dark:text-amber-500">
            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
            Not a known Codex family — sent to Codex exactly as typed. If Codex rejects it, the step falls back at
            claim time.
          </p>
        )}
      </div>
    ) : (
      <Select
        value={staged?.model ?? PLATFORM_DEFAULT_VALUE}
        onValueChange={(v) => {
          if (v === CODEX_CUSTOM_VALUE) {
            onToggleCustom(true);
            return;
          }
          onModelChange(v === PLATFORM_DEFAULT_VALUE ? null : v);
        }}
        disabled={disabled}
      >
        <SelectTrigger id={idBase} className="w-full" aria-label={`${AGENT_LABELS[agent]} model — ${tier}`}>
          <SelectValue>
            {hasOverride ? (
              (options.find((m) => m.value === staged?.model)?.label ?? staged?.model)
            ) : (
              <span className="text-muted-foreground">{platformLabel} (default)</span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={PLATFORM_DEFAULT_VALUE}>Platform default ({platformLabel})</SelectItem>
          <SelectSeparator />
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.label}
              {opt.gloss && <span className="text-muted-foreground"> — {opt.gloss}</span>}
            </SelectItem>
          ))}
          {agent === "codex" && (
            <>
              <SelectSeparator />
              <SelectItem value={CODEX_CUSTOM_VALUE}>Custom… (type a model id)</SelectItem>
            </>
          )}
        </SelectContent>
      </Select>
    );

  return (
    <>
      <div className="min-w-0">{modelControl}</div>
      <div className="min-w-0 space-y-1">
        <span className="block text-[10px] text-muted-foreground sm:hidden">Effort</span>
        <EffortSegmentedControl
          agent={agent}
          value={staged?.effort}
          showDefaultPressed={!hasOverride ? platformEntry.effort : undefined}
          availableLevels={availableLevels}
          disabled={disabled || !hasOverride}
          onChange={onEffortChange}
          invalid={missingEffort}
          describedById={missingEffort ? errorId : undefined}
        />
        {missingEffort && (
          <p id={errorId} role="alert" className="flex items-start gap-1.5 text-[11px] text-rose-500">
            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
            <span>
              <b>Choose a reasoning effort for {modelName(agent, staged!.model!)}.</b> A model needs an effort — pick
              Low, Medium or High, or switch the model back to Platform default.
            </span>
          </p>
        )}
      </div>
    </>
  );
}

/** The three workflow tiers for the agent whose tab is open. */
export function AgentTierGrid({
  agent,
  staged,
  platform,
  loading,
  disabled,
  customTiers,
  onToggleCustom,
  onModelChange,
  onEffortChange,
}: {
  agent: AgentKind;
  staged: AgentAwareUserModelTierMap;
  platform: AgentAwarePlatformModelDefaults["defaults"];
  loading: boolean;
  disabled: boolean;
  /** Tiers whose Codex model is being typed by hand. */
  customTiers: Record<string, boolean>;
  onToggleCustom: (tier: ModelTierValue, custom: boolean) => void;
  onModelChange: (tier: ModelTierValue, model: string | null) => void;
  onEffortChange: (tier: ModelTierValue, effort: ReasoningEffort) => void;
}) {
  return (
    <div
      className="grid grid-cols-1 gap-x-3 gap-y-1.5 sm:grid-cols-[100px_minmax(0,1fr)_minmax(0,1.15fr)] sm:gap-y-3"
      aria-busy={loading || undefined}
      aria-label={loading ? "Loading model tiers" : undefined}
    >
      <div className="hidden sm:block" />
      <div className="hidden border-b pb-1 text-xs font-semibold text-muted-foreground sm:block">Model</div>
      <div className="hidden border-b pb-1 text-xs font-semibold text-muted-foreground sm:block">Effort</div>

      {TIER_FIELDS.map(({ tier, label }) => (
        <div key={tier} className="contents">
          <div className="pt-1.5 not-first:mt-2.5 sm:not-first:mt-0">
            <p className="text-sm font-semibold">{label}</p>
            <p className="text-[11px] text-muted-foreground">{MODEL_TIER_WHEN_TO_USE[tier]}</p>
          </div>
          {loading ? (
            <>
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </>
          ) : (
            <AgentTierCells
              tier={tier}
              agent={agent}
              staged={staged[tier]?.[agent]}
              platformEntry={platform[tier][agent]}
              disabled={disabled}
              customMode={agent === "codex" && (customTiers[tier] ?? false)}
              onToggleCustom={(custom) => onToggleCustom(tier, custom)}
              onModelChange={(model) => onModelChange(tier, model)}
              onEffortChange={(effort) => onEffortChange(tier, effort)}
            />
          )}
        </div>
      ))}
    </div>
  );
}
