"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Lock, TriangleAlert } from "lucide-react";
import { cn, formatRelativeTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  getPlatformTerminalModelDefaultForAdmin,
  updatePlatformTerminalModelDefault,
  getAgentAwarePlatformModelDefaultsForAdmin,
  updateAgentAwarePlatformModelDefaults,
  type PlatformTerminalModelAudit,
  type AgentAwarePlatformModelDefaultsAudit,
  getPlatformTerminalCodexModelDefaultForAdmin,
  updatePlatformTerminalCodexModelDefault,
  type PlatformTerminalCodexModelAudit,
  getPlatformTerminalAntigravityModelDefaultForAdmin,
  updatePlatformTerminalAntigravityModelDefault,
  type PlatformTerminalAntigravityModelAudit,
  getPlatformTerminalEffortDefaultForAdmin,
  updatePlatformTerminalEffortDefault,
  type PlatformTerminalEffortAudit,
  getPlatformTerminalAutoCompactDefaultForAdmin,
  updatePlatformTerminalAutoCompactDefault,
  type PlatformTerminalAutoCompactAudit,
} from "@/actions/admin-platform";
import { setPlatformAgentAwareModelDefaultsCache } from "@/hooks/use-platform-model-defaults";
import { setPlatformTerminalModelDefaultCache } from "@/hooks/use-platform-terminal-model-default";
import { setPlatformTerminalEffortDefaultCache } from "@/hooks/use-platform-terminal-effort-default";
import { EFFORT_LABELS, isClaudeEffort } from "@/lib/terminal/claude-effort";
import { setPlatformTerminalAutoCompactDefaultCache } from "@/hooks/use-platform-terminal-auto-compact-default";
import {
  AUTO_COMPACT_OWN_SIZE_TEXT,
  autoCompactShortLabel,
  isAutoCompactStep,
} from "@/lib/terminal/auto-compact";
import { setPlatformTerminalCodexModelDefaultCache } from "@/hooks/use-platform-terminal-codex-model-default";
import { setPlatformTerminalAntigravityModelDefaultCache } from "@/hooks/use-terminal-pair-starts";
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  ANTIGRAVITY_TIER_MODELS,
  KNOWN_ANTIGRAVITY_MODELS,
  antigravityEffortWithin,
  antigravityEffortsFor,
  antigravityModelLabel,
  isAntigravityEffort,
  isKnownAntigravityModel,
  nextAntigravityEffort,
  validateAntigravityModelValue,
} from "@/lib/antigravity-models";
import { antigravityClaudeModelWarning } from "@/lib/terminal/terminal-settings-copy";
import {
  SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  type AgentAwarePlatformModelDefaults,
  type AgentTierEntry,
  type AgentKind,
} from "@/lib/platform-model-defaults";
import { MODEL_TIER_WHEN_TO_USE, capitalizeModelName, type ModelTierValue } from "@/lib/constants";
import {
  validateTerminalModelValue,
  capitalizeTerminalModelName,
  type TerminalAntigravityModelPair,
} from "@/lib/terminal/model-resolution";
import { KNOWN_CODEX_MODELS, isKnownCodexModel, validateCodexModelValue, type ReasoningEffort } from "@/lib/codex-models";
import { AutoCompactSegmentedControl, EffortSegmentedControl } from "@/components/shared/effort-segmented-control";

// The 4 aliases the per-user Models dialog already offers (model-tier-settings.tsx's
// MODEL_OPTIONS) — "known" here means "selectable with one tap, no typo-guard needed".
const KNOWN_MODEL_OPTIONS = [
  { value: "fable", label: "Fable", gloss: "Most capable — frontier reasoning" },
  { value: "opus", label: "Opus", gloss: "Deep reasoning — previous flagship" },
  { value: "sonnet", label: "Sonnet", gloss: "Balanced speed & quality" },
  { value: "haiku", label: "Haiku", gloss: "Fastest & lowest cost" },
] as const;
const KNOWN_MODEL_VALUES = new Set<string>(KNOWN_MODEL_OPTIONS.map((o) => o.value));

const CUSTOM_VALUE = "__custom__";

const TIER_FIELDS: { tier: ModelTierValue; label: string }[] = [
  { tier: "frontier", label: "Frontier" },
  { tier: "standard", label: "Standard" },
  { tier: "cheap", label: "Cheap" },
];

// Fixed set of fallback rows (Panel B), one per agent's known models, mirroring
// the seed's chain. The fallback map is keyed by resolved MODEL, not by tier, and
// carries no effort: the tier defaults above do.
const FALLBACK_ROWS: Record<AgentKind, readonly string[]> = {
  claude: ["fable", "opus", "sonnet", "haiku"],
  codex: KNOWN_CODEX_MODELS.map((m) => m.value),
  antigravity: ANTIGRAVITY_TIER_MODELS,
};

const AGENT_KINDS: AgentKind[] = ["claude", "codex", "antigravity"];
const AGENT_NAMES: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };

type StagedState = AgentAwarePlatformModelDefaults;

function stateEquals(a: StagedState, b: StagedState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `base` with one agent's tiers and fallback chain taken from `from`: each tab saves only its own. */
function withAgent(base: StagedState, from: StagedState, agent: AgentKind): StagedState {
  const tier = (t: ModelTierValue) => ({ ...base.defaults[t], [agent]: from.defaults[t][agent] });
  return {
    defaults: { frontier: tier("frontier"), standard: tier("standard"), cheap: tier("cheap") },
    fallback: { ...base.fallback, [agent]: from.fallback[agent] },
  };
}

function agentDirty(staged: StagedState, persisted: StagedState, agent: AgentKind): boolean {
  return !stateEquals(withAgent(persisted, staged, agent), persisted);
}

function agentModelValues(state: StagedState, agent: AgentKind): string[] {
  return [
    ...TIER_FIELDS.map(({ tier }) => state.defaults[tier][agent].model),
    ...Object.values<string>(state.fallback[agent]),
  ];
}

function isKnownAgentModel(agent: AgentKind, value: string): boolean {
  if (agent === "claude") return KNOWN_MODEL_VALUES.has(value);
  return agent === "codex" ? isKnownCodexModel(value) : ANTIGRAVITY_TIER_MODELS.includes(value);
}

function agentModelOptions(agent: AgentKind): readonly { value: string; label: string; gloss?: string }[] {
  if (agent === "claude") return KNOWN_MODEL_OPTIONS;
  if (agent === "codex") return KNOWN_CODEX_MODELS;
  return ANTIGRAVITY_TIER_MODELS.map((value) => ({ value, label: antigravityModelLabel(value) }));
}

function agentModelLabel(agent: AgentKind, value: string): string {
  return agentModelOptions(agent).find((o) => o.value === value)?.label ?? value;
}

/** One tier-default or fallback-chain model field: a Select of the agent's known
 *  models, plus a "Custom…" free-text escape hatch for Claude and Codex.
 *  Antigravity has none: a level runs only a known Gemini model. Codex custom
 *  values are also shell-safety validated, which blocks Save on its own. */
function AgentModelField({
  id,
  agent,
  label,
  ariaLabel,
  exclude,
  value,
  onChange,
  forceCustom,
  onToggleCustom,
  disabled,
}: {
  id: string;
  agent: AgentKind;
  /** Visible label; the tier grid has column headers instead and passes `ariaLabel`. */
  label?: string;
  ariaLabel?: string;
  /** A fallback can't be the model it backs up. */
  exclude?: string;
  value: string;
  onChange: (v: string) => void;
  forceCustom: boolean;
  onToggleCustom: (custom: boolean) => void;
  disabled: boolean;
}) {
  const hasCustom = agent !== "antigravity";
  const isCustom = hasCustom && (forceCustom || (value.length > 0 && !isKnownAgentModel(agent, value)));
  const isNovel = value.trim().length > 0 && !isKnownAgentModel(agent, value);
  const codexValidation = agent === "codex" && isCustom ? validateCodexModelValue(value) : { ok: true as const };
  const codexBlocked = !codexValidation.ok;

  return (
    <div className="space-y-1.5">
      {label && (
        <Label htmlFor={id} className="text-xs">
          {label}
        </Label>
      )}
      {isCustom ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={id}
            aria-label={ariaLabel}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={agent === "claude" ? "e.g. opus-5.5" : "e.g. gpt-6.2-astra"}
            disabled={disabled}
            aria-invalid={codexBlocked || undefined}
            aria-describedby={codexBlocked ? `${id}-error` : isNovel ? "platform-defaults-novel-warning" : undefined}
            className={cn(
              "min-w-[10rem] flex-1",
              codexBlocked && "border-rose-500 focus-visible:ring-rose-500/30",
              !codexBlocked && isNovel && "border-amber-500 focus-visible:ring-amber-500/30 dark:border-amber-500"
            )}
          />
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onToggleCustom(false)}>
            Choose known…
          </Button>
        </div>
      ) : (
        <Select
          value={value}
          disabled={disabled}
          onValueChange={(v) => {
            if (v === CUSTOM_VALUE) {
              onToggleCustom(true);
            } else {
              onToggleCustom(false);
              onChange(v);
            }
          }}
        >
          <SelectTrigger id={id} aria-label={ariaLabel} className="w-full">
            <SelectValue>{agentModelLabel(agent, value)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {agentModelOptions(agent)
              .filter((o) => o.value !== exclude)
              .map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                  {o.gloss && <span className="text-muted-foreground"> — {o.gloss}</span>}
                </SelectItem>
              ))}
            {hasCustom && (
              <>
                <SelectSeparator />
                <SelectItem value={CUSTOM_VALUE}>Custom… (type a new family)</SelectItem>
              </>
            )}
          </SelectContent>
        </Select>
      )}
      {!codexValidation.ok && (
        <p id={`${id}-error`} role="alert" className="flex items-center gap-1.5 text-xs text-rose-500">
          <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
          {codexValidation.reason}
        </p>
      )}
    </div>
  );
}

/** One tier's row in Panel A: model and effort as two grid cells, stacked on a phone. */
function AdminTierCells({
  tier,
  tierLabel,
  agent,
  entry,
  onModelChange,
  onEffortChange,
  forceCustom,
  onToggleCustom,
  disabled,
}: {
  tier: ModelTierValue;
  tierLabel: string;
  agent: AgentKind;
  entry: AgentTierEntry;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: ReasoningEffort) => void;
  forceCustom: boolean;
  onToggleCustom: (custom: boolean) => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className="min-w-0">
        <AgentModelField
          id={`platform-default-${tier}-${agent}`}
          agent={agent}
          ariaLabel={`${tierLabel} model for ${AGENT_NAMES[agent]}`}
          value={entry.model}
          onChange={onModelChange}
          forceCustom={forceCustom}
          onToggleCustom={onToggleCustom}
          disabled={disabled}
        />
      </div>
      <div className="min-w-0 space-y-1">
        <span className="block text-[10px] text-muted-foreground sm:hidden">Effort</span>
        <EffortSegmentedControl
          agent={agent}
          value={entry.effort}
          // Carbon has no X-High, so Antigravity's strip follows the chosen model.
          availableLevels={agent === "antigravity" ? antigravityEffortsFor(entry.model) : undefined}
          groupLabel={`${tierLabel} effort for ${AGENT_NAMES[agent]}`}
          disabled={disabled}
          onChange={onEffortChange}
        />
      </div>
    </>
  );
}

/** The amber "check this before you save" box for a model VibeCodes doesn't know. */
function NovelModelWarning({
  id,
  models,
  confirmed,
  onConfirm,
}: {
  id: string;
  models: string[];
  confirmed: boolean;
  onConfirm: (confirmed: boolean) => void;
}) {
  return (
    <div id={id} className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      <div className="min-w-0 space-y-2">
        <p className="break-words">
          <b>{models.join(", ")}</b> isn&apos;t a model VibeCodes knows. Check it before you save, because it applies to
          everyone.
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={confirmed} onCheckedChange={(c) => onConfirm(c === true)} />
          I&apos;ve verified this value is valid
        </label>
      </div>
    </div>
  );
}

function PlatformAccessDenied() {
  return (
    <div className="rounded-lg border p-10 text-center">
      <Lock className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
      <p className="mb-1 font-semibold">Super-admin access required</p>
      <p className="text-sm text-muted-foreground">
        Platform model defaults can only be changed by super-admins.
      </p>
    </div>
  );
}

/**
 * Super-admin-only "Platform" tab, first card of the open agent's tab: Panel A
 * (per-tier platform defaults) + Panel B (fallback chain). One instance serves
 * all three agents so unsaved changes survive a tab switch; Save, Cancel and
 * Reset touch only the open agent.
 * Self-fetches via a server action (mirrors TierAdherenceDashboard's pattern)
 * rather than the page-level SSR prop pattern the rest of /admin uses, so
 * this card gets its own genuine loading/error states. The server action
 * independently re-checks is_super_admin on save (defence in depth) — the
 * `isSuperAdmin` prop here only controls what this tab RENDERS.
 */
export function AdminPlatformDashboard({
  isSuperAdmin,
  agent,
  onDirtyChange,
}: {
  isSuperAdmin: boolean;
  agent: AgentKind;
  /** The agents with unsaved tier changes, comma separated. */
  onDirtyChange?: (dirtyAgents: string) => void;
}) {
  const [loadState, setLoadState] = useState<"loading" | "error" | "ready">("loading");
  const [reloadToken, setReloadToken] = useState(0);
  const [audit, setAudit] = useState<AgentAwarePlatformModelDefaultsAudit | null>(null);
  const [persisted, setPersisted] = useState<StagedState>(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  const [staged, setStaged] = useState<StagedState>(SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS);
  const [customFields, setCustomFields] = useState<Record<string, boolean>>({});
  const [confirmedNovel, setConfirmedNovel] = useState<Partial<Record<AgentKind, boolean>>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    setLoadState("loading");
    getAgentAwarePlatformModelDefaultsForAdmin()
      .then((result) => {
        if (cancelled) return;
        setAudit(result);
        setPersisted(result.value);
        setStaged(result.value);
        setLoadState("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, reloadToken]);

  const dirtyAgents = AGENT_KINDS.filter((a) => agentDirty(staged, persisted, a)).join(",");
  useEffect(() => {
    onDirtyChange?.(dirtyAgents);
  }, [dirtyAgents, onDirtyChange]);

  if (!isSuperAdmin) return <PlatformAccessDenied />;

  if (loadState === "loading") {
    return (
      <div className="space-y-4 rounded-lg border p-4 sm:p-6">
        <Skeleton className="h-5 w-48" />
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-9 w-full" />
          </div>
        ))}
      </div>
    );
  }

  if (loadState === "error") {
    return (
      <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-6 text-center">
        <p className="text-sm text-red-400">Failed to load platform model defaults.</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => setReloadToken((t) => t + 1)}>
          Retry
        </Button>
      </div>
    );
  }

  const name = AGENT_NAMES[agent];
  const isDirty = agentDirty(staged, persisted, agent);
  const values = agentModelValues(staged, agent);
  const novelValues = [...new Set(values.filter((v) => v.trim().length > 0 && !isKnownAgentModel(agent, v)))];
  const hasNovelValue = novelValues.length > 0;
  const isConfirmed = confirmedNovel[agent] ?? false;
  const hasBlockedCodexValue = agent === "codex" && values.some((v) => !validateCodexModelValue(v).ok);
  const hasEmptyValue = values.some((v) => !v.trim());
  const saveDisabled =
    saving || !isDirty || hasBlockedCodexValue || hasEmptyValue || (hasNovelValue && !isConfirmed);

  function setFieldCustom(id: string, custom: boolean) {
    setCustomFields((prev) => ({ ...prev, [id]: custom }));
  }

  function setTierEntry(tier: ModelTierValue, entry: AgentTierEntry) {
    setStaged((prev) => ({
      ...prev,
      defaults: { ...prev.defaults, [tier]: { ...prev.defaults[tier], [agent]: entry } },
    }));
  }

  function handleModelChange(tier: ModelTierValue, model: string) {
    const current = staged.defaults[tier][agent];
    const effort =
      agent === "antigravity" && isAntigravityEffort(current.effort)
        ? antigravityEffortWithin(model, current.effort)
        : current.effort;
    setTierEntry(tier, { ...current, model, effort });
  }

  function handleFallbackChange(key: string, value: string) {
    setStaged((prev) => ({
      ...prev,
      fallback: { ...prev.fallback, [agent]: { ...prev.fallback[agent], [key]: value } },
    }));
  }

  /** Forget this agent's typed-model and tick-box state; the other tabs keep theirs. */
  function clearFieldState() {
    setCustomFields((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([key]) => !key.split(":").includes(agent)))
    );
    setConfirmedNovel((prev) => ({ ...prev, [agent]: false }));
  }

  function handleCancel() {
    setStaged((prev) => withAgent(prev, persisted, agent));
    clearFieldState();
  }

  function handleResetToSeed() {
    // Local staging only — like the per-user Models dialog's "Reset to
    // defaults", this doesn't persist until Save is clicked.
    setStaged((prev) => withAgent(prev, SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS, agent));
    clearFieldState();
  }

  async function handleSave() {
    setSaving(true);
    try {
      // The three agents share one row: send what's saved, with only this agent's part replaced.
      await updateAgentAwarePlatformModelDefaults(withAgent(persisted, staged, agent));
      const fresh = await getAgentAwarePlatformModelDefaultsForAdmin();
      setAudit(fresh);
      setPersisted(fresh.value);
      setStaged((prev) =>
        AGENT_KINDS.filter((a) => a !== agent && agentDirty(prev, persisted, a)).reduce(
          (next, a) => withAgent(next, prev, a),
          fresh.value
        )
      );
      clearFieldState();
      setPlatformAgentAwareModelDefaultsCache(fresh.value);
      const frontier = fresh.value.defaults.frontier[agent];
      const model = agent === "claude" ? capitalizeModelName(frontier.model) : agentModelLabel(agent, frontier.model);
      toast.success(`Model tier defaults saved · ${name} frontier now runs on ${model} (${frontier.effort})`);
    } catch (err) {
      // Staged values are retained on error so the super-admin can retry
      // without re-entering everything.
      toast.error(err instanceof Error ? err.message : "Failed to save model tier defaults — try again");
    } finally {
      setSaving(false);
    }
  }

  const why = !isDirty
    ? "Save enables when you change a value."
    : hasBlockedCodexValue
      ? "Fix the invalid Codex model to enable Save."
      : hasNovelValue && !isConfirmed
        ? "Confirm the checkbox above to enable Save."
        : null;

  return (
    <div className="space-y-6 rounded-lg border p-4 sm:p-6">
      <div>
        <h3 className="font-semibold">Model tier defaults</h3>
        <p className="text-sm text-muted-foreground">
          The model and reasoning effort each workflow tier runs on platform-wide, for {name}. Changing a value takes
          effect on the <b>next</b> claim — no deploy. Per-user overrides in Profile → Model Tiers are unaffected.
        </p>
      </div>

      <div className="space-y-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Panel A · Tier defaults</p>
        <div className="grid grid-cols-1 gap-x-3 gap-y-1.5 sm:grid-cols-[110px_minmax(0,340px)_minmax(0,420px)] sm:gap-y-3">
          <div className="hidden sm:block" />
          <div className="hidden border-b pb-1 text-xs font-semibold text-muted-foreground sm:block">Model</div>
          <div className="hidden border-b pb-1 text-xs font-semibold text-muted-foreground sm:block">Effort</div>
          {TIER_FIELDS.map(({ tier, label }) => (
            <div key={`${agent}-${tier}`} className="contents">
              <div className="pt-1.5 not-first:mt-2.5 sm:not-first:mt-0">
                <p className="text-sm font-semibold">{label}</p>
                <p className="text-[11px] text-muted-foreground">{MODEL_TIER_WHEN_TO_USE[tier]}</p>
              </div>
              <AdminTierCells
                tier={tier}
                tierLabel={label}
                agent={agent}
                entry={staged.defaults[tier][agent]}
                onModelChange={(model) => handleModelChange(tier, model)}
                onEffortChange={(effort) => setTierEntry(tier, { ...staged.defaults[tier][agent], effort })}
                forceCustom={customFields[`default:${tier}:${agent}`] ?? false}
                onToggleCustom={(c) => setFieldCustom(`default:${tier}:${agent}`, c)}
                disabled={saving}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Panel B · Fallback chain{" "}
          <span className="font-normal normal-case tracking-normal text-muted-foreground">
            — used when a resolved model isn&apos;t on the caller&apos;s plan (model only — the tier defaults above
            carry the effort)
          </span>
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FALLBACK_ROWS[agent].map((key) => (
            <AgentModelField
              key={`${agent}-${key}`}
              id={`platform-fallback-${agent}-${key}`}
              agent={agent}
              label={`${agent === "claude" ? capitalizeModelName(key) : agentModelLabel(agent, key)} falls back to`}
              exclude={key}
              value={(staged.fallback[agent] as Record<string, string>)[key] ?? ""}
              onChange={(v) => handleFallbackChange(key, v)}
              forceCustom={customFields[`fallback:${agent}:${key}`] ?? false}
              onToggleCustom={(c) => setFieldCustom(`fallback:${agent}:${key}`, c)}
              disabled={saving}
            />
          ))}
        </div>
      </div>

      {audit && (
        <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
          {audit.isSeed ? (
            <span>Using code defaults — nothing saved yet. Saving writes the first row.</span>
          ) : (
            <span>
              Last changed by <b className="text-foreground">{audit.updatedBy?.full_name ?? "a super-admin"}</b>
              {audit.updatedAt ? ` · ${formatRelativeTime(audit.updatedAt)}` : ""} (any agent)
            </span>
          )}
        </div>
      )}

      {hasNovelValue && (
        <NovelModelWarning
          id="platform-defaults-novel-warning"
          models={novelValues}
          confirmed={isConfirmed}
          onConfirm={(c) => setConfirmedNovel((prev) => ({ ...prev, [agent]: c }))}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        {why && (
          <span id="platform-defaults-save-why" className="mr-auto text-xs text-muted-foreground">
            {why}
          </span>
        )}
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className={cn("px-2.5 sm:px-3", !why && "ml-auto")}
          onClick={handleResetToSeed}
          disabled={saving}
        >
          Reset to seed ({name})
        </Button>
        <Button type="button" variant="outline" size="sm" className="px-2.5 sm:px-3" onClick={handleCancel} disabled={saving || !isDirty}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          className="px-2.5 sm:px-3"
          onClick={handleSave}
          disabled={saveDisabled}
          aria-describedby={why ? "platform-defaults-save-why" : undefined}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}

const NO_TERMINAL_DEFAULT_VALUE = "__no_default__";
const NO_CODEX_TERMINAL_DEFAULT = "__no_codex_default__";
const NO_ANTIGRAVITY_TERMINAL_DEFAULT = "__no_antigravity_default__";

type CardLoadState = "loading" | "error" | "ready";
type AuditStamp = { updatedBy: { full_name: string | null } | null; updatedAt: string | null };

/**
 * Shared shell for the two per-agent terminal cards (task fae2ce4f): title,
 * description, one loading skeleton, one error box with Retry. Both agents
 * render through it so their cards cannot drift apart.
 */
function TerminalSettingsCard({
  title,
  description,
  loadState,
  loadError,
  onRetry,
  children,
}: {
  title: string;
  description: React.ReactNode;
  loadState: CardLoadState;
  loadError: string;
  onRetry: () => void;
  children: React.ReactNode;
}) {
  if (loadState === "loading") {
    return (
      <div className="space-y-4 rounded-lg border p-4 sm:p-6">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full max-w-md" />
        <div className="max-w-[420px] space-y-1.5">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-9 w-full" />
        </div>
      </div>
    );
  }
  if (loadState === "error") {
    return (
      <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-6 text-center">
        <p className="text-sm text-red-400">{loadError}</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-6 rounded-lg border p-4 sm:p-6">
      <div>
        <h3 className="font-semibold">{title}</h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

/** One setting inside a card: label, control, then its own small audit line. */
function TerminalSettingRow({
  label,
  htmlFor,
  labelId,
  children,
  audit,
}: {
  label: string;
  htmlFor?: string;
  labelId?: string;
  children: React.ReactNode;
  audit: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      {htmlFor ? (
        <Label htmlFor={htmlFor} id={labelId} className="block text-xs font-medium">
          {label}
        </Label>
      ) : (
        <span id={labelId} className="block text-xs font-medium">
          {label}
        </span>
      )}
      {children}
      <p className="text-[11px] text-muted-foreground">{audit}</p>
    </div>
  );
}

/** "Last changed by X · 3d ago", or the row's own "Not set: ..." sentence. */
function auditText(isSet: boolean, stamp: AuditStamp | null, notSet: string): React.ReactNode {
  if (!isSet || !stamp) return notSet;
  return (
    <>
      Last changed by <b className="text-foreground">{stamp.updatedBy?.full_name ?? "a super-admin"}</b>
      {stamp.updatedAt ? ` · ${formatRelativeTime(stamp.updatedAt)}` : ""}
    </>
  );
}

function TerminalCardFooter({
  whyId,
  isDirty,
  hint,
  saving,
  saveDisabled,
  onCancel,
  onSave,
}: {
  whyId: string;
  isDirty: boolean;
  hint: string | null;
  saving: boolean;
  saveDisabled: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-4">
      {!isDirty && (
        <span id={whyId} className="mr-auto text-xs text-muted-foreground">
          Save enables when you change a value.
        </span>
      )}
      {isDirty && hint && <span className="mr-auto text-xs text-muted-foreground">{hint}</span>}
      <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving || !isDirty}>
        Cancel
      </Button>
      <Button type="button" size="sm" onClick={onSave} disabled={saveDisabled} aria-describedby={!isDirty ? whyId : undefined}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}

type RowOutcome = { row: string; ok: true; text: string } | { row: string; ok: false; message: string | null };

/** Runs each dirty row's write on its own key; one failing never undoes another. */
async function settleRows(rows: { row: string; run: () => Promise<string> }[]): Promise<RowOutcome[]> {
  const results = await Promise.allSettled(rows.map((r) => r.run()));
  return results.map((res, i): RowOutcome =>
    res.status === "fulfilled"
      ? { row: rows[i].row, ok: true, text: res.value }
      : { row: rows[i].row, ok: false, message: res.reason instanceof Error ? res.reason.message : null }
  );
}

function failureToast(failed: Extract<RowOutcome, { ok: false }>[]): string {
  const names = failed.map((f) => f.row).join(" and ");
  if (failed.length === 1 && failed[0].message) return `Couldn't save the ${names} — ${failed[0].message}`;
  return `Couldn't save the ${names} — try again`;
}

const CLAUDE_TERMINAL_DESCRIPTION = (
  <>
    What new in-browser Claude Code sessions start with, site-wide. Takes effect on the <b>next</b> session launched
    or resumed, with no deploy, and running sessions untouched. Users can choose their own in Settings → Model
    Tiers, and theirs wins.
  </>
);

const CODEX_TERMINAL_DESCRIPTION = (
  <>
    What new in-browser Codex sessions start with, site-wide. Takes effect on the <b>next</b> session launched
    (memory limit: launched or resumed), with no deploy, and running sessions untouched. Users can choose their own
    in Settings → Model Tiers, and theirs wins.
  </>
);

const ANTIGRAVITY_TERMINAL_DESCRIPTION = (
  <>
    What new in-browser Antigravity sessions start with, site-wide. Takes effect on the <b>next</b> session launched,
    with no deploy, and running sessions untouched. Users can choose their own in Settings → Model Tiers, and theirs
    wins.
  </>
);

type TerminalCardProps = { isSuperAdmin: boolean; onDirtyChange?: (isDirty: boolean) => void };

/**
 * Admin "Claude Code terminal sessions" card (task fae2ce4f): the site-wide
 * starting model, starting effort and memory limit for in-browser Claude Code
 * sessions, one card and one Save. Each setting is still its own
 * platform_settings key with its own audit; Save writes only the rows that
 * changed, so changing one never touches another. "Not set" is the first
 * choice of every control (there is no seed and no Clear button): resolution
 * then omits the value and Claude Code decides.
 */
export function AdminClaudeTerminalCard({ isSuperAdmin, onDirtyChange }: TerminalCardProps) {
  const [loadState, setLoadState] = useState<CardLoadState>("loading");
  const [reloadToken, setReloadToken] = useState(0);
  const [modelAudit, setModelAudit] = useState<PlatformTerminalModelAudit | null>(null);
  const [effortAudit, setEffortAudit] = useState<PlatformTerminalEffortAudit | null>(null);
  const [memoryAudit, setMemoryAudit] = useState<PlatformTerminalAutoCompactAudit | null>(null);
  // "" = not set for the model, mapped to `null` only at the server-action boundary.
  const [persistedModel, setPersistedModel] = useState("");
  const [stagedModel, setStagedModel] = useState("");
  const [persistedEffort, setPersistedEffort] = useState<string | null>(null);
  const [stagedEffort, setStagedEffort] = useState<string | null>(null);
  const [persistedMemory, setPersistedMemory] = useState<number | null>(null);
  const [stagedMemory, setStagedMemory] = useState<number | null>(null);
  const [forceCustom, setForceCustom] = useState(false);
  const [confirmedNovel, setConfirmedNovel] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    setLoadState("loading");
    Promise.all([
      getPlatformTerminalModelDefaultForAdmin(),
      getPlatformTerminalEffortDefaultForAdmin(),
      getPlatformTerminalAutoCompactDefaultForAdmin("claude"),
    ])
      .then(([model, effort, memory]) => {
        if (cancelled) return;
        setModelAudit(model);
        setPersistedModel(model.value ?? "");
        setStagedModel(model.value ?? "");
        setEffortAudit(effort);
        setPersistedEffort(effort.value);
        setStagedEffort(effort.value);
        setMemoryAudit(memory);
        setPersistedMemory(memory.value);
        setStagedMemory(memory.value);
        setLoadState("ready");
      })
      .catch(() => {
        if (!cancelled) setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, reloadToken]);

  const modelDirty = stagedModel !== persistedModel;
  const effortDirty = stagedEffort !== persistedEffort;
  const memoryDirty = stagedMemory !== persistedMemory;
  const isDirty = modelDirty || effortDirty || memoryDirty;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  if (!isSuperAdmin) return <PlatformAccessDenied />;

  const isCustom = forceCustom || (stagedModel.length > 0 && !KNOWN_MODEL_VALUES.has(stagedModel));
  const structuralValidation = isCustom ? validateTerminalModelValue(stagedModel) : { ok: true as const };
  const structurallyBlocked = isCustom && !structuralValidation.ok;
  const isNovel = isCustom && structuralValidation.ok && !KNOWN_MODEL_VALUES.has(stagedModel.trim());
  const saveDisabled = saving || !isDirty || structurallyBlocked || (isNovel && !confirmedNovel);
  const hint = structurallyBlocked
    ? "Fix the model name to enable Save."
    : isNovel && !confirmedNovel
      ? "Confirm the checkbox above to enable Save."
      : null;

  function handleSelectChange(value: string) {
    if (value === CUSTOM_VALUE) {
      setForceCustom(true);
      return;
    }
    setForceCustom(false);
    setConfirmedNovel(false);
    setStagedModel(value === NO_TERMINAL_DEFAULT_VALUE ? "" : value);
  }

  function handleCancel() {
    setStagedModel(persistedModel);
    setStagedEffort(persistedEffort);
    setStagedMemory(persistedMemory);
    setForceCustom(false);
    setConfirmedNovel(false);
  }

  async function handleSave() {
    setSaving(true);
    const rows: { row: string; run: () => Promise<string> }[] = [];
    if (modelDirty) {
      rows.push({
        row: "starting model",
        run: async () => {
          const saved = await updatePlatformTerminalModelDefault(stagedModel.trim().length > 0 ? stagedModel.trim() : null);
          const fresh = await getPlatformTerminalModelDefaultForAdmin();
          setModelAudit(fresh);
          setPersistedModel(fresh.value ?? "");
          setStagedModel(fresh.value ?? "");
          setForceCustom(false);
          setConfirmedNovel(false);
          setPlatformTerminalModelDefaultCache(fresh.value);
          return saved ? `model ${capitalizeTerminalModelName(saved)}` : "model not set";
        },
      });
    }
    if (effortDirty) {
      rows.push({
        row: "starting effort",
        run: async () => {
          const saved = await updatePlatformTerminalEffortDefault(stagedEffort);
          const fresh = await getPlatformTerminalEffortDefaultForAdmin();
          setEffortAudit(fresh);
          setPersistedEffort(fresh.value);
          setStagedEffort(fresh.value);
          setPlatformTerminalEffortDefaultCache(fresh.value);
          return saved && isClaudeEffort(saved) ? `effort ${EFFORT_LABELS[saved]}` : "effort not set";
        },
      });
    }
    if (memoryDirty) {
      rows.push({
        row: "memory limit",
        run: async () => {
          const saved = await updatePlatformTerminalAutoCompactDefault("claude", stagedMemory);
          const fresh = await getPlatformTerminalAutoCompactDefaultForAdmin("claude");
          setMemoryAudit(fresh);
          setPersistedMemory(fresh.value);
          setStagedMemory(fresh.value);
          setPlatformTerminalAutoCompactDefaultCache("claude", fresh.value);
          return saved !== null ? `memory limit ${autoCompactShortLabel(saved)}` : "memory limit not set";
        },
      });
    }
    try {
      const outcomes = await settleRows(rows);
      const failed = outcomes.filter((o): o is Extract<RowOutcome, { ok: false }> => !o.ok);
      if (failed.length > 0) toast.error(failureToast(failed));
      else toast.success(`Claude Code site defaults saved · ${outcomes.map((o) => (o.ok ? o.text : "")).join(", ")}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <TerminalSettingsCard
      title="Claude Code terminal sessions"
      description={CLAUDE_TERMINAL_DESCRIPTION}
      loadState={loadState}
      loadError="Failed to load the Claude Code terminal settings."
      onRetry={() => setReloadToken((t) => t + 1)}
    >
      <TerminalSettingRow
        label="Starting model"
        htmlFor="platform-terminal-model"
        audit={auditText(
          modelAudit?.value != null,
          modelAudit,
          "Not set: each user's machine decides which model to start on."
        )}
      >
        {isCustom ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="platform-terminal-model"
              value={stagedModel}
              onChange={(e) => setStagedModel(e.target.value)}
              placeholder="e.g. opus-5.5"
              disabled={saving}
              aria-invalid={structurallyBlocked}
              aria-describedby={
                structurallyBlocked
                  ? "platform-terminal-model-error"
                  : isNovel
                    ? "platform-terminal-model-novel-warning"
                    : undefined
              }
              className={cn(
                "min-w-[10rem] flex-1",
                structurallyBlocked && "border-rose-500 focus-visible:ring-rose-500/30",
                !structurallyBlocked && isNovel && "border-amber-500 focus-visible:ring-amber-500/30 dark:border-amber-500"
              )}
            />
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setForceCustom(false)}>
              Choose known…
            </Button>
          </div>
        ) : (
          <Select value={stagedModel || NO_TERMINAL_DEFAULT_VALUE} disabled={saving} onValueChange={handleSelectChange}>
            <SelectTrigger id="platform-terminal-model" className="w-full">
              <SelectValue>
                {stagedModel
                  ? (KNOWN_MODEL_OPTIONS.find((o) => o.value === stagedModel)?.label ?? stagedModel)
                  : "Not set — each user's machine decides"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TERMINAL_DEFAULT_VALUE}>Not set — each user&apos;s machine decides</SelectItem>
              <SelectSeparator />
              {KNOWN_MODEL_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label} <span className="text-muted-foreground">— {o.gloss}</span>
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value={CUSTOM_VALUE}>Custom… (type a new family)</SelectItem>
            </SelectContent>
          </Select>
        )}
        {structurallyBlocked && !structuralValidation.ok && (
          <p id="platform-terminal-model-error" role="alert" className="flex items-center gap-1.5 text-xs text-rose-500">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            {structuralValidation.reason}
          </p>
        )}
      </TerminalSettingRow>

      {isNovel && (
        <div
          id="platform-terminal-model-novel-warning"
          className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
        >
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div className="space-y-2">
            <p>
              This isn&apos;t a known model alias. Every user&apos;s fresh terminal session will run{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">claude --model {stagedModel}</code> verbatim — if
              Claude rejects it, <b>every launch platform-wide</b> shows an error in the terminal until this is
              corrected.
            </p>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={confirmedNovel} onCheckedChange={(c) => setConfirmedNovel(c === true)} />
              I&apos;ve verified this value works with the Claude CLI
            </label>
          </div>
        </div>
      )}

      <TerminalSettingRow
        label="Starting effort"
        labelId="platform-terminal-effort-label"
        audit={auditText(
          effortAudit?.value != null,
          effortAudit,
          "Not set: Claude Code decides (today's behaviour)."
        )}
      >
        <EffortSegmentedControl
          agent="claude"
          value={isClaudeEffort(stagedEffort) ? stagedEffort : null}
          disabled={saving}
          onChange={(effort) => setStagedEffort(effort)}
          groupLabel="Claude starting effort, site default"
          defaultOption={{ label: "Not set", subLabel: "Claude's own", onSelect: () => setStagedEffort(null) }}
        />
      </TerminalSettingRow>

      <TerminalSettingRow
        label="Memory limit"
        labelId="platform-terminal-claude-auto-compact-label"
        audit={auditText(
          memoryAudit?.value != null,
          memoryAudit,
          `Not set: Claude Code decides (${AUTO_COMPACT_OWN_SIZE_TEXT.claude}).`
        )}
      >
        <AutoCompactSegmentedControl
          agent="claude"
          value={isAutoCompactStep("claude", stagedMemory) ? stagedMemory : null}
          disabled={saving}
          onChange={setStagedMemory}
          groupLabel="Claude memory limit, site default"
          defaultOption={{ label: "Not set", subLabel: "Claude's own", onSelect: () => setStagedMemory(null) }}
        />
      </TerminalSettingRow>

      <TerminalCardFooter
        whyId="platform-terminal-claude-save-why"
        isDirty={isDirty}
        hint={hint}
        saving={saving}
        saveDisabled={saveDisabled}
        onCancel={handleCancel}
        onSave={handleSave}
      />
    </TerminalSettingsCard>
  );
}

type CodexPair = { model: string; effort: ReasoningEffort };

/**
 * Admin "Codex terminal sessions" card (task fae2ce4f): same three rows as the
 * Claude card. Codex saves its model and effort together as one pair under one
 * key, so the effort strip is only live once a model is chosen, and "Not set"
 * on the model clears both.
 */
export function AdminCodexTerminalCard({ isSuperAdmin, onDirtyChange }: TerminalCardProps) {
  const [loadState, setLoadState] = useState<CardLoadState>("loading");
  const [reloadToken, setReloadToken] = useState(0);
  const [pairAudit, setPairAudit] = useState<PlatformTerminalCodexModelAudit | null>(null);
  const [memoryAudit, setMemoryAudit] = useState<PlatformTerminalAutoCompactAudit | null>(null);
  const [persistedPair, setPersistedPair] = useState<CodexPair | null>(null);
  const [stagedPair, setStagedPair] = useState<CodexPair | null>(null);
  const [persistedMemory, setPersistedMemory] = useState<number | null>(null);
  const [stagedMemory, setStagedMemory] = useState<number | null>(null);
  const [forceCustom, setForceCustom] = useState(false);
  const [confirmedModel, setConfirmedModel] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    setLoadState("loading");
    Promise.all([getPlatformTerminalCodexModelDefaultForAdmin(), getPlatformTerminalAutoCompactDefaultForAdmin("codex")])
      .then(([pair, memory]) => {
        if (cancelled) return;
        setPairAudit(pair);
        setPersistedPair(pair.value);
        setStagedPair(pair.value);
        setMemoryAudit(memory);
        setPersistedMemory(memory.value);
        setStagedMemory(memory.value);
        setLoadState("ready");
      })
      .catch(() => {
        if (!cancelled) setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, reloadToken]);

  const pairDirty = JSON.stringify(stagedPair) !== JSON.stringify(persistedPair);
  const memoryDirty = stagedMemory !== persistedMemory;
  const isDirty = pairDirty || memoryDirty;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  if (!isSuperAdmin) return <PlatformAccessDenied />;

  const validation = stagedPair ? validateCodexModelValue(stagedPair.model) : { ok: true as const };
  const blocked = !validation.ok;
  const custom = forceCustom || Boolean(stagedPair && !isKnownCodexModel(stagedPair.model));
  // The tick is for one exact name: editing it asks again.
  const isNovel = Boolean(stagedPair && !blocked && !isKnownCodexModel(stagedPair.model));
  const isConfirmed = confirmedModel === stagedPair?.model;
  const saveDisabled = saving || !isDirty || blocked || (isNovel && !isConfirmed);

  function selectModel(value: string) {
    if (value === CUSTOM_VALUE) {
      setForceCustom(true);
      return;
    }
    setForceCustom(false);
    if (value === NO_CODEX_TERMINAL_DEFAULT) setStagedPair(null);
    else setStagedPair({ model: value, effort: stagedPair?.effort ?? "medium" });
  }

  function handleCancel() {
    setStagedPair(persistedPair);
    setStagedMemory(persistedMemory);
    setForceCustom(false);
    setConfirmedModel(null);
  }

  async function handleSave() {
    setSaving(true);
    const rows: { row: string; run: () => Promise<string> }[] = [];
    if (pairDirty) {
      rows.push({
        row: "starting model and effort",
        run: async () => {
          await updatePlatformTerminalCodexModelDefault(stagedPair && { model: stagedPair.model.trim(), effort: stagedPair.effort });
          const fresh = await getPlatformTerminalCodexModelDefaultForAdmin();
          setPairAudit(fresh);
          setPersistedPair(fresh.value);
          setStagedPair(fresh.value);
          setForceCustom(false);
          setPlatformTerminalCodexModelDefaultCache(fresh.value);
          return fresh.value
              ? `model ${fresh.value.model}, effort ${EFFORT_LABELS[fresh.value.effort] ?? fresh.value.effort}`
              : "model not set";
        },
      });
    }
    if (memoryDirty) {
      rows.push({
        row: "memory limit",
        run: async () => {
          const saved = await updatePlatformTerminalAutoCompactDefault("codex", stagedMemory);
          const fresh = await getPlatformTerminalAutoCompactDefaultForAdmin("codex");
          setMemoryAudit(fresh);
          setPersistedMemory(fresh.value);
          setStagedMemory(fresh.value);
          setPlatformTerminalAutoCompactDefaultCache("codex", fresh.value);
          return saved !== null ? `memory limit ${autoCompactShortLabel(saved)}` : "memory limit not set";
        },
      });
    }
    try {
      const outcomes = await settleRows(rows);
      const failed = outcomes.filter((o): o is Extract<RowOutcome, { ok: false }> => !o.ok);
      if (failed.length > 0) toast.error(failureToast(failed));
      else toast.success(`Codex site defaults saved · ${outcomes.map((o) => (o.ok ? o.text : "")).join(", ")}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <TerminalSettingsCard
      title="Codex terminal sessions"
      description={CODEX_TERMINAL_DESCRIPTION}
      loadState={loadState}
      loadError="Failed to load the Codex terminal settings."
      onRetry={() => setReloadToken((t) => t + 1)}
    >
      <TerminalSettingRow
        label="Starting model"
        htmlFor="platform-terminal-codex-model"
        audit={auditText(
          pairAudit?.value != null,
          pairAudit,
          "Not set: using the Standard tier's Codex model."
        )}
      >
        {custom ? (
          <div className="flex gap-2">
            <Input
              id="platform-terminal-codex-model"
              value={stagedPair?.model ?? ""}
              disabled={saving}
              aria-invalid={blocked || undefined}
              onChange={(e) => setStagedPair({ model: e.target.value, effort: stagedPair?.effort ?? "medium" })}
              placeholder="e.g. gpt-6.2-astra"
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setForceCustom(false)}>
              Choose known…
            </Button>
          </div>
        ) : (
          <Select value={stagedPair?.model ?? NO_CODEX_TERMINAL_DEFAULT} disabled={saving} onValueChange={selectModel}>
            <SelectTrigger id="platform-terminal-codex-model" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_CODEX_TERMINAL_DEFAULT}>Not set — the Standard tier&apos;s Codex model</SelectItem>
              <SelectSeparator />
              {KNOWN_CODEX_MODELS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value={CUSTOM_VALUE}>Custom…</SelectItem>
            </SelectContent>
          </Select>
        )}
        {blocked && !validation.ok && (
          <p role="alert" className="text-xs text-rose-500">
            {validation.reason}
          </p>
        )}
      </TerminalSettingRow>

      {isNovel && stagedPair && (
        <NovelModelWarning
          id="platform-terminal-codex-model-novel-warning"
          models={[stagedPair.model]}
          confirmed={isConfirmed}
          onConfirm={(c) => setConfirmedModel(c ? stagedPair.model : null)}
        />
      )}

      <TerminalSettingRow
        label="Starting effort"
        labelId="platform-terminal-codex-effort-label"
        audit={`Saved together with the model${stagedPair ? "." : ": pick a model to choose an effort."}`}
      >
        <EffortSegmentedControl
          agent="codex"
          value={stagedPair ? stagedPair.effort : null}
          disabled={saving}
          levelsDisabled={!stagedPair}
          onChange={(effort) => setStagedPair(stagedPair ? { ...stagedPair, effort } : stagedPair)}
          groupLabel="Codex starting effort, site default"
          defaultOption={{
            label: "Not set",
            subLabel: "with model",
            disabled: !!stagedPair,
            onSelect: () => setStagedPair(null),
          }}
        />
      </TerminalSettingRow>

      <TerminalSettingRow
        label="Memory limit"
        labelId="platform-terminal-codex-auto-compact-label"
        audit={auditText(
          memoryAudit?.value != null,
          memoryAudit,
          `Not set: Codex decides (${AUTO_COMPACT_OWN_SIZE_TEXT.codex}).`
        )}
      >
        <AutoCompactSegmentedControl
          agent="codex"
          value={isAutoCompactStep("codex", stagedMemory) ? stagedMemory : null}
          disabled={saving}
          onChange={setStagedMemory}
          groupLabel="Codex memory limit, site default"
          defaultOption={{ label: "Not set", subLabel: "Codex's own", onSelect: () => setStagedMemory(null) }}
        />
      </TerminalSettingRow>

      <TerminalCardFooter
        whyId="platform-terminal-codex-save-why"
        isDirty={isDirty}
        hint={
          blocked
            ? "Fix the model name to enable Save."
            : isNovel && !isConfirmed
              ? "Confirm the checkbox above to enable Save."
              : null
        }
        saving={saving}
        saveDisabled={saveDisabled}
        onCancel={handleCancel}
        onSave={handleSave}
      />
    </TerminalSettingsCard>
  );
}

/**
 * Admin "Antigravity terminal sessions" card: the same model-and-effort pair as
 * the Codex card. An orchestrator model sets its own effort, so its pair has
 * none. Antigravity has no memory limit, so there is no third row.
 */
export function AdminAntigravityTerminalCard({ isSuperAdmin, onDirtyChange }: TerminalCardProps) {
  const [loadState, setLoadState] = useState<CardLoadState>("loading");
  const [reloadToken, setReloadToken] = useState(0);
  const [audit, setAudit] = useState<PlatformTerminalAntigravityModelAudit | null>(null);
  const [persisted, setPersisted] = useState<TerminalAntigravityModelPair | null>(null);
  const [staged, setStaged] = useState<TerminalAntigravityModelPair | null>(null);
  const [forceCustom, setForceCustom] = useState(false);
  const [confirmedModel, setConfirmedModel] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    setLoadState("loading");
    getPlatformTerminalAntigravityModelDefaultForAdmin()
      .then((pair) => {
        if (cancelled) return;
        setAudit(pair);
        setPersisted(pair.value);
        setStaged(pair.value);
        setLoadState("ready");
      })
      .catch(() => {
        if (!cancelled) setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, reloadToken]);

  const isDirty = JSON.stringify(staged) !== JSON.stringify(persisted);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  if (!isSuperAdmin) return <PlatformAccessDenied />;

  const validation = staged ? validateAntigravityModelValue(staged.model) : { ok: true as const };
  const blocked = !validation.ok;
  const known = !staged || isKnownAntigravityModel(staged.model);
  const custom = forceCustom || !known;
  const isNovel = !blocked && !known;
  const isConfirmed = confirmedModel === staged?.model;
  const levels = staged ? antigravityEffortsFor(staged.model) : ANTIGRAVITY_EFFORT_LEVELS;
  const effort = staged && isAntigravityEffort(staged.effort) ? staged.effort : null;
  const saveDisabled = saving || !isDirty || blocked || (isNovel && !isConfirmed);
  const claudeWarning = antigravityClaudeModelWarning(staged?.model);

  /** A new model keeps the chosen effort where it has it, otherwise the nearest it offers. */
  function pairFor(model: string): TerminalAntigravityModelPair {
    return { model, effort: nextAntigravityEffort(model, effort, null) };
  }

  function selectModel(value: string) {
    if (value === CUSTOM_VALUE) {
      setForceCustom(true);
      return;
    }
    setForceCustom(false);
    setStaged(value === NO_ANTIGRAVITY_TERMINAL_DEFAULT ? null : pairFor(value));
  }

  function handleCancel() {
    setStaged(persisted);
    setForceCustom(false);
    setConfirmedModel(null);
  }

  async function handleSave() {
    setSaving(true);
    try {
      await updatePlatformTerminalAntigravityModelDefault(staged && { model: staged.model.trim(), effort: staged.effort });
      const fresh = await getPlatformTerminalAntigravityModelDefaultForAdmin();
      setAudit(fresh);
      setPersisted(fresh.value);
      setStaged(fresh.value);
      setForceCustom(false);
      setConfirmedModel(null);
      setPlatformTerminalAntigravityModelDefaultCache(fresh.value);
      const saved = fresh.value;
      const text = !saved
        ? "model not set"
        : `model ${antigravityModelLabel(saved.model)}` +
          (isAntigravityEffort(saved.effort) ? `, effort ${EFFORT_LABELS[saved.effort]}` : "");
      toast.success(`Antigravity site defaults saved · ${text}`);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? `Couldn't save the starting model and effort — ${err.message}`
          : "Couldn't save the starting model and effort — try again"
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <TerminalSettingsCard
      title="Antigravity terminal sessions"
      description={ANTIGRAVITY_TERMINAL_DESCRIPTION}
      loadState={loadState}
      loadError="Failed to load the Antigravity terminal settings."
      onRetry={() => setReloadToken((t) => t + 1)}
    >
      <TerminalSettingRow
        label="Starting model"
        htmlFor="platform-terminal-antigravity-model"
        audit={auditText(audit?.value != null, audit, "Not set: using the Standard tier's Antigravity model.")}
      >
        {custom ? (
          <div className="flex gap-2">
            <Input
              id="platform-terminal-antigravity-model"
              value={staged?.model ?? ""}
              disabled={saving}
              aria-invalid={blocked || undefined}
              onChange={(e) => setStaged(pairFor(e.target.value))}
              placeholder="e.g. gemini-4-neon"
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setForceCustom(false)}>
              Choose known…
            </Button>
          </div>
        ) : (
          <Select value={staged?.model ?? NO_ANTIGRAVITY_TERMINAL_DEFAULT} disabled={saving} onValueChange={selectModel}>
            <SelectTrigger id="platform-terminal-antigravity-model" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_ANTIGRAVITY_TERMINAL_DEFAULT}>Not set — the Standard tier&apos;s model</SelectItem>
              <SelectSeparator />
              {KNOWN_ANTIGRAVITY_MODELS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value={CUSTOM_VALUE}>Custom…</SelectItem>
            </SelectContent>
          </Select>
        )}
        {!validation.ok && (
          <p role="alert" className="text-xs text-rose-500">
            {validation.reason}
          </p>
        )}
        {claudeWarning && (
          <p className="flex items-start gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
            <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" />
            {claudeWarning}
          </p>
        )}
      </TerminalSettingRow>

      {isNovel && staged && (
        <NovelModelWarning
          id="platform-terminal-antigravity-model-novel-warning"
          models={[staged.model]}
          confirmed={isConfirmed}
          onConfirm={(c) => setConfirmedModel(c ? staged.model : null)}
        />
      )}

      <TerminalSettingRow
        label="Starting effort"
        labelId="platform-terminal-antigravity-effort-label"
        audit={
          !staged
            ? "Saved together with the model: pick a model to choose an effort."
            : levels.length > 0
              ? "Saved together with the model."
              : `${antigravityModelLabel(staged.model)} sets its own effort.`
        }
      >
        <EffortSegmentedControl
          agent="antigravity"
          value={effort}
          disabled={saving}
          levelsDisabled={!staged}
          availableLevels={levels}
          onChange={(next) => isAntigravityEffort(next) && staged && setStaged({ ...staged, effort: next })}
          groupLabel="Antigravity starting effort, site default"
          defaultOption={{ label: "Not set", subLabel: "with model", disabled: !!staged, onSelect: () => setStaged(null) }}
        />
      </TerminalSettingRow>

      <TerminalCardFooter
        whyId="platform-terminal-antigravity-save-why"
        isDirty={isDirty}
        hint={
          blocked
            ? "Fix the model name to enable Save."
            : isNovel && !isConfirmed
              ? "Confirm the checkbox above to enable Save."
              : null
        }
        saving={saving}
        saveDisabled={saveDisabled}
        onCancel={handleCancel}
        onSave={handleSave}
      />
    </TerminalSettingsCard>
  );
}

/**
 * The whole Platform tab: one tab per agent, its tier card on top and its
 * session card below, matching the Settings screen. Every card stays mounted,
 * so unsaved changes survive a tab switch and show as a dot on the tab.
 */
export function AdminPlatformSettings({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [agent, setAgent] = useState<AgentKind>("claude");
  const [dirtyTiers, setDirtyTiers] = useState("");
  const [dirtySessions, setDirtySessions] = useState<Partial<Record<AgentKind, boolean>>>({});

  // Stable per agent: the cards report from an effect.
  const report = useCallback((kind: AgentKind, isDirty: boolean) => {
    setDirtySessions((prev) => (prev[kind] === isDirty ? prev : { ...prev, [kind]: isDirty }));
  }, []);
  const reportClaude = useCallback((isDirty: boolean) => report("claude", isDirty), [report]);
  const reportCodex = useCallback((isDirty: boolean) => report("codex", isDirty), [report]);
  const reportAntigravity = useCallback((isDirty: boolean) => report("antigravity", isDirty), [report]);

  if (!isSuperAdmin) return <PlatformAccessDenied />;

  const unsaved = (kind: AgentKind) => dirtyTiers.split(",").includes(kind) || dirtySessions[kind];

  return (
    <Tabs value={agent} onValueChange={(value) => setAgent(value as AgentKind)} className="gap-6">
      <TabsList aria-label="Agent" className="w-full max-w-[480px]">
        {AGENT_KINDS.map((kind) => (
          <TabsTrigger key={kind} value={kind}>
            {AGENT_NAMES[kind]}
            {unsaved(kind) && (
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
      <TabsContent value={agent} className="space-y-6">
        <AdminPlatformDashboard isSuperAdmin agent={agent} onDirtyChange={setDirtyTiers} />
        <div hidden={agent !== "claude"}>
          <AdminClaudeTerminalCard isSuperAdmin onDirtyChange={reportClaude} />
        </div>
        <div hidden={agent !== "codex"}>
          <AdminCodexTerminalCard isSuperAdmin onDirtyChange={reportCodex} />
        </div>
        <div hidden={agent !== "antigravity"}>
          <AdminAntigravityTerminalCard isSuperAdmin onDirtyChange={reportAntigravity} />
        </div>
      </TabsContent>
    </Tabs>
  );
}
