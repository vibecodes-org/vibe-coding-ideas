import { z } from "zod";
import { taskRefField } from "../lib/task-ref";
import { fetchAllRows } from "../../../src/lib/db-helpers";
import { logger } from "../../../src/lib/logger";
import { tierMismatchSentence } from "../../../src/lib/constants";
import {
  SEED_PLATFORM_MODEL_DEFAULTS,
  getAgentAwarePlatformModelDefaults,
  SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  REASONING_EFFORT_LEVELS,
  resolveModelTier,
  isStepEffort,
  type ModelTierAgentResolution,
  type AgentAwarePlatformModelDefaults,
} from "../../../src/lib/platform-model-defaults";
import type { AgentKind } from "../lib/claim-instruction";
import type { McpContext } from "../context";
import { mintClaimToken, mintWorkToken, verifyClaimToken, hashClaimToken } from "../claim-token";
import {
  workTokenSchema,
  resolveStepCommentAuthor,
  verifyStepWorkToken,
  WORK_TOKEN_IN_COMPLETION_TOOL_MESSAGE,
} from "../lib/work-token-auth";
import { buildReworkInstructions } from "../lib/rework";
import { matchRolesWithAiOrFuzzy } from "../../../src/lib/ai-role-matching";
import { checkAndCompleteRun, propagateTemplateEdits, applyOrSuggest, resolveSuggestionOnApply } from "../../../src/lib/workflow-helpers";
import { decideStepRematch, sameRole } from "../../../src/lib/role-matching";
import { WORKFLOW_AI_ADJUDICATION_TIMEOUT_MS } from "../../../src/lib/workflow-matching";
import { pickCurrentRunKey, pickNextOpenStep } from "../../../src/lib/workflow-current-run";
import { logActivity } from "../activity";
import { fetchOpenSuggestions } from "./board-read";
import {
  markSuggestionResolved,
  reopenSuggestion,
  findActiveRun,
  suggestionStatusFor,
  RUNNING_WORKFLOW_MESSAGE,
} from "../../../src/lib/workflow-suggestion-resolve";
import { calmForClaude, noWorkflowInstruction, OPEN_SUGGESTION_INSTRUCTION } from "../lib/no-workflow";
import { workflowFinishedReply } from "./next-card";
import { recordCardSession } from "./session-offers";
import { APPROVAL_SHOWN_SENTENCE, closeApprovalNotice, raiseApprovalNotice } from "./session-approvals";
import { finishingSessionParam, switchOffApprovalSessionParam, chatHandoverBlocksApproval } from "./session-identity";
import {
  buildApprovalNotes,
  type ApprovalNote,
  type ApprovalNoteRow,
} from "../lib/step-comments";
import { notifyMentions } from "../lib/mention-notify";
import { notifyComplianceViolation } from "../lib/compliance-notify";
import { isNamedAgentFor as isNamedAgentForShared, resolveRanInOwnAgent, type RanInOwnAgent } from "../../../src/lib/workflow/own-agent";
import { stepTaskUnresolvedMentions } from "../lib/mentions";
import { mentionedUserIdsSchema } from "./comments";
import {
  applyModelAvailability,
  modelSwitchNotice,
  markerWindowStart,
  shouldRescueStep,
  rescueSentence,
  secondFailureSentence,
} from "./model-availability";
import { sessionAgentClaimHint, type SessionAgentTier } from "../../../src/lib/terminal/session-agents";
import { buildSkillsSection } from "../../../src/lib/skills-section";
import type { HelperAgents, ToolAccess } from "../../../src/lib/agent-tool-access";
import { composePersonaPrompt } from "../lib/persona-prompt";
import { fetchAgentSkills } from "../../../src/lib/fetch-agent-skills";
import { newUsageMarker } from "../../../src/lib/step-cost/usage-command";
import { buildClaimInstruction } from "../lib/claim-instruction";
import { usageFieldsForClaim } from "../lib/step-usage-delivery";
import { recordStepUsage, parseReportedUsage, stepUsageParam, usageUnavailableParam } from "../lib/step-usage";
import { saveDirectedSnapshot, readDirectedSnapshot } from "../lib/directed-snapshot";
import {
  antigravityMismatch,
  mainMeasuredAntigravityId,
  mainMeasuredModel,
  measuredModelMismatch,
  modelMismatchComment,
  modelMismatchNotice,
} from "../lib/measured-model";
import {
  antigravityEffortWithin,
  antigravityHandOffName,
  isKnownAntigravityModel,
  parseAntigravityModelId,
  type AntigravityEffort,
} from "../../../src/lib/antigravity-models";

// Column names that indicate "in progress", checked in priority order (case-insensitive)
const IN_PROGRESS_COLUMN_NAMES = [
  "in progress",
  "doing",
  "in development",
  "development",
  "working",
  "wip",
];

/**
 * Touch board_tasks.updated_at so the board's Realtime subscription
 * fires a refresh. Without this, workflow step changes only update
 * task_workflow_steps — the DB trigger updates the denormalized counts
 * on board_tasks, but the Realtime event can arrive before the trigger
 * commits, causing stale data on the first router.refresh().
 */
async function touchBoardTask(ctx: McpContext, taskId: string) {
  await ctx.supabase
    .from("board_tasks")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", taskId);
}

// --- Shared step schema used by template tools ---

const templateStepObject = z.object({
  title: z.string().min(1).max(200).describe("Step title"),
  role: z.string().min(1).max(100).describe("Agent role that should execute this step"),
  description: z.string().max(5000).optional().describe("Step description"),
  requires_approval: z.boolean().optional().describe("Whether human approval is required after completion"),
  deliverables: z.array(z.string().max(100)).max(10).optional()
    .describe("Expected deliverables this step should produce (e.g. 'HTML mockups', 'requirements doc')"),
  model_tier: z.enum(["frontier", "standard", "cheap"]).optional()
    .describe("Model tier (frontier | standard | cheap). Steps with a tier run on the model the user's Models setting maps that tier to. Omit for Auto — the orchestrator picks."),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional()
    .describe("This step's own reasoning effort, overriding its tier's effort (needs model_tier). Omit to follow the tier's setting. Codex and Antigravity run max as xhigh (Antigravity as high on a model with no X-High)."),
});

// An effort needs a tier: Auto promises no model, so there is nothing to adjust.
const templateStepSchema = templateStepObject.refine((st) => !st.effort || !!st.model_tier, {
  message: "A step's effort needs a model_tier (Auto steps cannot set an effort)",
});

// P2b: platform-default Task-tool `model` parameter per tier, and the
// single-hop fallback chain used when the resolved model is unavailable on
// the caller's plan/session. These are Task-tool aliases, NOT API model ids.
//
// These two constants are the SEED / typed fallback ONLY (admin configurable
// platform model-tier defaults, Claude-only shape). The LIVE value is the
// `platform_settings` row (key `model_tier_defaults`), read per-claim —
// agent-aware now (Codex model-tier task) via `getAgentAwarePlatformModelDefaults()`
// and threaded through as the `platformDefaults` argument to the agent-aware
// resolveModelTier/modelTierClause/resolveTierAdherence below, which default
// to SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS when no live value is supplied
// (an old flat row normalizes into its Claude block — see
// normalizeToAgentAwarePlatformModelDefaults). claim_next_step/complete_step/
// fail_step always pass the freshly-read live value. Never read these two
// constants directly outside this seed role — read the platform_settings row.
export const MODEL_TIER_TO_SUBAGENT_MODEL = SEED_PLATFORM_MODEL_DEFAULTS.defaults;
export const MODEL_TIER_FALLBACK = SEED_PLATFORM_MODEL_DEFAULTS.fallback;

// ============================================================
// Codex model-tier task — agent-aware resolution (FR-3/FR-6)
//
// "Make model tiers agent-aware so Codex runs each workflow step at its
// configured model, not just Claude." A step's tier now resolves to BOTH a
// Claude entry (Task-tool model alias + effort) and a Codex entry (model id
// + effort); `agent` selects which. Absent/omitted `agent` defaults to
// "claude" so every existing caller (claim_next_step without the new
// optional `agent` argument) keeps resolving exactly as before.
// ============================================================

// resolveModelTier lives in src/lib/platform-model-defaults.ts (shared with the
// in-app terminal's session-agents endpoint); re-exported here for existing callers.
export { resolveModelTier, type ModelTierAgentResolution };

/**
 * The live half of the auto-switch (card 5d0665a2): has any step on this
 * board reported, earlier today, that a directed model was unavailable?
 *
 * Returns the concrete model to route AROUND, or null. The marker stores the
 * server-resolved model name directly (migration 00195) — there is no tier
 * to re-resolve here, so this is a single narrow lookup with no dependency on
 * the caller's model_tier_map or the live platform defaults. Reads the
 * newest marker only — applyModelAvailability ignores it anyway unless it
 * names the exact model the tier being claimed would otherwise direct at.
 *
 * NEVER THROWS (AC-7). A resolution failure here must degrade to today's
 * behaviour — a claim that cannot be served because a nice-to-have lookup
 * failed is strictly worse than a claim served on the user's normal model.
 */
export async function readLiveUnavailableModel(ctx: McpContext, ideaId: string): Promise<string | null> {
  try {
    const { data, error } = await ctx.supabase
      .from("task_workflow_steps")
      .select("model_unavailable_model")
      .eq("idea_id", ideaId)
      .not("model_unavailable_at", "is", null)
      .gte("model_unavailable_at", markerWindowStart(new Date()))
      .order("model_unavailable_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      logger.warn("model-availability marker lookup failed — directing at the usual model", {
        ideaId,
        error: error.message,
      });
      return null;
    }
    return data?.model_unavailable_model ?? null;
  } catch (err) {
    logger.warn("model-availability marker lookup threw — directing at the usual model", {
      ideaId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Mandatory model directive for a claimed step's spawn instruction — placed
 * FIRST in the join (Design-Review CONDITION 2), not appended. Returns "" for
 * null/undefined tier so callers can add it unconditionally without changing
 * the instruction byte-for-byte on the Auto path (FR-12).
 *
 * `agent` selects the launch controls: Claude uses its Task tool; Codex uses
 * explicit spawn parameters in a fresh context. A parent /model picker does
 * not configure an already-spawned child. Keep the Claude clause unchanged.
 *
 * `unavailableModel` (card 5d0665a2) is the live same-day marker from
 * readLiveUnavailableModel, or null/undefined. With no marker,
 * applyModelAvailability is the identity transform and modelSwitchNotice
 * returns "" — the directive below is byte-for-byte what it has always been
 * (AC-6).
 */
export function modelTierClause(
  tier: string | null | undefined,
  agent: AgentKind = "claude",
  userModelTierMap?: unknown,
  platformDefaults: AgentAwarePlatformModelDefaults = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  unavailableModel?: string | null,
  stepEffort?: string | null
): string {
  if (!tier) {
    // Card d393cfda: an untiered Codex step sets no model, so the helper runs
    // on whatever the session uses. Without a line here nothing told the
    // orchestrator to report it, the board recorded nothing, and the write-up
    // guessed. Other agents keep the byte-for-byte empty Auto path.
    if (agent === "codex") {
      return `MODEL: this step has no model level, so its Codex helper runs on the session's own model and effort. When calling complete_step/fail_step, pass agent: "codex", model_used and reasoning_effort_used with the model id and effort the helper actually ran on, taken from its accepted launch configuration or the session's runtime-reported settings (the same ids Codex shows, for example the model name in its own header or config). Do not guess or use a generic family name such as "GPT-5": if you truly cannot tell, pass "unknown" rather than inventing one. Tell the helper its real model and effort in its prompt so it does not guess them in its write-up. This is orchestrator-reported configuration, not independent verification.`;
    }
    return "";
  }
  const resolution = resolveModelTier(tier as "frontier" | "standard" | "cheap", agent, userModelTierMap, platformDefaults, stepEffort);
  if (!resolution) return "";
  const applied = applyModelAvailability(resolution, unavailableModel);
  const { directed: resolved, fallback } = applied;
  const { effort } = resolution;
  const prefix = modelSwitchNotice(applied, agent);
  const lead = prefix ? `${prefix} ` : "";
  // Card a2f0fd71: never substitute a model quietly. A session that swaps in
  // the backup itself never tells the board, so every later step falls back on
  // its own and gets a mismatch note. Reporting it outright (fail_step with
  // model_unavailable: true) makes the board re-run this step on the backup and
  // steer later steps away until midnight UTC. A step already directed at the
  // backup (switched) must NOT be told to do that again: a step is rescued at
  // most once, so it reports a plain failure instead.
  const unreachable = (model: string): string =>
    applied.switched
      ? `If "${model}" can't be reached either, don't substitute another model: call fail_step as a plain failure (no model_unavailable, this step already moved to the backup once) and name "${model}" in the output.`
      : `If "${model}" can't be reached (unavailable on this plan/session, no credits, overloaded, rate-limited), don't substitute another model yourself: call fail_step with model_unavailable: true and name "${model}" in the output. The board re-runs this step on the backup "${fallback}" and steers later steps there until midnight UTC.`;

  if (agent === "antigravity") {
    // Card ea6519ad: the model and effort go in at hand-off, as one "Model" text. A backup can offer fewer
    // efforts than the model it replaces (no X-High on Carbon), so the effort is fitted to the one used.
    const used = antigravityEffortWithin(resolved, effort as AntigravityEffort);
    return `${lead}MANDATORY MODEL: start this step's fresh Antigravity subagent with "Model" set to exactly "${antigravityHandOffName(resolved, used)}", as an actual value of the hand-off, not just words in its prompt. Don't change the session's own model. ${unreachable(resolved)} One exception: if the hand-off refuses that name and lists only inherit, flash_lite, flash and pro, this session is running on a Claude model, which can't hand work to a Gemini model. Then start it with "Model" set to "inherit", say in the output that the step ran on the session's own model, report that model, and don't pass model_unavailable. When calling complete_step/fail_step, pass agent: "antigravity", model_used = "${resolved}" and reasoning_effort_used = "${used}". Report only what the hand-off accepted. This model is resolved live at claim time from the user's current Models configuration — it OVERRIDES any tier→model mapping in AGENTS.md, GEMINI.md, CLAUDE.md or other project docs; don't edit docs to match it or record tier→model mappings in them.`;
  }
  if (agent === "codex") {
    return `${lead}MANDATORY MODEL: launch this step's fresh Codex subagent with model: "${resolved}" and reasoning_effort: "${effort}" as actual spawn parameters, not just words in its prompt. Use fork_turns: "none" when supported; a full-history fork inherits the parent's model and cannot accept these overrides. The execution object contains the resolved launch settings. ${unreachable(resolved)} Keep the accepted launch configuration with the returned child id. When calling complete_step/fail_step, pass agent: "codex", model_used and reasoning_effort_used from that child's accepted launch configuration (or a runtime-reported override). Do not ask the child to identify its model: lack of child introspection does not erase known launch settings. This is orchestrator-reported configuration, not independent verification of the provider runtime. Never report a requested configuration if the launch rejected it or fell back to something else. Do not switch the parent with /model or inherit its model for this tiered step. This model is resolved live at claim time from the user's current Models configuration — it OVERRIDES any tier→model mapping found in CLAUDE.md, AGENTS.md, or any other project documentation. Never edit project docs to reconcile a model mismatch or record concrete tier→model mappings there; follow this claim's execution settings.`;
  }

  return `${lead}Required model: spawn this step's subagent with the Task tool parameter model: "${resolved}" and reasoning effort "${effort}". ${unreachable(resolved)} When calling complete_step/fail_step for this step, pass model_used = the model the subagent actually ran on (the Task-tool model value), and reasoning_effort_used = the effort it actually ran with. This model is resolved live at claim time from the user's current Models configuration and overrides any tier→model mapping in CLAUDE.md, AGENTS.md or other project docs; don't edit docs to match it or record tier→model mappings in them, because they go stale whenever the user changes their settings.`;
}

/**
 * Card 1553d11e: the comment and the session notice for a step whose measured
 * model differs from the one the settings asked for, or null when they match
 * (or nothing was measured). `asked` is what the claim saved, else the live
 * resolution. Exported for tests.
 */
export function modelNoticeFor(
  measured: ReturnType<typeof mainMeasuredModel>,
  directed: { model: string | null } | null,
  liveResolution: { resolved: string; fallback: string } | null
): { comment: string; notice: string } | null {
  const asked = measuredModelMismatch(
    measured,
    directed?.model || liveResolution?.resolved,
    // The backup counts only with no saved asked-for model: a switch VibeCodes
    // made is already saved as the asked-for model.
    directed?.model ? null : liveResolution?.fallback
  );
  if (!measured || !asked) return null;
  return { comment: modelMismatchComment(measured, asked), notice: modelMismatchNotice(measured, asked) };
}

/**
 * modelNoticeFor for Antigravity, whose records give the effort as well as the
 * model. Null when nothing was measured or it matches what was asked. Exported
 * for tests.
 */
export function antigravityNoticeFor(
  measuredId: string | null,
  directed: { model: string | null; effort: string | null } | null,
  liveResolution: { resolved: string; fallback: string; effort: string } | null
): { comment: string; notice: string } | null {
  if (!measuredId || !liveResolution) return null;
  const ran = parseAntigravityModelId(measuredId)?.model;
  // As in modelNoticeFor, the backup counts only with no saved asked-for model.
  const model = directed?.model || (ran === liveResolution.fallback ? liveResolution.fallback : liveResolution.resolved);
  const effort = (directed?.model ? directed.effort : null) || liveResolution.effort;
  return antigravityMismatch(measuredId, model, antigravityEffortWithin(model, effort as AntigravityEffort));
}

// ============================================================
// P2c — tier adherence (self-reported telemetry, never hard verification)
// ============================================================

/** Resolved adherence outcome for a step's completion/failure (FR-6/7/8,
 *  extended agent-aware). `viaFallback` is true when the reported model
 *  matched the tier's FALLBACK rather than its primary resolved model —
 *  never surfaced as a mismatch/dishonored signal on its own. */
export type TierAdherenceResult = {
  executedModel: string | null;
  executedEffort: string | null;
  tierHonored: boolean | null;
  viaFallback: boolean;
};

/**
 * Computes `executed_model`/`reasoning_effort_used`/`tier_honored` from the
 * orchestrator's self-reported `model_used`/`effort_used` for a step.
 * Reuses `resolveModelTier` (same fallback rules as the MANDATORY MODEL
 * directive) — never re-derives its own notion of "honored".
 *
 * Exact cases (P2c FR-7, extended for effort/agent — QA Bug-1 hardening):
 *  - model_used omitted                      -> executed=NULL,      honored=NULL   (never false)
 *  - model_used="unknown"                     -> executed="unknown", honored=NULL   (never false)
 *  - tier is NULL (Auto)                      -> executed=model_used, honored=NULL  (Auto made no promise)
 *  - model is neither resolved nor fallback   -> honored=false, REGARDLESS of effort (a model mismatch alone is enough to call it dishonored)
 *  - model matches (resolved or fallback), but effort is unreported (undefined) or "unknown" -> honored=NULL, NEVER false — the caller simply didn't report effort, which is not evidence of dishonoring it (avoids a false "tier not honored" mismatch comment)
 *  - model matches AND effort is reported (a concrete, non-"unknown" value)     -> honored = (effortUsed === the tier's resolved effort)
 *
 * Antigravity is judged on the exact id its own records hold, model and effort
 * together ("gemini-4-neon-xhigh"): a tick needs that record (`measured`), and
 * an id VibeCodes doesn't know is NULL, shown as "not confirmed".
 *
 * Compliance-drift note (accepted MVP behaviour, see docs/design-platform-model-defaults.html
 * §6): `platformDefaults` here is whatever is LIVE at complete/fail time, not
 * necessarily what was live when the step was claimed. If a super-admin edits
 * the platform default in between, a step that honored its directive at claim
 * time can read as dishonored here (or vice versa). This is a documented
 * limitation, not a bug — fixing it would mean snapshotting the resolved
 * directive on the step at claim time, which is out of scope for this pass.
 */
export function resolveTierAdherence(
  tier: string | null | undefined,
  agent: AgentKind = "claude",
  modelUsed: string | undefined,
  effortUsed: string | undefined,
  userModelTierMap?: unknown,
  platformDefaults: AgentAwarePlatformModelDefaults = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS,
  stepEffort?: string | null,
  /**
   * Card 1553d11e: the model and effort the claim directed, saved on the step
   * at claim time. Judged against instead of the live settings, so a change
   * made while the step runs can't flip the verdict. Null/absent (an older
   * step, or a database without the columns) keeps the live comparison.
   */
  directed?: { model: string | null; effort: string | null } | null,
  /** True when modelUsed was read from the tool's own records, not typed by the orchestrator. */
  measured = false
): TierAdherenceResult {
  const reportedEffort = effortUsed ?? null;
  if (modelUsed === undefined) return { executedModel: null, executedEffort: reportedEffort, tierHonored: null, viaFallback: false };
  if (modelUsed === "unknown") return { executedModel: "unknown", executedEffort: reportedEffort, tierHonored: null, viaFallback: false };
  if (!tier) return { executedModel: modelUsed, executedEffort: reportedEffort, tierHonored: null, viaFallback: false };

  const resolution = resolveModelTier(tier as "frontier" | "standard" | "cheap", agent, userModelTierMap, platformDefaults, stepEffort);
  if (!resolution) return { executedModel: modelUsed, executedEffort: reportedEffort, tierHonored: null, viaFallback: false };

  const { fallback } = resolution;
  const resolved = directed?.model || resolution.resolved;
  const effort = directed?.model ? directed.effort || resolution.effort : resolution.effort;
  if (agent === "antigravity") {
    return antigravityTierAdherence(modelUsed, reportedEffort, {
      model: resolved,
      fallback: directed?.model ? null : fallback,
      effort: effort as AntigravityEffort,
      measured,
    });
  }

  // With a saved asked-for model the backup never counts: a switch VibeCodes
  // made at claim is already saved as that model.
  const viaFallback = !directed?.model && modelUsed !== resolved && modelUsed === fallback;
  const modelMatches = modelUsed === resolved || viaFallback;

  // QA Bug-1: a model mismatch alone is dishonored, regardless of effort.
  if (!modelMatches) {
    return { executedModel: modelUsed, executedEffort: reportedEffort, tierHonored: false, viaFallback: false };
  }

  // QA Bug-1: model matches but effort wasn't reported (or was reported as
  // "unknown") -> NULL, never false. The caller not reporting effort is not
  // evidence they dishonored it — treating it as false would auto-post a
  // misleading "tier not honored" comment on every completion that simply
  // omits reasoning_effort_used.
  if (effortUsed === undefined || effortUsed === "unknown") {
    return { executedModel: modelUsed, executedEffort: reportedEffort, tierHonored: null, viaFallback };
  }

  return { executedModel: modelUsed, executedEffort: reportedEffort, tierHonored: effortUsed === effort, viaFallback };
}

/**
 * resolveTierAdherence for Antigravity. The id carries the effort, so it wins
 * over anything typed; a level the model doesn't offer counts as the one it
 * really runs at.
 */
function antigravityTierAdherence(
  modelUsed: string,
  reportedEffort: string | null,
  asked: { model: string; fallback: string | null; effort: AntigravityEffort; measured: boolean }
): TierAdherenceResult {
  const ran = parseAntigravityModelId(modelUsed);
  const model = ran?.model ?? modelUsed;
  const ranEffort = ran?.effort ?? reportedEffort;
  // A stored id with an effort on the end means "read from Antigravity's records":
  // one the orchestrator only typed is stored as the bare model name.
  const result = { executedModel: asked.measured ? modelUsed : model, executedEffort: ranEffort };
  if (!ran && !isKnownAntigravityModel(modelUsed)) return { ...result, tierHonored: null, viaFallback: false };

  const viaFallback = model !== asked.model && model === asked.fallback;
  if (model !== asked.model && !viaFallback) return { ...result, tierHonored: false, viaFallback: false };
  if (ranEffort && ranEffort !== "unknown" && ranEffort !== antigravityEffortWithin(model, asked.effort)) {
    return { ...result, tierHonored: false, viaFallback };
  }
  return { ...result, tierHonored: asked.measured && ran ? true : null, viaFallback };
}

// ============================================================
// Persona attestation (self-reported telemetry, never hard verification)
// ============================================================

/** Resolved adherence outcome for a step's self-reported persona_used (persona-attestation design §A4). */
export type PersonaAdherenceResult = { personaUsed: string | null; personaHonored: boolean | null };

/**
 * Computes `persona_used`/`persona_honored` from the orchestrator's
 * self-reported `persona_used` for a step. Mirrors resolveTierAdherence's
 * placement/style: verbatim -> honored true, adapted/none -> honored false,
 * omitted -> both NULL (never false — NULL means "not reported", not
 * "dishonored").
 */
export function resolvePersonaAdherence(
  personaUsed: "verbatim" | "adapted" | "none" | undefined,
  /** The subagent type actually spawned, when the caller says (card db4c7f7b). */
  subagentType?: string | null,
  /** The step's assigned bot; with subagentType, decides whether "verbatim" is believable. */
  botId?: string | null,
  /** True only when this step's claim actually named a native subagent (see claimNamedNativeSubagent). */
  nativeNamed = false
): PersonaAdherenceResult {
  if (personaUsed === undefined) return { personaUsed: null, personaHonored: null };
  // A general-purpose (or another persona's) subagent can't have run this
  // step's persona verbatim: the persona is only "verbatim" inside the
  // board-named agent type. Downgrade rather than reject, so a completed
  // step is never lost over a label; the board then shows "adapted".
  // Only when the claim named a native subagent: a claim that named none
  // (skills-only persona, a model switch, Codex) sent the persona in the
  // prompt, and a general helper on it is the instructed path, not a swap.
  if (nativeNamed && personaUsed === "verbatim" && subagentType && botId && !isNamedAgentFor(subagentType, botId)) {
    return { personaUsed: "adapted", personaHonored: false };
  }
  return { personaUsed, personaHonored: personaUsed === "verbatim" };
}

/**
 * Did this step's claim name a native subagent? Recomputed from the same
 * inputs claim_next_step used (no column records it): a Claude claim, an
 * assigned bot with persona text, and no model switch. Codex is EXEMPT: it
 * has no board-native agents, so its persona path is not a swap (card
 * db4c7f7b). Only called for a "verbatim" report, so other completions pay
 * nothing.
 */
export async function claimNamedNativeSubagent(
  ctx: McpContext,
  step: { bot_id: string | null; idea_id: string; model_tier: string | null; effort_override: string | null },
  agent: AgentKind,
  /** Card 1138: the own-agent check counts an Antigravity claim; the persona-wording check still leaves it out. */
  includeAntigravity = false
): Promise<boolean> {
  if (agent === "codex" || (agent === "antigravity" && !includeAntigravity) || !step.bot_id) return false;
  const { data: bot } = await ctx.supabase
    .from("bot_profiles")
    .select("system_prompt")
    .eq("id", step.bot_id)
    .maybeSingle();
  if (!bot?.system_prompt?.trim()) return false;
  if (step.model_tier) {
    const tier = step.model_tier as "frontier" | "standard" | "cheap";
    const [{ data: userRow }, platformDefaults] = await Promise.all([
      ctx.supabase.from("users").select("model_tier_map").eq("id", ctx.ownerUserId ?? ctx.userId).maybeSingle(),
      getAgentAwarePlatformModelDefaults(ctx.supabase),
    ]);
    const unavailable = await readLiveUnavailableModel(ctx, step.idea_id);
    const base = resolveModelTier(tier, agent, userRow?.model_tier_map ?? null, platformDefaults, step.effort_override);
    // Antigravity takes the model at hand-off, so its helper stays named on the backup.
    if (agent !== "antigravity" && base && applyModelAvailability(base, unavailable).switched) return false;
  }
  return true;
}

/**
 * Validates a "verbatim" report against the claim before anything is written.
 * When the claim named a native subagent, subagent_type is required (so a
 * stand-in can't hide behind a missing field); a wrong one is downgraded later
 * by resolvePersonaAdherence.
 */
export async function personaReportNativeNamed(
  ctx: McpContext,
  step: { bot_id: string | null; idea_id: string; model_tier: string | null; effort_override: string | null },
  params: { persona_used?: string; subagent_type?: string; agent?: AgentKind }
): Promise<boolean> {
  if (params.persona_used !== "verbatim") return false;
  const named = await claimNamedNativeSubagent(ctx, step, params.agent ?? "claude");
  if (named && !params.subagent_type?.trim()) {
    const id8 = (step.bot_id ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
    throw new Error(
      `persona_used "verbatim" needs subagent_type: this step's claim named a native subagent, so pass subagent_type ` +
      `with the exact type you spawned (the name from the claim's native_subagent, vc-<role>-${id8}-…). ` +
      `If you spawned a general helper instead, pass persona_used "adapted" and subagent_type "general-purpose". ` +
      `Nothing was changed.`
    );
  }
  return named;
}

/** True for a board-agent subagent name of this bot: `vc-<slug>-<first 8 of bot id>[-<tier>][-<effort>]`. */
export const isNamedAgentFor = isNamedAgentForShared;

/**
 * Card 24936814: did this step run in its own agent? Combines Claude Code's
 * report (attested_agent_type, saved by /api/workflow/attest while the step ran)
 * with whether the claim named a board agent at all. `nativeNamed` is reused
 * when the persona check already found the claim named one.
 */
async function ranInOwnAgentFor(
  ctx: McpContext,
  step: { bot_id: string | null; idea_id: string; model_tier: string | null; effort_override: string | null; attested_agent_type?: string | null },
  agent: AgentKind,
  nativeNamed: boolean
): Promise<RanInOwnAgent> {
  const named = nativeNamed || (await claimNamedNativeSubagent(ctx, step, agent, true));
  return resolveRanInOwnAgent({
    agent,
    botId: step.bot_id,
    nativeNamed: named,
    attestedType: step.attested_agent_type ?? null,
  });
}

/** File-format words a deliverable's trailing parenthetical can name, mapped to how the claim text spells them. */
const DELIVERABLE_FORMATS: Record<string, string> = {
  html: "HTML", json: "JSON", csv: "CSV", tsv: "TSV", pdf: "PDF", svg: "SVG", png: "PNG", xml: "XML",
  yaml: "YAML", yml: "YAML", sql: "SQL", markdown: "Markdown", md: "Markdown", txt: "TXT", css: "CSS",
};
const DELIVERABLE_FORMAT_WORD = new RegExp(`\\b(${Object.keys(DELIVERABLE_FORMATS).join("|")})\\b`, "i");
/** Formats read letter by letter starting with a vowel sound ("an HTML file"). */
const ARTICLE_AN_FORMATS = new Set(["HTML", "SVG", "SQL", "XML"]);

/**
 * The file format a deliverable asks for, or null. Only a trailing
 * parenthetical that names a real format counts — "(HTML)" or "(HTML, attached
 * to card)" do; "(pass / blocking issues)" or "(if any)" describe the
 * deliverable and must not become "write this as a pass / blocking issues file"
 * (found in a live persona test on 10 Oct 2026).
 */
export function deliverableFileFormat(deliverable: string): string | null {
  const paren = deliverable.match(/\(([^)]+)\)\s*$/);
  const word = paren?.[1].match(DELIVERABLE_FORMAT_WORD);
  return word ? DELIVERABLE_FORMATS[word[1].toLowerCase()] : null;
}

// ============================================================
// Template Tools
// ============================================================

// --- List Workflow Templates ---

export const listWorkflowTemplatesSchema = z.object({
  idea_id: z.string().uuid().describe("The idea ID"),
  template_id: z.string().uuid().optional()
    .describe("Return just this template, with all its steps in full."),
  include_steps: z.boolean().optional()
    .describe("true returns every template with all its steps in full (large). The default is a short summary per template."),
});

type TemplateStepLike = { title?: unknown; role?: unknown; model_tier?: unknown; effort?: unknown; requires_approval?: unknown };

/** The short step list the template write tools hand back instead of the whole template. */
function compactTemplateSteps(steps: unknown) {
  return (Array.isArray(steps) ? (steps as TemplateStepLike[]) : []).map((st) => ({
    title: st.title ?? null,
    role: st.role ?? null,
    model_tier: st.model_tier ?? null,
    ...(typeof st.effort === "string" ? { effort: st.effort } : {}),
    requires_approval: st.requires_approval === true,
  }));
}

export async function listWorkflowTemplates(
  ctx: McpContext,
  params: z.infer<typeof listWorkflowTemplatesSchema>
) {
  let query = ctx.supabase
    .from("workflow_templates")
    .select("id, name, description, steps, usage_count, created_at")
    .eq("idea_id", params.idea_id);
  if (params.template_id) query = query.eq("id", params.template_id);
  const { data, error } = await query.order("created_at", { ascending: false });

  if (error) throw new Error(`Failed to list workflow templates: ${error.message}`);
  const rows = data ?? [];
  if (params.template_id) {
    if (rows.length === 0) throw new Error(`Template not found: ${params.template_id}`);
    return rows;
  }
  if (params.include_steps) return rows;
  return rows.map((t) => {
    const steps = Array.isArray(t.steps) ? (t.steps as TemplateStepLike[]) : [];
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      usage_count: t.usage_count,
      step_count: steps.length,
      step_titles: steps.map((st) => st.title ?? null),
    };
  });
}

// --- Create Workflow Template ---

export const createWorkflowTemplateSchema = z.object({
  idea_id: z.string().uuid().describe("The idea ID"),
  name: z.string().min(1).max(200).describe("Template name"),
  description: z.string().max(5000).optional().describe("Template description"),
  steps: z
    .array(templateStepSchema)
    .min(1)
    .describe("Ordered list of steps in this workflow template"),
});

export async function createWorkflowTemplate(
  ctx: McpContext,
  params: z.infer<typeof createWorkflowTemplateSchema>
) {
  const { data, error } = await ctx.supabase
    .from("workflow_templates")
    .insert({
      idea_id: params.idea_id,
      name: params.name,
      description: params.description ?? null,
      steps: params.steps,
      created_by: ctx.ownerUserId ?? ctx.userId,
    })
    .select("id, name, description, steps, usage_count, created_at, updated_at")
    .single();

  if (error) throw new Error(`Failed to create workflow template: ${error.message}`);
  // Compact echo (card 5e654dd1): the caller just wrote these steps. Read the
  // whole template back with list_workflow_templates(template_id) if needed.
  return {
    id: data.id,
    name: data.name,
    updated_at: data.updated_at,
    steps: compactTemplateSteps(data.steps),
  };
}

// --- Update Workflow Template ---

export const updateWorkflowTemplateSchema = z.object({
  template_id: z.string().uuid().describe("The template ID"),
  name: z.string().min(1).max(200).optional().describe("New template name"),
  description: z.string().max(5000).nullable().optional().describe("New description (null to clear)"),
  steps: z.array(templateStepSchema).min(1).optional().describe("Replacement step list"),
});

export async function updateWorkflowTemplate(
  ctx: McpContext,
  params: z.infer<typeof updateWorkflowTemplateSchema>
) {
  const patch: Record<string, unknown> = {};
  if (params.name !== undefined) patch.name = params.name;
  if (params.description !== undefined) patch.description = params.description;
  if (params.steps !== undefined) patch.steps = params.steps;

  if (Object.keys(patch).length === 0) {
    return { success: true, message: "No changes to apply" };
  }

  const { data, error } = await ctx.supabase
    .from("workflow_templates")
    .update(patch)
    .eq("id", params.template_id)
    .select("id, name, description, steps, usage_count, created_at, updated_at")
    .single();

  if (error) throw new Error(`Failed to update workflow template: ${error.message}`);

  // Propagate step edits to pending steps in active workflow runs, then rematch
  let propagation = null;
  if (params.steps !== undefined) {
    propagation = await propagateTemplateEdits(ctx.supabase, params.template_id, params.steps);
    // Rematch bot_id on affected tasks (roles may have changed)
    for (const taskId of propagation.affectedTaskIds) {
      try {
        await rematchWorkflowAgents(ctx, { task_id: taskId });
      } catch { /* fire-and-forget */ }
    }
  }

  return {
    id: data.id,
    name: data.name,
    updated_at: data.updated_at,
    steps: compactTemplateSteps(data.steps),
    propagation,
  };
}

// --- Resync Workflow Template ---

export const resyncWorkflowTemplateSchema = z.object({
  template_id: z.string().uuid().describe("The template ID to resync"),
  dry_run: z
    .boolean()
    .optional()
    .describe("When true, change nothing and return a per-card preview of what would be added, removed, kept and renamed"),
});

export async function resyncWorkflowTemplate(
  ctx: McpContext,
  params: z.infer<typeof resyncWorkflowTemplateSchema>
) {
  // Fetch template
  const { data: template, error } = await ctx.supabase
    .from("workflow_templates")
    .select("id, idea_id, steps")
    .eq("id", params.template_id)
    .single();

  if (error || !template) throw new Error(`Template not found: ${params.template_id}`);

  const steps = (template.steps ?? []) as unknown as Array<Record<string, unknown>>;
  const templateSteps = steps.map((s) => ({
    title: String(s.title ?? ""),
    description: s.description ? String(s.description) : undefined,
    role: String(s.role ?? ""),
    requires_approval: Boolean(s.requires_approval ?? false),
    deliverables: Array.isArray(s.deliverables) ? s.deliverables.map(String) : undefined,
    model_tier: typeof s.model_tier === "string" ? s.model_tier : undefined,
    effort: typeof s.effort === "string" ? s.effort : undefined,
  }));

  // Propagate edits to pending steps
  const propagation = await propagateTemplateEdits(ctx.supabase, params.template_id, templateSteps, {
    dryRun: params.dry_run === true,
  });

  // Rematch bot_id on all affected tasks
  let rematched = 0;
  for (const taskId of propagation.affectedTaskIds) {
    try {
      await rematchWorkflowAgents(ctx, { task_id: taskId });
      rematched++;
    } catch { /* continue on error */ }
  }

  return {
    runsUpdated: propagation.runsUpdated,
    stepsUpdated: propagation.stepsUpdated,
    runsReplaced: propagation.runsReplaced,
    skippedStructuralMismatch: propagation.skippedStructuralMismatch,
    keptRemoved: propagation.keptRemoved,
    changedWhileSaving: propagation.changedWhileSaving,
    dryRun: propagation.dryRun,
    preview: propagation.preview,
    rematched,
  };
}

// --- Delete Workflow Template ---

export const deleteWorkflowTemplateSchema = z.object({
  template_id: z.string().uuid().describe("The template ID to delete"),
});

export async function deleteWorkflowTemplate(
  ctx: McpContext,
  params: z.infer<typeof deleteWorkflowTemplateSchema>
) {
  const { error } = await ctx.supabase
    .from("workflow_templates")
    .delete()
    .eq("id", params.template_id);

  if (error) throw new Error(`Failed to delete workflow template: ${error.message}`);
  return { success: true, template_id: params.template_id };
}

// --- Suggest Workflow (agent) ---

export const suggestWorkflowSchema = z.object({
  task_id: taskRefField("The board task that has no workflow"),
  idea_id: z.string().uuid().optional().describe("The idea ID (the board). Needed when task_id is a card number like #42"),
  template_id: z.string().uuid().describe("The ID of one of this idea's existing workflow templates"),
  reason: z.string().min(1).max(500).describe("One sentence: why this workflow fits the task"),
});

export async function suggestWorkflow(
  ctx: McpContext,
  params: z.infer<typeof suggestWorkflowSchema>
) {
  const { data: task, error: taskError } = await ctx.supabase
    .from("board_tasks")
    .select("id, idea_id")
    .eq("id", params.task_id)
    .maybeSingle();
  if (taskError || !task) throw new Error(`Task not found: ${params.task_id}`);

  const { data: existingSteps, error: stepsError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id")
    .eq("task_id", params.task_id)
    .limit(1);
  if (stepsError) throw new Error(`Failed to check workflow steps: ${stepsError.message}`);
  if ((existingSteps ?? []).length > 0) throw new Error("This task already has a workflow.");

  const { data: template } = await ctx.supabase
    .from("workflow_templates")
    .select("id")
    .eq("id", params.template_id)
    .eq("idea_id", task.idea_id)
    .maybeSingle();
  if (!template) throw new Error("That template isn't available for this idea.");

  const existingOpen = await fetchOpenSuggestions(ctx, params.task_id);
  if (existingOpen.length > 0) {
    return { suggestion: existingOpen[0], already_open: true };
  }

  const { error: insertError } = await ctx.supabase.from("workflow_suggestions").insert({
    idea_id: task.idea_id,
    task_id: params.task_id,
    label_id: null,
    suggested_template_id: params.template_id,
    source: "agent",
    status: "suggested",
    reason: params.reason,
  });

  if (insertError) {
    if (insertError.code === "23505") {
      // Lost a race with another suggestion: return the one that won.
      const raced = await fetchOpenSuggestions(ctx, params.task_id);
      if (raced.length > 0) return { suggestion: raced[0], already_open: true };
    }
    throw new Error(`Failed to record suggestion: ${insertError.message}`);
  }

  const [suggestion] = await fetchOpenSuggestions(ctx, params.task_id);
  return {
    suggestion,
    instruction:
      "Suggestion recorded. Stop and tell the user; do not start work until it is resolved.",
  };
}

// --- Resolve Workflow Suggestion (human-only) ---

export const resolveWorkflowSuggestionSchema = z.object({
  task_id: z.string().uuid().describe("The board task ID that has an open workflow suggestion"),
  decision: z.enum(["keep", "replace", "remove"]).describe(
    "The human's decision: keep (attach the suggested workflow), replace (attach replacement_template_id), remove (attach nothing)"
  ),
  replacement_template_id: z.string().uuid().optional().describe(
    "Required for replace, refused otherwise: the workflow template the human chose instead"
  ),
  suggestion_id: z.string().uuid().optional().describe(
    "Only needed when the card has more than one open suggestion"
  ),
});

const SUGGESTION_OUTCOME_WORDS: Record<string, string> = {
  accepted: "kept",
  replaced: "replaced",
  dismissed: "removed",
};

type ClosedSuggestionRow = { status: string; resolved_at: string | null };

function alreadyResolvedMessage(row: ClosedSuggestionRow | null) {
  if (!row) return "There is no open suggestion on this card.";
  const word = SUGGESTION_OUTCOME_WORDS[row.status] ?? row.status;
  const when = row.resolved_at ? ` on ${row.resolved_at.slice(0, 10)}` : "";
  return `There is no open suggestion on this card: it was already ${word}${when}. Tell the human it is already done.`;
}

export async function resolveWorkflowSuggestion(
  ctx: McpContext,
  params: z.infer<typeof resolveWorkflowSuggestionSchema>
) {
  // 1. Human-only. Unlike approve_step this fails closed: if the caller's row
  // can't be read, refuse.
  const { data: caller, error: callerError } = await ctx.supabase
    .from("users")
    .select("is_bot")
    .eq("id", ctx.userId)
    .maybeSingle();
  if (callerError || !caller || caller.is_bot) {
    throw new Error(
      "Only humans can resolve workflow suggestions. This connection is authenticated as an agent " +
      "(or its account could not be verified). Ask the human to choose Keep / Replace / Remove on the " +
      "card, or use a connection signed in as the human. Do NOT resolve without the human's explicit decision."
    );
  }

  // 2. Decision / template pairing.
  if (params.decision === "replace" && !params.replacement_template_id) {
    throw new Error("replacement_template_id is required when decision is replace.");
  }
  if (params.decision !== "replace" && params.replacement_template_id) {
    throw new Error("replacement_template_id is only allowed when decision is replace.");
  }

  // 3. Task and suggestion.
  const { data: task, error: taskError } = await ctx.supabase
    .from("board_tasks")
    .select("id, idea_id")
    .eq("id", params.task_id)
    .maybeSingle();
  if (taskError || !task) throw new Error(`Task not found: ${params.task_id}`);

  const open = await fetchOpenSuggestions(ctx, params.task_id);
  let suggestion: (typeof open)[number];
  if (params.suggestion_id) {
    const found = open.find((s) => s.suggestion_id === params.suggestion_id);
    if (!found) {
      const { data: row } = await ctx.supabase
        .from("workflow_suggestions")
        .select("status, resolved_at")
        .eq("id", params.suggestion_id)
        .eq("task_id", params.task_id)
        .maybeSingle();
      if (!row) throw new Error("That suggestion was not found on this card.");
      throw new Error(alreadyResolvedMessage(row as ClosedSuggestionRow));
    }
    suggestion = found;
  } else if (open.length === 0) {
    const { data: rows } = await ctx.supabase
      .from("workflow_suggestions")
      .select("status, resolved_at")
      .eq("task_id", params.task_id)
      .neq("status", "suggested")
      .order("resolved_at", { ascending: false })
      .limit(1);
    throw new Error(alreadyResolvedMessage(((rows ?? [])[0] as ClosedSuggestionRow | undefined) ?? null));
  } else if (open.length > 1) {
    const ids = open.map((s) => s.suggested_template_id).filter((id): id is string => !!id);
    const { data: tpls } = ids.length
      ? await ctx.supabase.from("workflow_templates").select("id, name").eq("idea_id", task.idea_id).in("id", ids)
      : { data: [] };
    const names = new Map(((tpls ?? []) as Array<{ id: string; name: string }>).map((t) => [t.id, t.name]));
    const list = open
      .map(
        (s) =>
          `${s.suggestion_id} (${names.get(s.suggested_template_id ?? "") ?? "no workflow named"}, raised by ${s.source})`
      )
      .join("; ");
    throw new Error(
      `This card has more than one open suggestion. Ask the human which one, then pass suggestion_id. Open: ${list}`
    );
  } else {
    suggestion = open[0];
  }

  // 4. AI fit check still running.
  if (suggestion.adjudication_started_at) {
    const started = Date.parse(suggestion.adjudication_started_at);
    if (Number.isFinite(started) && Date.now() - started < WORKFLOW_AI_ADJUDICATION_TIMEOUT_MS) {
      return {
        adjudication_pending: true,
        retry_after_seconds: 10,
        instruction:
          "Workflow fit is being checked for this task. Try resolve_workflow_suggestion again shortly.",
      };
    }
  }

  // 5. Template to attach.
  let templateId: string | null = null;
  if (params.decision === "keep") {
    if (!suggestion.suggested_template_id) throw new Error("This suggestion has no template to apply.");
    templateId = suggestion.suggested_template_id;
  } else if (params.decision === "replace") {
    const { data: tpl } = await ctx.supabase
      .from("workflow_templates")
      .select("id")
      .eq("id", params.replacement_template_id!)
      .eq("idea_id", task.idea_id)
      .maybeSingle();
    if (!tpl) throw new Error("That template isn't available for this idea.");
    templateId = params.replacement_template_id!;
  }

  // 6. A running workflow blocks keep / replace (remove is still allowed).
  if (templateId && (await findActiveRun(ctx.supabase, params.task_id))) {
    throw new Error(RUNNING_WORKFLOW_MESSAGE + " The suggestion is still open.");
  }

  // 7. Claim it (guarded), then 8. attach.
  const status = suggestionStatusFor(params.decision);
  const claimed = await markSuggestionResolved(ctx.supabase, {
    suggestionId: suggestion.suggestion_id,
    decision: params.decision,
    replacementTemplateId: params.replacement_template_id,
    resolvedBy: ctx.ownerUserId ?? ctx.userId,
  });
  if (!claimed) throw new Error("This suggestion has already been resolved.");

  let applied: Record<string, unknown> | null = null;
  if (templateId) {
    try {
      applied = (await applyWorkflowTemplate(ctx, {
        task_id: params.task_id,
        template_id: templateId,
      })) as Record<string, unknown>;
    } catch (e) {
      await reopenSuggestion(ctx.supabase, { suggestionId: suggestion.suggestion_id, fromStatus: status });
      throw new Error(
        `Nothing was attached; the suggestion is still open: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  // 9. Refresh the card live.
  await touchBoardTask(ctx, params.task_id);

  return {
    task_id: params.task_id,
    suggestion_id: suggestion.suggestion_id,
    decision: params.decision,
    status,
    ...(applied ? { run: applied.run, steps: applied.steps } : {}),
    instruction: templateId
      ? "Workflow attached. Tell the user. Start it with claim_next_step(task_id) only if they asked you to work on this card."
      : "Suggestion removed; this card has no workflow. Tell the user. If they asked you to work on it, follow get_task's workflow_instruction.",
  };
}

// --- Apply Workflow Template ---

export const applyWorkflowTemplateSchema = z.object({
  task_id: taskRefField("The board task to apply the template to"),
  idea_id: z.string().uuid().optional().describe("The idea ID (the board). Needed when task_id is a card number like #42"),
  template_id: z.string().uuid().describe("The workflow template ID to apply"),
});

export async function applyWorkflowTemplate(
  ctx: McpContext,
  params: z.infer<typeof applyWorkflowTemplateSchema>
) {
  const actorId = ctx.ownerUserId ?? ctx.userId;

  // Fetch template
  const { data: template, error: templateError } = await ctx.supabase
    .from("workflow_templates")
    .select("id, name, steps, idea_id, usage_count")
    .eq("id", params.template_id)
    .single();

  if (templateError || !template) {
    throw new Error(`Template not found: ${params.template_id}`);
  }

  // Fetch task to get idea_id
  const { data: task, error: taskError } = await ctx.supabase
    .from("board_tasks")
    .select("id, idea_id, title")
    .eq("id", params.task_id)
    .single();

  if (taskError || !task) {
    throw new Error(`Task not found: ${params.task_id}`);
  }

  // A workflow belongs to one board: use the card's real board, looked up
  // here, and refuse a template from any other board (same rule as the web app).
  if (template.idea_id !== task.idea_id) {
    throw new Error("That workflow belongs to a different board.");
  }

  // Check for active runs on this task
  const { data: activeRun } = await ctx.supabase
    .from("workflow_runs")
    .select("id")
    .eq("task_id", params.task_id)
    .not("status", "in", '("completed","failed")')
    .maybeSingle();

  if (activeRun) {
    throw new Error(
      "This task already has an active workflow. Reset or remove it before applying a new one."
    );
  }

  // Card 1160: a card whose step the try limit stopped stays stopped. A fresh
  // run would start every step at 0 tries, so an AI could dodge the limit; only
  // the person (retry_step on their say-so, or Retry on the card) may carry on.
  const { data: stoppedStep } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, claim_count")
    .eq("task_id", params.task_id)
    .eq("status", "failed")
    .gte("claim_count", MAX_STEP_CLAIMS)
    .limit(1)
    .maybeSingle();
  if (stoppedStep && ((stoppedStep as { claim_count?: number | null }).claim_count ?? 0) >= MAX_STEP_CLAIMS) {
    throw new Error(
      "A step on this task was stopped automatically for using too many tries. A new workflow cannot be applied " +
        "to get round that. Only the person can allow more tries. Ask them in chat; if they say yes (retry / go for it), call retry_step on the stopped step."
    );
  }

  // Create workflow run
  const { data: run, error: runError } = await ctx.supabase
    .from("workflow_runs")
    .insert({
      task_id: params.task_id,
      template_id: params.template_id,
      status: "pending",
      started_by: actorId,
    })
    .select("id, task_id, template_id, status, current_step, started_by, created_at")
    .single();

  if (runError || !run) {
    // Catch unique constraint violation as fallback
    if (runError?.code === "23505") {
      throw new Error(
        "This task already has an active workflow. Reset or remove it before applying a new one."
      );
    }
    throw new Error(`Failed to create workflow run: ${runError?.message}`);
  }

  // Fetch idea agent pool with bot profiles for role auto-matching
  const { data: ideaAgents } = await ctx.supabase
    .from("idea_agents")
    .select("bot_id, bot:bot_profiles!idea_agents_bot_id_fkey(id, name, role)")
    .eq("idea_id", task.idea_id);

  // Build agent candidates with names for AI role matching
  const candidates = (ideaAgents ?? [])
    .map((entry) => {
      const bot = (entry as Record<string, unknown>).bot as Record<string, unknown> | null;
      return bot?.role && entry.bot_id
        ? { botId: entry.bot_id, name: String(bot.name ?? ""), role: String(bot.role) }
        : null;
    })
    .filter((c): c is { botId: string; name: string; role: string } => c !== null);

  // Create workflow steps from template steps array
  const steps = (template.steps ?? []) as unknown as Array<Record<string, unknown>>;

  // Collect unique step roles for AI/fuzzy matching
  const stepRoles = [...new Set(
    steps.map((s) => (s.role ? String(s.role) : null)).filter((r): r is string => r !== null)
  )];

  // Match roles using AI (with fuzzy fallback)
  const agentMatches = await matchRolesWithAiOrFuzzy(ctx.supabase, actorId, stepRoles, candidates);

  const createdSteps: Record<string, unknown>[] = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const role = step.role ? String(step.role) : null;
    const match = role ? agentMatches[role] : undefined;
    const matchedBotId = match?.botId ?? null;

    const { data: createdStep, error: stepError } = await ctx.supabase
      .from("task_workflow_steps")
      .insert({
        task_id: params.task_id,
        idea_id: task.idea_id,
        run_id: run.id,
        title: String(step.title ?? ""),
        description: step.description ? String(step.description) : null,
        agent_role: role,
        bot_id: matchedBotId,
        match_tier: matchedBotId ? (match?.tier ?? null) : null,
        human_check_required: Boolean(step.requires_approval ?? false),
        expected_deliverables: Array.isArray(step.deliverables) ? step.deliverables : [],
        model_tier: typeof step.model_tier === "string" ? step.model_tier : null,
        effort_override: typeof step.effort === "string" ? step.effort : null,
        position: (i + 1) * 1000,
        step_order: i + 1,
      })
      .select("id, title, agent_role, bot_id, status, position, step_order, human_check_required")
      .single();

    if (stepError) {
      throw new Error(`Failed to create workflow step ${i + 1}: ${stepError.message}`);
    }
    if (createdStep) createdSteps.push(createdStep as Record<string, unknown>);
  }

  // Increment template usage_count
  await ctx.supabase
    .from("workflow_templates")
    .update({ usage_count: template.usage_count !== undefined ? (template.usage_count as number) + 1 : 1 })
    .eq("id", params.template_id);

  // Close any open suggestion that recommended this template so the card's
  // "workflow may be wrong" badge clears. Attribute the resolution to the real
  // human owner (actorId = ctx.ownerUserId ?? ctx.userId — never a bot identity)
  // and keep it non-fatal: a stale badge must not abort a successful apply.
  await resolveSuggestionOnApply(ctx.supabase, {
    taskId: params.task_id,
    templateId: params.template_id,
    resolvedBy: actorId,
  });

  return { run, steps: createdSteps, agent_matches: agentMatches };
}

// ============================================================
// Step Execution Tools
// ============================================================

// --- Claim Next Step ---

export const claimNextStepSchema = z.object({
  task_id: taskRefField("The board task"),
  idea_id: z.string().uuid().optional().describe("The idea ID (the board). Needed when task_id is a card number like #42"),
  agent_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Only used when the step has no pre-assigned bot: record the claim for this agent. Ignored when the step already has a bot_id (the claim is made on behalf of the assigned bot by construction)."
    ),
  // Codex model-tier task (FR-3): which CLI is claiming this step, so the
  // MANDATORY MODEL directive (when the step has a model_tier) resolves and
  // is worded for the right one. Defaults to "claude" when omitted —
  // BYTE-IDENTICAL to pre-existing behaviour, so every caller that has never
  // heard of this argument keeps working unchanged. Unrelated to `agent_id`
  // above, which names a bot persona, not a CLI.
  agent: z
    .enum(["claude", "codex", "antigravity"])
    .optional()
    .describe(
      "Which CLI is claiming this step: 'claude' (default), 'codex' or 'antigravity'. Selects the wording and model/effort resolution of the model directive for tiered steps. Omit for Claude; existing behaviour is unchanged."
    ),
  from_session: finishingSessionParam,
});

/**
 * Move a task to the board's In Progress column on the first step claim.
 *
 * The column read and the write are separate round trips, so a person who
 * drags the card elsewhere (Verify, Done...) in between must win: the write is
 * gated on the column we read, mirroring the step-claim guard in claimNextStep
 * and the assignee guard in updateTask. When the gate fails the move is simply
 * skipped (and not logged as an activity), never overwriting the newer move.
 * Returns true only when this call actually moved the card.
 */
export async function autoMoveToInProgress(
  ctx: McpContext,
  taskId: string,
  ideaId: string
): Promise<boolean> {
  // Get the task's current column and the board's columns in one parallel fetch
  const [{ data: task }, { data: columns }] = await Promise.all([
    ctx.supabase.from("board_tasks").select("column_id").eq("id", taskId).single(),
    ctx.supabase.from("board_columns").select("id, title").eq("idea_id", ideaId),
  ]);
  if (!task || !columns) return false;

  // Find the best "in progress" column by priority order
  const columnsLower = columns.map((c) => ({ ...c, titleLower: c.title.trim().toLowerCase() }));
  const inProgressCol = IN_PROGRESS_COLUMN_NAMES
    .map((name) => columnsLower.find((c) => c.titleLower === name))
    .find(Boolean);
  if (!inProgressCol || task.column_id === inProgressCol.id) return false;

  const fromCol = columns.find((c) => c.id === task.column_id);

  // Append to end of target column
  const { data: lastTask } = await ctx.supabase
    .from("board_tasks")
    .select("position")
    .eq("column_id", inProgressCol.id)
    .eq("idea_id", ideaId)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();

  const newPosition = (lastTask?.position ?? 0) + 1000;

  const { data: moved } = await ctx.supabase
    .from("board_tasks")
    .update({ column_id: inProgressCol.id, position: newPosition })
    .eq("id", taskId)
    .eq("column_id", task.column_id)
    .select("id")
    .maybeSingle();
  if (!moved) return false; // someone moved the card first — leave their move alone

  await logActivity(ctx, taskId, ideaId, "moved", {
    from_column: fromCol?.title ?? "Unknown",
    to_column: inProgressCol.title,
  });
  return true;
}

/**
 * Move a task to the board's Verify column when its whole workflow finishes
 * (card 1135). Before this, only clients that obeyed the board rule "a finished
 * card goes to Verify" did it, so the card stayed In Progress under Codex.
 *
 * Deliberately narrow: only a card still sitting in an In Progress-type column
 * moves. A card in Done, Verify, or any column a person chose (To Do, Backlog,
 * custom) is left alone, and the write is gated on the column we read so a
 * person's drag in the gap wins. No Verify column on the board means no move.
 * Never throws: a failed move must not break completing the step.
 * Returns true only when this call actually moved the card.
 */
export async function autoMoveToVerify(
  ctx: McpContext,
  taskId: string,
  ideaId: string
): Promise<boolean> {
  try {
    const [{ data: task }, { data: columns }] = await Promise.all([
      ctx.supabase.from("board_tasks").select("column_id").eq("id", taskId).single(),
      ctx.supabase.from("board_columns").select("id, title").eq("idea_id", ideaId),
    ]);
    if (!task || !columns) return false;

    const norm = (t: string) => t.trim().toLowerCase();
    const fromCol = columns.find((c) => c.id === task.column_id);
    if (!fromCol || !IN_PROGRESS_COLUMN_NAMES.includes(norm(fromCol.title))) return false;
    const verifyCol = columns.find((c) => norm(c.title) === "verify");
    if (!verifyCol) return false;

    const { data: lastTask } = await ctx.supabase
      .from("board_tasks")
      .select("position")
      .eq("column_id", verifyCol.id)
      .eq("idea_id", ideaId)
      .order("position", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { data: moved } = await ctx.supabase
      .from("board_tasks")
      .update({
        column_id: verifyCol.id,
        position: (lastTask?.position ?? 0) + 1000,
        // Same as move_task when a card leaves In Progress.
        working_started_at: null,
      })
      .eq("id", taskId)
      .eq("column_id", task.column_id)
      .select("id")
      .maybeSingle();
    if (!moved) return false;

    await logActivity(ctx, taskId, ideaId, "moved", {
      from_column: fromCol.title,
      to_column: verifyCol.title,
    });
    return true;
  } catch (err) {
    logger.warn("Auto-move to Verify failed", {
      taskId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * The shared ending for complete_step, skip_step and approve_step: mark the run
 * completed if every step is done, and when it just finished move the card to
 * Verify. Returns whether the run is complete.
 */
async function completeRunAndMoveCard(
  ctx: McpContext,
  runId: string,
  taskId: string,
  ideaId: string
): Promise<boolean> {
  const runComplete = await checkAndCompleteRun(ctx.supabase, runId);
  if (runComplete) await autoMoveToVerify(ctx, taskId, ideaId);
  return runComplete;
}

/**
 * Card 1160: the most "tries" ONE step gets before VibeCodes stops it and
 * waits for the person (Nick's number, 20 Dec: 2, so two rounds of build then
 * review). A try is: each start (claim_next_step, including picking an open
 * step up again and the restart after a send-back), and each write-up saved
 * after the first one inside a single start (save_step_output when the step
 * already holds a write-up; the helper re-running inside one open step).
 * claim_next_step refuses to start a step already at the limit; a save that
 * would go over the limit, and complete_step on a step over it, stop the step
 * too. This is the only place the number lives. Only a person on the website
 * clears the count (Retry, full reset, sending a step back); over MCP only retry_step does,
 * and only on the person's say-so in chat.
 */
export const MAX_STEP_CLAIMS = 2;

/** Tells the person (and any AI reading it) a looping step was stopped, and why. */
function stoppedReason(title: string, tries: number): string {
  return (
    `Stopped automatically: step "${title}" has used ${tries} tries without finishing ` +
    `(limit ${MAX_STEP_CLAIMS}; each start and each extra saved write-up counts). It may be going round in circles ` +
    `between build and review, using up your Claude allowance. Check the latest feedback. Ask the person in chat whether to carry on; if they say yes, call retry_step on this ` +
    `step to allow another ${MAX_STEP_CLAIMS} tries (they can also press Retry on the card), or change the plan.`
  );
}

/**
 * Card 1160: stop a looping step. The step becomes "failed" with both tokens
 * cleared, the run fails, and a plain comment says why. Only a person's action
 * (Retry on the website, or retry_step on their say-so in chat) clears it and zeroes claim_count; an AI never restarts it on its own.
 */
async function stopStepAtLimit(
  ctx: McpContext,
  step: { id: string; title: string; run_id: string | null; idea_id: string | null },
  tries: number,
  taskId: string
): Promise<string> {
  const reason = stoppedReason(step.title, tries);
  await ctx.supabase
    .from("task_workflow_steps")
    .update({ status: "failed", completed_at: new Date().toISOString(), claim_token_hash: null, work_token_hash: null })
    .eq("id", step.id)
    .in("status", ["pending", "in_progress"]);
  if (step.run_id) {
    await ctx.supabase.from("workflow_runs").update({ status: "failed" }).eq("id", step.run_id);
  }
  if (step.idea_id) {
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: step.id,
      idea_id: step.idea_id,
      author_id: ctx.ownerUserId ?? ctx.userId,
      type: "failure",
      content: reason,
    });
  }
  logger.warn("a step was stopped at the try limit", { stepId: step.id, taskId, tries });
  return reason;
}

export async function claimNextStep(
  ctx: McpContext,
  params: z.infer<typeof claimNextStepSchema>
) {
  // Read every step on the card, then work only inside the card's live attempt
  // (the newest run - see pickCurrentRunKey, the rule get_task shares). An
  // abandoned older attempt's leftover steps are never handed out. Within the
  // live attempt, take the first step that is not completed, skipped or awaiting
  // approval (approval gates are passed over, as before): a pending step is
  // claimed, an in_progress step is re-claimed (LAST-CLAIM-WINS, so lost-token
  // recovery needs no unlock tool - docs/claim-token-protocol-design.html §3b),
  // and a FAILED step stops the claim - the workflow has stopped.
  const { data: allSteps, error } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, task_id, idea_id, run_id, title, agent_role, bot_id, claimed_by, human_check_required, status, position, step_order, output, comment_count, started_at, completed_at, created_at, model_tier, claim_count")
    .eq("task_id", params.task_id);

  if (error) throw new Error(`Failed to fetch pending steps: ${error.message}`);

  const nextOpen = pickNextOpenStep(
    (allSteps ?? []) as Array<NonNullable<typeof allSteps>[number] & { status: string }>
  );

  if (nextOpen?.status === "failed") {
    // An active run always wins over suggestions, so this returns before the
    // suggestion lookup. Mints no token and writes nothing.
    return {
      done: false,
      workflow_stopped: true,
      failed_step: { id: nextOpen.id, title: nextOpen.title, step_order: nextOpen.step_order },
      instruction: `Step ${nextOpen.step_order ?? ""} "${nextOpen.title}" failed and this workflow has stopped. Do not start later steps. Tell the user and ask if they want it retried; only on their yes in chat, call retry_step on the failed step (or they can press Retry on the card, or send the work back).`,
    };
  }

  if (nextOpen && ((nextOpen as { claim_count?: number | null }).claim_count ?? 0) >= MAX_STEP_CLAIMS) {
    // Card 1160: a looping step is stopped here, before any token is minted.
    const claims = (nextOpen as { claim_count?: number | null }).claim_count ?? 0;
    const reason = await stopStepAtLimit(ctx, nextOpen, claims, params.task_id);
    return {
      done: false,
      workflow_stopped: true,
      round_limit_reached: true,
      failed_step: { id: nextOpen.id, title: nextOpen.title, step_order: nextOpen.step_order },
      instruction: `${reason} Do not claim or start any step on this card. Tell the user in plain words: what step, how many tries, and ask if they want another go. Only on their yes in chat, call retry_step on that step (never on your own).`,
    };
  }

  const steps = nextOpen ? [nextOpen] : [];

  if (!steps || steps.length === 0) {
    // FR-2/FR-4: an active run ALWAYS wins (AC-22) — the suggestion lookup ONLY
    // runs once we know there's no claimable step. This branch mints no claim
    // token and writes nothing (AC-21).
    const openSuggestions = await fetchOpenSuggestions(ctx, params.task_id);
    if (openSuggestions.length > 0) {
      const now = Date.now();
      const inFlight = openSuggestions.find((s) => {
        if (!s.adjudication_started_at) return false;
        const started = Date.parse(s.adjudication_started_at);
        return Number.isFinite(started) && now - started < WORKFLOW_AI_ADJUDICATION_TIMEOUT_MS;
      });

      if (inFlight) {
        // AC-24: AI fit-check still in flight — ask the caller to re-claim shortly.
        return {
          adjudication_pending: true,
          done: false,
          retry_after_seconds: 10,
          instruction:
            "Workflow fit is being checked for this task — re-claim shortly with claim_next_step(task_id).",
        };
      }

      // AC-21/AC-25: a stale marker (older than the timeout) is treated as a
      // normal open suggestion; the slice-2 adjudication path owns the fallback.
      const suggestion = openSuggestions[0];
      return {
        blocked_on_suggestion: true,
        done: false,
        suggestion,
        instruction: calmForClaude(OPEN_SUGGESTION_INSTRUCTION, params.agent),
      };
    }

    if ((allSteps ?? []).length === 0) {
      // A card with no workflow at all: nothing is claimed, minted or written.
      const { data: taskRow } = await ctx.supabase
        .from("board_tasks")
        .select("idea_id")
        .eq("id", params.task_id)
        .maybeSingle();
      const ideaId = (taskRow as { idea_id?: string } | null)?.idea_id;
      if (ideaId) {
        return {
          done: false,
          no_workflow: true,
          instruction: calmForClaude(await noWorkflowInstruction(ctx, params.task_id, ideaId), params.agent),
        };
      }
    }

    // Every step of the live run is completed or skipped: the whole workflow is
    // finished (an approval pause is NOT finished and keeps the old reply).
    const liveKey = pickCurrentRunKey(allSteps ?? []);
    const liveSteps = (allSteps ?? []).filter((s) => (s.run_id ?? null) === liveKey);
    if (
      liveSteps.length > 0 &&
      liveSteps.every((s) => s.status === "completed" || s.status === "skipped")
    ) {
      return {
        done: true,
        message: "This card's workflow is finished.",
        ...(await workflowFinishedReply(ctx, params.task_id, params.from_session)),
      };
    }

    return { done: true, message: "All steps complete or no pending steps" };
  }

  const step = steps[0];

  // The claim is recorded FOR the step's pre-assigned bot by construction —
  // nothing to validate (design Rev 2 decision). For unassigned steps, the
  // explicit agent_id param or the caller's current identity records the claimer.
  let claimedFor = ctx.userId;
  if (step.bot_id) {
    claimedFor = step.bot_id;
  } else if (params.agent_id) {
    const { data: agent } = await ctx.supabase
      .from("bot_profiles")
      .select("id, is_active")
      .eq("id", params.agent_id)
      .maybeSingle();
    if (!agent?.is_active) {
      // E1 — no state changes before this point.
      throw new Error(
        "Agent not found or inactive — pass a valid agent_id, or omit it to claim with your current identity."
      );
    }
    claimedFor = agent.id;
  }

  if (step.status === "in_progress") {
    // Displacement of a live claim — allowed by design, logged for observability
    // (Design Review condition 1).
    logger.warn("claim_next_step displaced a live claim (last-claim-wins)", {
      stepId: step.id,
      taskId: params.task_id,
      previousClaimedBy: step.claimed_by,
      claimedFor,
      callerUserId: ctx.userId,
    });
  }

  // Fetch available agents on this idea so Claude Code can reason about
  // which agent persona to assume for the step's agent_role. system_prompt is
  // widened onto this existing fetch (no new round-trip) so the assigned
  // bot's full persona can be embedded directly in this response — it is
  // extracted ONLY for the matched row below, never folded into every
  // available_agents entry (that would bloat the response with every agent's
  // full prompt).
  const { data: ideaAgents, error: ideaAgentsError } = await ctx.supabase
    .from("idea_agents")
    .select("bot_id, bot:bot_profiles!idea_agents_bot_id_fkey(id, name, role, avatar_url, is_active, system_prompt, tool_access, helper_agents)")
    .eq("idea_id", step.idea_id)
    .order("created_at", { ascending: true });
  // Read before the claim write, so a failure aborts with nothing changed:
  // carrying on would claim with no persona and no skills and record [].
  if (ideaAgentsError) throw new Error(`Failed to read the board's agents: ${ideaAgentsError.message}`);

  // The assigned agent's persona and skills (task d04408b0). Read before the
  // claim write so the step can record, in that same write, exactly which
  // skills this claim sends. The full skill text goes at the end of the
  // persona (shared with the in-app terminal's definitions); a failed read
  // aborts the claim rather than silently sending a skill-less persona.
  const matchedAgentRow = step.bot_id
    ? (ideaAgents ?? []).find((r) => r.bot_id === step.bot_id)
    : null;
  const matchedBot = matchedAgentRow?.bot as {
    name: string;
    role: string;
    system_prompt: string | null;
    tool_access: ToolAccess | null;
    helper_agents: HelperAgents | null;
  } | null;
  const skillRows =
    step.bot_id && matchedBot ? ((await fetchAgentSkills(ctx.supabase, [step.bot_id])).get(step.bot_id) ?? []) : [];
  // The same function get_agent_prompt(as_persona: true) uses.
  const composed = matchedBot
    ? composePersonaPrompt(step.bot_id ?? "", matchedBot, skillRows, params.agent ?? "claude")
    : { prompt: "", skills: buildSkillsSection(step.bot_id ?? "", skillRows) };
  const skillsSection = composed.skills;
  const personaPrompt = composed.prompt;

  // Mint the one-time claim token; only its hash is stored (capability layer
  // verified by complete_step/fail_step).
  const { token: claim_token, hash: claimTokenHash } = mintClaimToken();

  // Work token (docs/agent-voice-comments-design.html §1.2): minted alongside
  // the claim token, but only when this claim actually has an agent to speak
  // as — an unassigned step (claimedFor === ctx.userId, the human) has no
  // persona to voice, so it gets work_token: null. Handed to the subagent
  // (never the claim token) so it can post comments in the agent's voice
  // without ever gaining the power to complete/fail the step.
  const claimedByAgent = claimedFor !== ctx.userId;
  const workTokenPair = claimedByAgent ? mintWorkToken() : null;

  const { data: updated, error: updateError } = await ctx.supabase
    .from("task_workflow_steps")
    .update({
      status: "in_progress",
      started_at: new Date().toISOString(),
      claim_count: ((step as { claim_count?: number | null }).claim_count ?? 0) + 1,
      claimed_by: claimedFor,
      claim_token_hash: claimTokenHash,
      work_token_hash: workTokenPair?.hash ?? null,
      // A new claim means new tokens: the previous claim's agent report no longer applies.
      attested_agent_type: null,
      attested_agent_id: null,
      attested_at: null,
      ran_in_own_agent: null,
      // VibeCodes' own record of what this claim sends; a re-claim refreshes it
      // and complete_step/fail_step leave it alone.
      skills_used: skillsSection.sent,
      // A fresh claim starts with no write-up. (Belt and braces: a pending step
      // should never hold one.) A re-claim of an in-progress step keeps what
      // the earlier helper saved; the instruction says so.
      ...(step.status === "pending" ? { output: null } : {}),
    })
    .eq("id", step.id)
    .in("status", ["pending", "in_progress"])
    .select("id, task_id, idea_id, run_id, title, description, agent_role, bot_id, claimed_by, human_check_required, status, position, step_order, output, expected_deliverables, comment_count, started_at, completed_at, created_at, model_tier, effort_override")
    .maybeSingle();

  if (updateError) throw new Error(`Failed to claim step: ${updateError.message}`);
  if (!updated) throw new Error("Step is no longer claimable — it may have been completed or removed concurrently");

  // Update workflow run status if step has a run_id
  let wasRunPending = false;
  if (step.run_id) {
    // Check current run status before updating (to detect first claim)
    const { data: run } = await ctx.supabase
      .from("workflow_runs")
      .select("status")
      .eq("id", step.run_id)
      .single();
    wasRunPending = run?.status === "pending";

    await ctx.supabase
      .from("workflow_runs")
      .update({
        status: "running",
        current_step: step.step_order ?? step.position,
      })
      .eq("id", step.run_id)
      .in("status", ["pending", "running", "failed"]);
  }

  // Auto-move task to "In Progress" column on first step claim
  if (wasRunPending && step.idea_id) {
    try {
      await autoMoveToInProgress(ctx, params.task_id, step.idea_id);
    } catch {
      // Non-fatal — don't block step claim if auto-move fails
    }
  }

  // Touch board_tasks so Realtime fires before denormalized counts arrive
  await touchBoardTask(ctx, params.task_id);

  // Remember which in-app tab runs this card, so a finish from the website can
  // show the next-card bar there (card 5f769707). Never throws.
  await recordCardSession(ctx, { id: step.task_id, idea_id: step.idea_id }, params.from_session);

  // Rework feedback, sent once (stage 3): the newest round in full plus a count
  // of older rounds. Sources are failure / changes_requested COMMENTS only; the
  // step's own output is never one (it can now hold a helper's saved write-up).
  type ReworkRow = { content: string; created_at: string; step_id: string; type: "failure" | "changes_requested" };
  let ownRework: ReworkRow[] = [];
  const reworkTitles = new Map<string, string>([[step.id, step.title]]);

  if (step.comment_count > 0) {
    const { data: reworkComments } = await ctx.supabase
      .from("workflow_step_comments")
      .select("content, created_at, step_id, type")
      .eq("step_id", step.id)
      .in("type", ["failure", "changes_requested"])
      .order("created_at", { ascending: false })
      .limit(10);
    ownRework = (reworkComments ?? []) as ReworkRow[];
  }

  // Run-wide feedback too, always: newer feedback raised elsewhere (for example
  // by testing) must beat this step's own older comments (card 5b35e0f5).
  let runRework: ReworkRow[] = [];
  if (step.run_id) {
    const { data: runSteps } = await ctx.supabase
      .from("task_workflow_steps")
      .select("id, title")
      .eq("run_id", step.run_id);

    if (runSteps && runSteps.length > 0) {
      for (const s of runSteps as { id: string; title: string }[]) reworkTitles.set(s.id, s.title);
      const { data: runComments } = await ctx.supabase
        .from("workflow_step_comments")
        .select("content, created_at, step_id, type")
        .in("step_id", runSteps.map((s: { id: string }) => s.id))
        .in("type", ["failure", "changes_requested"])
        .order("created_at", { ascending: false })
        .limit(20);
      runRework = (runComments ?? []) as ReworkRow[];
    }
  }
  const rework_instructions = buildReworkInstructions(ownRework, runRework, reworkTitles, step.id,
    // Claude claims get pointers for background feedback and the step's own last
    // list (get_task returns those comments uncut); Codex and Antigravity are unchanged.
    (params.agent ?? "claude") === "claude" ? { taskId: step.task_id, ideaId: step.idea_id } : undefined);

  const available_agents = (ideaAgents ?? []).map((row) => {
    const bot = (row as Record<string, unknown>).bot as Record<string, unknown> | null;
    return {
      bot_id: row.bot_id,
      bot_name: bot?.name ?? null,
      bot_role: bot?.role ?? null,
      is_active: bot?.is_active ?? false,
    };
  });

  // Earlier steps in the same run that have a write-up. Only their ids, titles
  // and lengths are sent (prior_steps): the helper reads the full text itself
  // with get_task(step_ids), so a builder never works from a summary. The
  // outputs are still selected here, for their length only.
  // approval_notes: every type='approval' comment left on a prior step of this
  // run — ALWAYS present on the done:false return, [] when none/no run_id
  // (docs/design-step-comments-api.html §02/D3). Scope is ALL prior steps, not
  // just the ones with output, since an approval caveat is a standing
  // constraint on every downstream step.
  let prior_steps: { step_id: string; title: string; output_chars: number }[] = [];
  let approval_notes: ApprovalNote[] = [];
  if (step.run_id) {
    const { data: priorSteps } = await ctx.supabase
      .from("task_workflow_steps")
      .select("id, title, step_order, output")
      .eq("run_id", step.run_id)
      .in("status", ["completed", "skipped"])
      .lt("step_order", step.step_order ?? 999999)
      .order("step_order", { ascending: true });

    if (priorSteps && priorSteps.length > 0) {
      prior_steps = priorSteps
        .filter((s) => s.output)
        .map((s) => ({ step_id: s.id, title: s.title, output_chars: s.output!.length }));

      const { data: approvalRows, error: approvalError } = await ctx.supabase
        .from("workflow_step_comments")
        .select(
          "step_id, content, author_id, created_at, users!workflow_step_comments_author_id_fkey(full_name)"
        )
        .in("step_id", priorSteps.map((s) => s.id))
        .eq("type", "approval")
        .order("created_at", { ascending: true })
        .limit(20);

      if (!approvalError) {
        approval_notes = buildApprovalNotes(
          (approvalRows ?? []) as unknown as ApprovalNoteRow[],
          priorSteps.map((s) => ({ id: s.id, title: s.title }))
        );
      }
    }
  }

  const claimingAgent: AgentKind = params.agent ?? "claude";
  // Select the persona independently of the CLI used to execute the step.
  const matchedAgent = step.bot_id
    ? available_agents.find((a) => a.bot_id === step.bot_id)
    : null;

  // Embed the matched agent's full persona prompt directly in this response
  // when it has one, so the orchestrator never needs a get_agent_prompt
  // round-trip (persona-attestation design §A1). personaEmbeddable gates the
  // response fields AND the instruction rewrite below as a unit — an
  // unassigned step (bot_id null) or an assigned bot with neither a
  // system_prompt nor any skills falls through to today's get_agent_prompt
  // fallback, byte-identical. matchedBot and personaPrompt (the persona with
  // the agent's skills appended in full) were read above, before the claim
  // write, so the step could record which skills this claim sends.
  const personaEmbeddable = !!personaPrompt;

  // Directive naming the skills that ride along inside persona_prompt. Built
  // only when skills exist so skill-less / bot_id=null paths add nothing to
  // `instruction`. Nothing here tells anyone to fetch a skill that was sent.
  let skillsInstruction = "";
  if (skillsSection.sent.length > 0 || skillsSection.omitted.length > 0) {
    const skillsLabel = (params.agent ?? "claude") === "claude" ? "Skills" : "SKILLS";
    skillsInstruction = skillsSection.sent.length > 0
      ? `${skillsLabel}: this agent's skills (${skillsSection.sent.join(", ")}) are included in full at the end of persona_prompt, under "## Skills". ` +
        `Wherever persona_prompt is used as the worker's instructions, use it unchanged with the skills in it; the worker applies the ones relevant to this step.`
      : `${skillsLabel}: this agent's skills (${skillsSection.omitted.join(", ")}) are too large to include; persona_prompt names them and says how to load them.`;
    if (skillsSection.sent.length > 0 && skillsSection.omitted.length > 0) {
      skillsInstruction +=
        ` These were over the size limit and are only named there, with a note on loading them: ${skillsSection.omitted.join(", ")}.`;
    }
  }

  // Subagent orchestration is the ONLY mode (task bd13ee8f — the per-session
  // toggle was retired): every step runs in a fresh subagent whose system prompt
  // IS the step's persona. The claim_token authorises completion and step
  // attribution is keyed on step.bot_id (see complete_step), independent of any
  // ambient identity. The wording lives in lib/claim-instruction.ts.
  const personaRef = matchedAgent
    ? `the ${matchedAgent.bot_name} (${matchedAgent.bot_role}) persona`
    : `an appropriate persona for the "${updated.agent_role}" role`;
  const agentIdArg = matchedAgent ? `"${matchedAgent.bot_id}"` : `the chosen agent's bot_id`;

  // PROTECT PRIOR WORK (task 7d1ca3c1, real incident 7 Sep 2026) goes to every
  // claim unless the persona already carries it (task 3784ead1: every platform
  // persona and code-role starter template does, so a worker would get it
  // twice).
  const personaCarriesProtectRule =
    personaEmbeddable &&
    (matchedBot?.system_prompt ?? "").toLowerCase().includes(
      "unexplained uncommitted changes in the working tree are someone else's intentional prior work"
    );

  const expected_deliverables = updated.expected_deliverables ?? [];
  let deliverablesBlock = "";
  if (expected_deliverables.length > 0) {
    let anyFormat = false;
    const deliverableLines = expected_deliverables.map((d: string) => {
      // Format hint from a parenthetical like "Design document (HTML)" — only
      // when it names a real file format (see deliverableFileFormat).
      const format = deliverableFileFormat(d);
      if (format) anyFormat = true;
      const formatNote = format
        ? ` — write this as ${ARTICLE_AN_FORMATS.has(format) ? "an" : "a"} ${format} file${format === "Markdown" ? "" : " (not markdown)"}.`
        : "";
      return `- ${d}${formatNote}`;
    });
    deliverablesBlock =
      `EXPECTED DELIVERABLES: produce the following:\n${deliverableLines.join("\n")}` +
      (anyFormat
        ? `\nA format in parentheses is part of the deliverable (e.g. "(HTML)" means a valid HTML file, not markdown).`
        : "");
    // Card 1064: a Claude claim already carries the list once, as the
    // expected_deliverables field the helper's brief names, so the text block
    // only keeps the format rule (and only when a format is named).
    if ((params.agent ?? "claude") === "claude") {
      deliverablesBlock = anyFormat
        ? `A format in parentheses in expected_deliverables is part of the deliverable (e.g. "(HTML)" means a valid HTML file, not markdown).`
        : "";
    }
  }
  // Detect file-based format hints from deliverables
  const fileFormats = ["HTML", "JSON", "CSS", "SVG", "XML", "YAML", "CSV", "SQL"];
  const hasFileDeliverable = expected_deliverables.some((d: string) => {
    const formatMatch = d.match(/\(([^)]+)\)\s*$/);
    return formatMatch && fileFormats.some(f => formatMatch[1].toUpperCase().includes(f));
  });

  // P2b: MANDATORY MODEL directive, resolved via the claiming user's
  // model_tier_map override AND the live platform-default setting. Both
  // lookups only run when a tier is set — Auto steps (model_tier null) add no
  // query and no clause (FR-12). ownerUserId (bot-identity mode) takes
  // precedence over userId so a bot acting for a human resolves against the
  // human's map, not the bot's. The two reads are independent, so they run in
  // parallel rather than serially.
  let userModelTierMap: unknown = null;
  let platformDefaults: AgentAwarePlatformModelDefaults = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
  // Auto-switch (card 5d0665a2, AC-2/AC-6/AC-7): the marker lookup only ever
  // runs on the tiered path, alongside the two reads above — Auto steps add
  // no query at all. It is NOT run in parallel with them: readLiveUnavailableModel
  // never throws and always resolves to a value (null on any failure), so
  // there is nothing gained by racing it, and keeping it sequential and last
  // keeps this block easy to reason about as "one extra lookup, one extra
  // input to modelTierClause".
  let unavailableModel: string | null = null;
  if (updated.model_tier) {
    const [{ data: userRow }, resolvedPlatformDefaults] = await Promise.all([
      ctx.supabase
        .from("users")
        .select("model_tier_map")
        .eq("id", ctx.ownerUserId ?? ctx.userId)
        .maybeSingle(),
      getAgentAwarePlatformModelDefaults(ctx.supabase),
    ]);
    userModelTierMap = userRow?.model_tier_map ?? null;
    platformDefaults = resolvedPlatformDefaults;
    unavailableModel = await readLiveUnavailableModel(ctx, updated.idea_id);
  }
  const modelTierInstruction = modelTierClause(updated.model_tier, claimingAgent, userModelTierMap, platformDefaults, unavailableModel, updated.effort_override);
  const codexBaseResolution = claimingAgent === "codex" && updated.model_tier
    ? resolveModelTier(updated.model_tier as "frontier" | "standard" | "cheap", claimingAgent, userModelTierMap, platformDefaults, updated.effort_override)
    : null;
  // Codex's execution object must carry the same switched values the
  // directive above named — never the tier's normal, unswitched pair.
  const codexResolution = codexBaseResolution ? applyModelAvailability(codexBaseResolution, unavailableModel) : null;
  // Is this claim directed at the backup? A Claude or Codex native session subagent's
  // definition pins the tier's NORMAL model (it was built at launch, or by
  // sync_board_agents, from the unswitched resolution), so spawning it would
  // run the step on the very model reported unavailable. While a switch is
  // active the native-subagent note is left out and the step follows the
  // general path, which the MODEL SWITCH directive above points at the backup.
  const tierResolutionForSwitch = unavailableModel && updated.model_tier
    ? resolveModelTier(updated.model_tier as "frontier" | "standard" | "cheap", claimingAgent, userModelTierMap, platformDefaults, updated.effort_override)
    : null;
  const modelSwitched = tierResolutionForSwitch
    ? applyModelAvailability(tierResolutionForSwitch, unavailableModel).switched
    : false;

  // Card 1553d11e: remember what this claim asked for (after any switch to the
  // backup), so completion judges against it and not the settings of that
  // later moment. Best effort; Auto steps have nothing to remember.
  const claimResolution = updated.model_tier
    ? resolveModelTier(updated.model_tier as "frontier" | "standard" | "cheap", claimingAgent, userModelTierMap, platformDefaults, updated.effort_override)
    : null;
  if (claimResolution) {
    const appliedForSnapshot = applyModelAvailability(claimResolution, unavailableModel);
    // The effort saved is the one the model really runs at, which on Antigravity can be lower than the tier's.
    const directedEffort =
      (params.agent ?? "claude") === "antigravity"
        ? antigravityEffortWithin(appliedForSnapshot.directed, claimResolution.effort as AntigravityEffort)
        : claimResolution.effort;
    await saveDirectedSnapshot(ctx, updated.id, { model: appliedForSnapshot.directed, effort: directedEffort });
  }

  // Tasks 59889027 / e16d69e8: an in-app terminal launch defines the board's
  // agents as real subagents (`claude --agents`, or temporary Codex agent-role
  // files — see src/lib/terminal/session-agents.ts). Name the one for this
  // step; a session without it (own terminal, copy-command launch, stale
  // definition) matches nothing and follows the steps above unchanged.
  const nativeSubagent =
    // The definitions only exist for a persona with text, so a skills-only
    // persona has no native subagent to name. An Antigravity helper pins no
    // model, so a switch to the backup only changes what it is handed.
    personaEmbeddable && step.bot_id && matchedBot?.system_prompt && (claimingAgent === "antigravity" || !modelSwitched)
      ? (() => {
          const tier = updated.model_tier as SessionAgentTier | null;
          let resolution = tier
            ? resolveModelTier(tier, claimingAgent, userModelTierMap, platformDefaults, updated.effort_override)
            : null;
          if (resolution && claimingAgent === "antigravity") {
            resolution = { ...resolution, resolved: applyModelAvailability(resolution, unavailableModel).directed };
          }
          return sessionAgentClaimHint({
            bot: {
              id: step.bot_id,
              name: matchedBot.name,
              system_prompt: matchedBot.system_prompt!,
              tool_access: matchedBot.tool_access,
              helper_agents: matchedBot.helper_agents,
            },
            tier,
            model: resolution?.resolved ?? null,
            effort: resolution?.effort ?? null,
            // Names the "-<level>" definition; steps without a level keep the
            // tier's name and tag exactly as before.
            stepEffort: tier && isStepEffort(updated.effort_override) ? updated.effort_override : null,
            // Hashed into the tag, so a session whose skills have changed
            // since launch no longer matches this claim.
            skillsText: skillsSection.text,
            agent: claimingAgent,
            ideaId: step.idea_id,
            stepId: step.id,
          });
        })()
      : null;

  // The persona rides in this reply only when no native helper is named: a
  // named helper's definition already is the persona, so repeating it here only
  // costs every later turn of the session. A session that can't use the helper
  // fetches the same text with get_agent_prompt(agent_id, as_persona: true).
  const personaPromptSent = personaEmbeddable && !nativeSubagent;

  // modelTierInstruction is placed FIRST (Design-Review CONDITION 2) — "" on
  // the Auto path.
  const instruction = buildClaimInstruction({
    agent: claimingAgent,
    taskId: updated.task_id,
    ideaId: updated.idea_id,
    modelTierInstruction,
    personaRef,
    agentIdArg,
    // Same condition as sending available_agents (only when no bot is assigned).
    assigned: !!step.bot_id,
    agentRole: updated.agent_role,
    personaPromptSent,
    personaEmbeddable,
    nativeInstruction: nativeSubagent?.instruction ?? null,
    skillsInstruction: personaPromptSent ? skillsInstruction : "",
    hasWorkToken: !!workTokenPair,
    gated: !!updated.human_check_required,
    priorSteps: prior_steps,
    stepId: updated.id,
    reworkScope: rework_instructions?.scope ?? null,
    hasOwnLastList: !!rework_instructions?.own_last_list,
    savedOutputChars: step.status === "in_progress" && step.output ? step.output.length : 0,
    approvalNotesCount: approval_notes.length,
    personaCarriesProtectRule,
    deliverablesBlock,
    fileDeliverable: hasFileDeliverable,
  });

  return {
    done: false,
    // Early in the response: the session transcript must record the marker
    // inside it even if a long claim is cut short there.
    ...usageFieldsForClaim(claimingAgent, newUsageMarker()),
    step: {
      id: updated.id,
      task_id: updated.task_id,
      idea_id: updated.idea_id,
      // Nothing in a Claude hand-off reads the run id, status or start time, so
      // a Claude claim leaves them out (Codex and Antigravity are unchanged).
      ...(claimingAgent === "claude" ? {} : { run_id: updated.run_id }),
      title: updated.title,
      description: updated.description,
      agent_role: updated.agent_role,
      bot_id: updated.bot_id,
      human_check_required: updated.human_check_required,
      ...(claimingAgent === "claude" ? {} : { status: updated.status }),
      step_order: updated.step_order,
      ...(claimingAgent === "claude" ? {} : { started_at: updated.started_at }),
      model_tier: updated.model_tier,
      ...(updated.effort_override ? { effort: updated.effort_override } : {}),
    },
    claim_token,
    work_token: workTokenPair?.token ?? null,
    ...(claimingAgent === "codex" ? {
      execution: {
        agent: "codex" as const,
        mode: "subagent" as const,
        fork_turns: "none" as const,
        model: codexResolution?.directed ?? null,
        reasoning_effort: codexBaseResolution?.effort ?? null,
        fallback_model: codexResolution?.fallback ?? null,
        reporting_source: "accepted_launch_configuration" as const,
      },
    } : {}),
    ...(personaPromptSent
      ? {
          persona_prompt: personaPrompt,
          persona_name: matchedBot!.name,
          persona_role: matchedBot!.role,
        }
      : {}),
    ...(nativeSubagent
      ? {
          native_subagent: {
            name: nativeSubagent.name,
            tag: nativeSubagent.tag,
            // The model and effort to pass on the Agent tool every time (the
            // same values as the required-model clause). Absent on an Auto step.
            // Claude only: Codex's own spawn path is unchanged.
            ...(claimingAgent === "claude" && nativeSubagent.spawnModel ? { spawn_model: nativeSubagent.spawnModel } : {}),
            ...(claimingAgent === "claude" && nativeSubagent.spawnEffort ? { spawn_effort: nativeSubagent.spawnEffort } : {}),
          },
        }
      : {}),
    instruction,
    // Sent once; the instruction only points at it.
    rework_instructions,
    ...(step.status === "in_progress" && step.output ? { saved_output_chars: step.output.length } : {}),
    // The pool is only needed to pick an agent for a step with none assigned.
    ...(step.bot_id ? {} : { available_agents }),
    // Earlier steps' write-ups are fetched by the helper: get_task(step_ids).
    prior_steps,
    approval_notes,
    expected_deliverables,
  };
}

// --- Complete Step ---

export const completeStepSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID"),
  claim_token: z
    .string()
    .optional()
    .describe(
      "The one-time claim token returned by claim_next_step for this step. Proves you are the claimer. If lost, call claim_next_step to re-claim and receive a fresh token."
    ),
  output: z.string().max(50000).optional().describe("Omit this when the step's helper saved its write-up with save_step_output (the normal case): the saved write-up is what gets stored, and a pasted one is ignored. Pass it only when nothing was saved (no helper ran the step, an inline run, or the helper could not save). Never pass a summary here. The stored write-up is how later steps receive context: they read it with get_task and step_ids (claim_next_step lists earlier steps in `prior_steps`). Reference uploaded attachments by their exact filename — the UI renders them as clickable links."),
  // OQ1 (docs/design-platform-model-defaults.html §5): relaxed from a fixed
  // enum to a free string so a novel platform-default model family (no schema
  // change) can be honestly self-reported. Soft-validated by
  // resolveTierAdherence against whatever's actually resolved for the tier —
  // unrecognised values are never rejected here, just logged if they mismatch.
  model_used: z.string().max(40).optional()
    .describe("Self-reported: the Task-tool model alias this step's subagent actually ran on (or, on a step the board re-ran on the backup, that backup; or \"unknown\"/\"other\"). Omit if you don't know. Free text — a platform default can be a novel model family. VibeCodes records this to report tier adherence — it is not verified."),
  // Codex model-tier task (FR-8): effort is a SEPARATE first-class field from
  // model_used, not folded into it — stored in its own column
  // (reasoning_effort_used, migration 00171), never widening model_used's
  // 40-char cap. Unlike model_used, effort is a fixed enum (Nick's
  // approval-gate note 2 / FR-6) — the union of both agents' ladders.
  reasoning_effort_used: z.enum([...REASONING_EFFORT_LEVELS, "unknown"]).optional()
    .describe("Self-reported: the reasoning-effort level this step's subagent/session actually ran with (Claude: 'low'/'medium'/'high'/'xhigh'/'max'; Codex: 'minimal'/'low'/'medium'/'high'/'xhigh'; Antigravity: 'low'/'medium'/'high'/'xhigh', the effort named at hand-off; or \"unknown\"). Omit if you don't know. On a step with no model_tier, Claude omits it; Codex reports the effort the session actually ran with. VibeCodes records this to report tier adherence — it is not verified."),
  // Which CLI executed this step — mirrors claim_next_step's `agent`.
  // Defaults to "claude" when omitted, matching whichever agent claimed the
  // step by default. Used only to pick the right side of the tier's
  // agent-aware resolution for adherence — never persisted as its own
  // column (self-reported telemetry, same posture as model_used).
  agent: z.enum(["claude", "codex", "antigravity"]).optional()
    .describe("Which CLI actually ran this step: 'claude' (default), 'codex' or 'antigravity'. Used to resolve tier adherence against the right agent's configured model/effort. Omit for Claude."),
  persona_used: z.enum(["verbatim", "adapted", "none"]).optional()
    .describe(
      "Self-reported: how faithfully this step's subagent used the assigned persona_prompt from claim_next_step. " +
      "'verbatim' = spawned on persona_prompt unchanged. " +
      "'adapted' = used the persona but edited, trimmed, summarised, or merged it. " +
      "'none' = did not use the persona prompt. " +
      "Omit if there was no assigned persona or you don't know. VibeCodes records this as an adherence signal — not verified, never blocks completion."
    ),
  subagent_type: z.string().max(100).optional()
    .describe(
      "The subagent type you actually spawned for this step (for example \"vc-planner-54dc8eca-frontier\" or \"general-purpose\"). " +
      "REQUIRED with persona_used \"verbatim\" when the claim named a native subagent (the call is rejected without it). If it is not the board-named agent for this step (a vc-<role>-<that agent's id>-… name), \"verbatim\" is recorded as \"adapted\", so the board shows the step did not run in its assigned agent. Omit when no subagent was spawned."
    ),
  skills_used: z.array(z.string()).optional()
    .describe(
      "Ignored. VibeCodes records which skills it sent at claim time, so there is nothing to report here; the parameter is still accepted so existing callers don't break."
    ),
  usage: stepUsageParam,
  usage_unavailable: usageUnavailableParam,
  from_session: finishingSessionParam,
});

/**
 * The step row a write tool hands back: everything except the write-up, which
 * the caller already holds. `output_chars` says how much was saved so the
 * caller can tell a save worked without receiving it again.
 */
export function savedStep<T extends { output?: string | null }>(step: T) {
  const { output, ...rest } = step;
  return { ...rest, output_chars: typeof output === "string" ? output.length : 0 };
}

export async function completeStep(
  ctx: McpContext,
  params: z.infer<typeof completeStepSchema>
) {
  // Fetch current step (include claim_token_hash + bot_id for the two-layer check;
  // model_tier for P2c tier-adherence computation below)
  const { data: step, error: fetchError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, run_id, idea_id, title, human_check_required, status, bot_id, agent_role, claim_token_hash, model_tier, effort_override, output, attested_agent_type, claim_count")
    .eq("id", params.step_id)
    .single();

  if (fetchError || !step) throw new Error(`Step not found: ${params.step_id}`);

  // Capability check (docs/claim-token-protocol-design.html §2). Never
  // mutates state on failure — an error is never a state change; deliberate
  // redo stays a reviewer decision via fail_step cascade. The former Layer 2
  // persona-consistency warning was deleted (docs/agent-voice-comments-design.html
  // §4.2): it compared the step's bot against the connection's ambient
  // identity slot, which the protocol now guarantees is never populated — a
  // constant, not a drift signal. Attribution below is unchanged.

  // err-6: a work_token (wt_…) was presented here instead of a claim_token —
  // name the mix-up rather than falling through to the generic mismatch.
  if (params.claim_token?.startsWith("wt_")) {
    logger.warn("claim token rejected", {
      tool: "complete_step",
      reason: "work_token_in_completion_tool",
      stepId: params.step_id,
      callerUserId: ctx.userId,
      ownerUserId: ctx.ownerUserId,
    });
    throw new Error(WORK_TOKEN_IN_COMPLETION_TOOL_MESSAGE);
  }

  if (!verifyClaimToken(step.claim_token_hash, params.claim_token)) {
    logger.warn("claim token rejected", {
      tool: "complete_step",
      reason: "invalid_or_missing_claim_token",
      stepId: params.step_id,
      callerUserId: ctx.userId,
      ownerUserId: ctx.ownerUserId,
    });
    throw new Error(
      "This step isn't claimed by you. Call claim_next_step to (re)claim it — " +
      "you'll receive a claim_token to pass to complete_step."
    );
  }

  // Card 1160: a step over its try limit cannot be finished by an AI; it is
  // stopped and waits for the person (retry_step on their say-so, or Retry on the card).
  const usedTries = (step as { claim_count?: number | null }).claim_count ?? 0;
  if (usedTries > MAX_STEP_CLAIMS) {
    const stepRow = step as { id: string; title?: string; run_id: string | null; idea_id: string | null };
    const reason = await stopStepAtLimit(
      ctx,
      { id: stepRow.id, title: stepRow.title ?? "this step", run_id: stepRow.run_id, idea_id: stepRow.idea_id },
      usedTries,
      params.step_id
    );
    throw new Error(
      `${reason} Nothing was completed. Do not claim or start any step on this card. Tell the user in plain words and ask if they want another go. Only on their yes in chat, call retry_step on that step (never on your own).`
    );
  }

  // Which write-up is stored (card 5e654dd1, stage 3). A helper's saved
  // write-up (save_step_output) wins over anything pasted here, so a session's
  // shortened copy can never overwrite the full one. With nothing saved, a
  // passed output is stored as before (sessions in flight, inline runs, Codex
  // children without board tools). With neither, refuse before any write: the
  // step stays in progress and the tokens stay valid.
  const nativeNamed = await personaReportNativeNamed(ctx, step, params);

  const savedOutput = typeof step.output === "string" && step.output.trim() !== "" ? step.output : null;
  const passedOutput = typeof params.output === "string" && params.output.trim() !== "" ? params.output : null;
  if (!savedOutput && !passedOutput) {
    throw new Error(
      "Nothing is saved for this step yet. Ask the helper to save its write-up with save_step_output " +
      "(resume it if it has finished), or pass output if no helper ran this step. Nothing was changed."
    );
  }
  const outputSource: "saved" | "passed" = savedOutput ? "saved" : "passed";
  const passedOutputIgnored = !!savedOutput && !!passedOutput;
  // A passed write-up that differs from the saved one is not thrown away (for
  // example a revision handed back after the helper was steered, without a
  // re-save): keep it as an 'output' comment by the step's agent first.
  const keepIgnoredPassed =
    passedOutputIgnored && passedOutput!.trim() !== savedOutput!.trim();

  // Attribute the completion to the persona the claim token was minted for.
  const attributedTo = step.bot_id ?? ctx.userId;

  // Determine new status: awaiting_approval if human check required, else completed
  const newStatus = step.human_check_required ? "awaiting_approval" : "completed";

  if (keepIgnoredPassed) {
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: attributedTo,
      type: "output",
      content: passedOutput!,
    });
  }

  // P2c: resolve executed_model/reasoning_effort_used/tier_honored from the
  // self-reported model_used/reasoning_effort_used (Codex model-tier task
  // FR-8: agent-aware). Only run the user-map + live-platform-default reads
  // when actually needed for resolution — a tier is set AND a concrete
  // (non-"unknown") model_used was passed. No query on the Auto path or when
  // model_used is omitted/"unknown".
  const completingAgent: AgentKind = params.agent ?? "claude";
  let userModelTierMap: unknown = null;
  let platformDefaults: AgentAwarePlatformModelDefaults = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
  // Card 1553d11e: the model that really ran, measured from the reported
  // token rows, beats what the session says it used. Claude and Antigravity
  // only: Codex reports no measured rows.
  const measuredModel = completingAgent === "claude" ? mainMeasuredModel(parseReportedUsage(params.usage)) : null;
  const measuredAntigravity =
    completingAgent === "antigravity" ? mainMeasuredAntigravityId(parseReportedUsage(params.usage)) : null;
  const modelForAdherence = measuredModel ?? measuredAntigravity ?? params.model_used;
  const directedSnapshot = step.model_tier && modelForAdherence ? await readDirectedSnapshot(ctx, params.step_id) : null;
  if (step.model_tier && modelForAdherence && modelForAdherence !== "unknown") {
    const [{ data: userRow }, resolvedPlatformDefaults] = await Promise.all([
      ctx.supabase
        .from("users")
        .select("model_tier_map")
        .eq("id", ctx.ownerUserId ?? ctx.userId)
        .maybeSingle(),
      getAgentAwarePlatformModelDefaults(ctx.supabase),
    ]);
    userModelTierMap = userRow?.model_tier_map ?? null;
    platformDefaults = resolvedPlatformDefaults;
  }
  const { executedModel, executedEffort, tierHonored } = resolveTierAdherence(
    step.model_tier,
    completingAgent,
    modelForAdherence,
    params.reasoning_effort_used,
    userModelTierMap,
    platformDefaults,
    step.effort_override,
    directedSnapshot,
    measuredAntigravity !== null
  );

  // Persona attestation (design §A4/A6) — mirrors resolveTierAdherence: omitted
  // persona_used -> both NULL (not reported, not a violation).
  const { personaUsed, personaHonored } = resolvePersonaAdherence(params.persona_used, params.subagent_type, step.bot_id, nativeNamed);
  const ranInOwnAgentValue = await ranInOwnAgentFor(ctx, step, completingAgent, nativeNamed);

  // Card 1553d11e: a reported model is never taken as proof that a model is
  // down. A self-reported backup with no switch directed by VibeCodes is only a
  // mismatch (judged above, flagged below). The board's "unavailable" marker is
  // written only by fail_step with model_unavailable: true.

  // Token is single-use: clear both hashes as part of completion (design
  // §1.2 — work_token_hash is cleared everywhere claim_token_hash is).
  const updateFields: Record<string, unknown> = {
    status: newStatus,
    claimed_by: attributedTo,
    claim_token_hash: null,
    work_token_hash: null,
    executed_model: executedModel,
    reasoning_effort_used: executedEffort,
    tier_honored: tierHonored,
    persona_used: personaUsed,
    persona_honored: personaHonored,
    ran_in_own_agent: ranInOwnAgentValue,
  };
  if (outputSource === "passed") updateFields.output = passedOutput;
  if (newStatus === "completed") updateFields.completed_at = new Date().toISOString();

  let completeQuery = ctx.supabase
    .from("task_workflow_steps")
    .update(updateFields)
    .eq("id", params.step_id)
    .eq("status", "in_progress");
  // Relying on the saved write-up: also require that one is still there.
  if (outputSource === "saved") completeQuery = completeQuery.not("output", "is", null);
  // Storing a passed write-up: only if nothing was saved meanwhile.
  else completeQuery = completeQuery.is("output", null);
  const { data: updated, error: updateError } = await completeQuery
    .select("id, task_id, run_id, title, agent_role, status, output, completed_at, model_tier, executed_model, reasoning_effort_used, tier_honored, persona_used, persona_honored, ran_in_own_agent, skills_used")
    .maybeSingle();

  if (updateError) throw new Error(`Failed to complete step: ${updateError.message}`);
  if (!updated) {
    throw new Error(
      outputSource === "passed"
        ? "Step is no longer in progress, or the helper saved a write-up while you were completing it — call complete_step again."
        : "Step is no longer in progress — it may have been modified by another agent"
    );
  }

  // Card ba37039b: this attempt's token use, for the admin step report.
  await recordStepUsage(ctx, step, newStatus, params.usage, params.usage_unavailable, completingAgent);

  // Touch board_tasks so Realtime fires before denormalized counts arrive
  await touchBoardTask(ctx, updated.task_id);

  // Remember which in-app tab ran this step (card 5f769707). Never throws.
  await recordCardSession(ctx, { id: updated.task_id, idea_id: step.idea_id }, params.from_session);

  // P2c FR-12 (Design-Review CONDITION 4): dishonored tiers are signalled, never
  // blocked — a logger.warn for ops-side aggregation, AND an auto step comment
  // (plain 'comment' type, not 'failure') so the mismatch is visible in-product.
  // Honored/unknown completions post nothing.
  const noticeResolution = tierHonored === false
    ? resolveModelTier(step.model_tier as "frontier" | "standard" | "cheap", completingAgent, userModelTierMap, platformDefaults, step.effort_override)
    : null;
  const modelNotice = tierHonored === false
    ? completingAgent === "antigravity"
      ? antigravityNoticeFor(measuredAntigravity, directedSnapshot, noticeResolution)
      : modelNoticeFor(measuredModel, directedSnapshot, noticeResolution)
    : null;
  if (tierHonored === false) {
    const resolution = resolveModelTier(step.model_tier as "frontier" | "standard" | "cheap", completingAgent, userModelTierMap, platformDefaults, step.effort_override);
    logger.warn("workflow step tier dishonored", {
      stepId: params.step_id,
      tier: step.model_tier,
      agent: completingAgent,
      directed: directedSnapshot?.model || resolution?.resolved,
      directedEffort: (directedSnapshot?.model ? directedSnapshot.effort : null) || resolution?.effort,
      fallback: resolution?.fallback,
      executed: executedModel,
      executedEffort,
      ownerUserId: ctx.ownerUserId,
    });
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: attributedTo,
      type: "comment",
      // Nick's gate note 4: name the LIVE platform default (the one just read
      // above), never a stale hard-coded constant, so this comment can't drift
      // from what the admin actually configured. Codex model ids are never
      // capitalized (reviewer build condition) — tierMismatchSentence's
      // `agent` argument gates that.
      // Card 1553d11e: when the measured model differs from what was asked, say
      // so in the approved plain wording (still one comment per attempt).
      content: modelNotice
        ? modelNotice.comment
        : tierMismatchSentence(
            step.model_tier as string,
            executedModel as string,
            directedSnapshot?.model || platformDefaults.defaults[step.model_tier as "frontier" | "standard" | "cheap"]?.[completingAgent]?.model,
            completingAgent
          ),
    });
  }

  // Compliance alert to the idea owner (docs/design-compliance-alerts.html) —
  // fires on either an honored-false tier or persona; no-ops otherwise. Uses
  // the tierHonored/personaHonored locals already computed above.
  await notifyComplianceViolation(ctx, {
    ideaId: step.idea_id,
    taskId: updated.task_id,
    tierHonored,
    personaHonored,
    ranInOwnAgent: ranInOwnAgentValue,
    agentRole: step.agent_role,
  });

  // Check if all steps in the run are done
  let runComplete = false;
  if (step.run_id && newStatus === "completed") {
    runComplete = await completeRunAndMoveCard(ctx, step.run_id, updated.task_id, step.idea_id);
  }

  // Card 688: a step waiting for the user's approval shows a bar under the tab
  // that ran it. Needs the session proof; never throws.
  const approvalNotice =
    newStatus === "awaiting_approval"
      ? await raiseApprovalNotice(
          ctx,
          { id: updated.id, task_id: updated.task_id, idea_id: step.idea_id, title: updated.title },
          params.from_session
        )
      : { shown: false };

  return {
    step: savedStep(updated),
    run_complete: runComplete,
    ...(runComplete && (await workflowFinishedReply(ctx, updated.task_id, params.from_session))),
    status: newStatus,
    output_source: outputSource,
    ...(modelNotice && { model_notice: modelNotice.notice }),
    ...(passedOutputIgnored && { passed_output_ignored: true }),
    ...(newStatus === "awaiting_approval" && {
      message: "This step is now awaiting human approval. STOP here — do NOT call approve_step yourself. Show the user the helper's summary (the full write-up is on the board; fetch it with get_task step_ids only if they ask) and wait for them to explicitly instruct you to approve it." +
        (approvalNotice.shown ? ` ${APPROVAL_SHOWN_SENTENCE}` : ""),
    }),
  };
}

// --- Save Step Output (the helper's own write-up) ---

export const saveStepOutputSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID (the one you are working on)"),
  work_token: z
    .string()
    .min(1)
    .describe("The wt_… work token you were given for this step. Not the ct_… claim token."),
  output: z
    .string()
    .min(1)
    .max(50000)
    .refine((v) => v.trim().length > 0, "output must not be blank")
    .describe(
      "Your full write-up for this step, 1 to 50,000 characters. Anything bigger goes in a file under docs/ and you save a summary plus the file path. A second save replaces the first."
    ),
});

/**
 * The helper saves its own full write-up on its step (card 5e654dd1, stage 3),
 * so it never has to pass through the orchestrating session. Accepted only with
 * the step's current work_token while the step is in progress; the claim_token
 * still alone completes, fails or approves a step.
 */
export async function saveStepOutput(
  ctx: McpContext,
  params: z.infer<typeof saveStepOutputSchema>
) {
  const step = await verifyStepWorkToken(ctx, "save_step_output", params.step_id, params.work_token, {
    withOutput: true,
  });

  // Card 1160: a write-up saved when the step already holds one is another
  // try (the helper re-running inside one open step). The first save of a
  // start is free: a send-back or reset clears the output. Over the limit, the
  // step is stopped exactly as claim_next_step stops it and nothing is saved.
  const hasEarlierWriteUp = typeof step.output === "string" && step.output.trim() !== "";
  let nextCount: number | null = null;
  if (hasEarlierWriteUp) {
    const { data: counted } = await ctx.supabase
      .from("task_workflow_steps")
      .select("claim_count, run_id, idea_id, title")
      .eq("id", params.step_id)
      .maybeSingle();
    const tries = ((counted as { claim_count?: number | null } | null)?.claim_count ?? 0) + 1;
    if (tries > MAX_STEP_CLAIMS) {
      const reason = await stopStepAtLimit(
        ctx,
        {
          id: params.step_id,
          title: (counted as { title?: string } | null)?.title ?? "this step",
          run_id: (counted as { run_id?: string | null } | null)?.run_id ?? null,
          idea_id: (counted as { idea_id?: string | null } | null)?.idea_id ?? null,
        },
        tries - 1,
        step.task_id
      );
      await touchBoardTask(ctx, step.task_id);
      throw new Error(
        `${reason} Nothing was saved. If you are the working subagent, stop now and tell your orchestrator; do not start another round.`
      );
    }
    nextCount = tries;
  }

  // One guarded write: a re-claim or completion between the check above and
  // here changes the status or the token hash, so an old helper can't overwrite.
  const { data: updated, error } = await ctx.supabase
    .from("task_workflow_steps")
    .update(nextCount === null ? { output: params.output } : { output: params.output, claim_count: nextCount })
    .eq("id", params.step_id)
    .eq("status", "in_progress")
    .eq("work_token_hash", hashClaimToken(params.work_token))
    .select("id, task_id")
    .maybeSingle();

  if (error) throw new Error(`Failed to save the write-up: ${error.message}`);
  if (!updated) {
    logger.warn("work token rejected", {
      tool: "save_step_output",
      reason: "lost_race_after_check",
      stepId: params.step_id,
      callerUserId: ctx.userId,
      ownerUserId: ctx.ownerUserId,
    });
    throw new Error(
      "The step was re-claimed or finished while saving, so nothing was saved. If you are the working " +
        "subagent, stop and report back to your orchestrator."
    );
  }

  // Touch board_tasks so the board refreshes.
  await touchBoardTask(ctx, updated.task_id);

  return {
    saved: true,
    step_id: params.step_id,
    output_chars: params.output.length,
    replaced_previous: typeof step.output === "string" && step.output.length > 0,
  };
}

// --- Fail Step ---

export const failStepSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID"),
  claim_token: z
    .string()
    .optional()
    .describe(
      "The one-time claim token returned by claim_next_step for this step. Not needed when rejecting an awaiting_approval step (human gate)."
    ),
  output: z.string().max(10000).optional().describe(
    "Failure reason or error details (use `output`, not `reason`). Stored on the step's `output` column and auto-posted as a 'failure' comment. When cascade rejection is used and this step is re-claimed, this text is returned as `rework_instructions` to give the next agent context for retry. On an in-progress step you may omit it when the helper saved its write-up with save_step_output: the saved write-up is then used as the failure text."
  ),
  // OQ1 (docs/design-platform-model-defaults.html §5): relaxed from a fixed
  // enum to a free string so a novel platform-default model family (no schema
  // change) can be honestly self-reported. Soft-validated by
  // resolveTierAdherence against whatever's actually resolved for the tier —
  // unrecognised values are never rejected here, just logged if they mismatch.
  model_used: z.string().max(40).optional()
    .describe("Self-reported: the Task-tool model alias this step's subagent actually ran on (or, on a step the board re-ran on the backup, that backup; or \"unknown\"/\"other\"). Omit if you don't know. Free text — a platform default can be a novel model family. VibeCodes records this to report tier adherence — it is not verified."),
  // Codex model-tier task (FR-8): effort is a SEPARATE first-class field from
  // model_used, not folded into it — stored in its own column
  // (reasoning_effort_used, migration 00171), never widening model_used's
  // 40-char cap. Unlike model_used, effort is a fixed enum (Nick's
  // approval-gate note 2 / FR-6) — the union of both agents' ladders.
  reasoning_effort_used: z.enum([...REASONING_EFFORT_LEVELS, "unknown"]).optional()
    .describe("Self-reported: the reasoning-effort level this step's subagent/session actually ran with (Claude: 'low'/'medium'/'high'/'xhigh'/'max'; Codex: 'minimal'/'low'/'medium'/'high'/'xhigh'; Antigravity: 'low'/'medium'/'high'/'xhigh', the effort named at hand-off; or \"unknown\"). Omit if you don't know. On a step with no model_tier, Claude omits it; Codex reports the effort the session actually ran with. VibeCodes records this to report tier adherence — it is not verified."),
  // Which CLI executed this step — mirrors claim_next_step's `agent`.
  // Defaults to "claude" when omitted, matching whichever agent claimed the
  // step by default. Used only to pick the right side of the tier's
  // agent-aware resolution for adherence — never persisted as its own
  // column (self-reported telemetry, same posture as model_used).
  agent: z.enum(["claude", "codex", "antigravity"]).optional()
    .describe("Which CLI actually ran this step: 'claude' (default), 'codex' or 'antigravity'. Used to resolve tier adherence against the right agent's configured model/effort. Omit for Claude."),
  persona_used: z.enum(["verbatim", "adapted", "none"]).optional()
    .describe(
      "Self-reported: how faithfully this step's subagent used the assigned persona_prompt from claim_next_step. " +
      "'verbatim' = spawned on persona_prompt unchanged. " +
      "'adapted' = used the persona but edited, trimmed, summarised, or merged it. " +
      "'none' = did not use the persona prompt. " +
      "Omit if there was no assigned persona or you don't know. VibeCodes records this as an adherence signal — not verified, never blocks completion."
    ),
  subagent_type: z.string().max(100).optional()
    .describe(
      "The subagent type you actually spawned for this step (for example \"vc-planner-54dc8eca-frontier\" or \"general-purpose\"). " +
      "REQUIRED with persona_used \"verbatim\" when the claim named a native subagent (the call is rejected without it). If it is not the board-named agent for this step (a vc-<role>-<that agent's id>-… name), \"verbatim\" is recorded as \"adapted\", so the board shows the step did not run in its assigned agent. Omit when no subagent was spawned."
    ),
  skills_used: z.array(z.string()).optional()
    .describe(
      "Ignored. VibeCodes records which skills it sent at claim time, so there is nothing to report here; the parameter is still accepted so existing callers don't break."
    ),
  usage: stepUsageParam,
  usage_unavailable: usageUnavailableParam,
  // Auto-switch (card 5d0665a2). UX Design §2b wording, verbatim.
  model_unavailable: z.boolean().optional()
    .describe(
      "Set true ONLY when the step failed because the directed model could not be reached — out of credits, overloaded, rate-limited, or not on this plan. Never for ordinary failures (a bug, a bad prompt, a failing test). When true, the step returns to pending and is automatically re-run on the tier's configured backup model, and later steps on this board are steered away from the unavailable model until midnight UTC. At most once per step: a second model-unavailable failure leaves the step failed. Ignored for steps with no model tier and for awaiting_approval rejections."
    ),
  reset_to_step_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Cascade rejection: reset all steps from this step onward back to pending, allowing the workflow to be reworked from that point. The workflow run stays 'running' (not failed). Without this parameter, the workflow run is marked as 'failed' and stops entirely. Typically set to the ID of the step that produced the bad output."
    ),
});

export async function failStep(
  ctx: McpContext,
  params: z.infer<typeof failStepSchema>
) {
  // Fetch current step (include claim_token_hash + bot_id for the two-layer check;
  // model_tier for P2c tier-adherence computation below)
  const { data: step, error: fetchError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, run_id, step_order, idea_id, bot_id, agent_role, status, claim_token_hash, model_tier, effort_override, output, attested_agent_type")
    .eq("id", params.step_id)
    .single();

  if (fetchError || !step) throw new Error(`Step not found: ${params.step_id}`);

  // Capability check, mirroring complete_step. Skipped for awaiting_approval
  // steps — humans reject those regardless of bot_id/token, and they hold no
  // claim token (design §3d boundary). Never mutates state on failure. The
  // former persona-consistency warning was deleted alongside complete_step's
  // (docs/agent-voice-comments-design.html §4.2) — see that function's
  // comment for why.
  if (step.status !== "awaiting_approval") {
    // err-6: a work_token (wt_…) was presented here instead of a claim_token.
    if (params.claim_token?.startsWith("wt_")) {
      logger.warn("claim token rejected", {
        tool: "fail_step",
        reason: "work_token_in_completion_tool",
        stepId: params.step_id,
        callerUserId: ctx.userId,
        ownerUserId: ctx.ownerUserId,
      });
      throw new Error(WORK_TOKEN_IN_COMPLETION_TOOL_MESSAGE);
    }

    if (!verifyClaimToken(step.claim_token_hash, params.claim_token)) {
      logger.warn("claim token rejected", {
        tool: "fail_step",
        reason: "invalid_or_missing_claim_token",
        stepId: params.step_id,
        callerUserId: ctx.userId,
        ownerUserId: ctx.ownerUserId,
      });
      throw new Error(
        "This step isn't claimed by you. Call claim_next_step to (re)claim it — " +
        "you'll receive a claim_token to pass to fail_step."
      );
    }
  }

  const nativeNamed = step.status === "awaiting_approval" ? false : await personaReportNativeNamed(ctx, step, params);

  const savedOutput = typeof step.output === "string" && step.output.trim() !== "" ? step.output : null;

  // Attribute this failure to the persona the claim token was minted for
  // (falls back to the caller for awaiting_approval rejections, where bot_id
  // may still be set but the human gate owns the decision).
  const attributedTo = step.status !== "awaiting_approval" && step.bot_id ? step.bot_id : ctx.userId;

  // P2c: resolve executed_model/reasoning_effort_used/tier_honored from the
  // self-reported model_used/reasoning_effort_used (same rules as
  // complete_step — see resolveTierAdherence). Only run the user-map +
  // live-platform-default reads when a tier is set AND a concrete
  // (non-"unknown") model_used was passed.
  const failingAgent: AgentKind = params.agent ?? "claude";
  let userModelTierMap: unknown = null;
  let platformDefaults: AgentAwarePlatformModelDefaults = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS;
  // Auto-switch (card 5d0665a2): also load the map + live platform defaults
  // when a rescue is potentially in play — the rescue has to name the tier's
  // configured backup, and an orchestrator reporting an unreachable model has
  // no model_used to give (that's the whole point of the flag).
  const modelUnavailableFlagged = params.model_unavailable === true;
  // Card 1553d11e: as in complete_step, the measured model beats the report.
  // A human rejecting an awaiting_approval step ran no helper, so no usage.
  const measuredModel = failingAgent === "claude" && step.status === "in_progress"
    ? mainMeasuredModel(parseReportedUsage(params.usage))
    : null;
  const measuredAntigravity = failingAgent === "antigravity" && step.status === "in_progress"
    ? mainMeasuredAntigravityId(parseReportedUsage(params.usage))
    : null;
  const modelForAdherence = measuredModel ?? measuredAntigravity ?? params.model_used;
  const directedSnapshot = step.model_tier && modelForAdherence ? await readDirectedSnapshot(ctx, params.step_id) : null;
  if (step.model_tier && ((modelForAdherence && modelForAdherence !== "unknown") || modelUnavailableFlagged)) {
    const [{ data: userRow }, resolvedPlatformDefaults] = await Promise.all([
      ctx.supabase
        .from("users")
        .select("model_tier_map")
        .eq("id", ctx.ownerUserId ?? ctx.userId)
        .maybeSingle(),
      getAgentAwarePlatformModelDefaults(ctx.supabase),
    ]);
    userModelTierMap = userRow?.model_tier_map ?? null;
    platformDefaults = resolvedPlatformDefaults;
  }
  const { executedModel, executedEffort, tierHonored } = resolveTierAdherence(
    step.model_tier,
    failingAgent,
    modelForAdherence,
    params.reasoning_effort_used,
    userModelTierMap,
    platformDefaults,
    step.effort_override,
    directedSnapshot,
    measuredAntigravity !== null
  );

  // Persona attestation (design §A4/A6) — mirrors resolveTierAdherence: omitted
  // persona_used -> both NULL (not reported, not a violation).
  const { personaUsed, personaHonored } = resolvePersonaAdherence(params.persona_used, params.subagent_type, step.bot_id, nativeNamed);
  // Only a step that was running has an agent report to turn into a result; a
  // rejection of a finished (awaiting_approval) step leaves the earlier result as it was.
  const ranInOwnAgentValue: RanInOwnAgent | null =
    step.status === "in_progress" ? await ranInOwnAgentFor(ctx, step, failingAgent, nativeNamed) : null;

  // Auto-switch, rescue half (card 5d0665a2, AC-1). Never for awaiting_approval
  // rejections (human gate — UX Design §2b) or Auto steps (no tier to resolve
  // a backup for). model_unavailable_at is read from the row as it stood
  // BEFORE this write: already set means this step has had its one rescue,
  // EVER — a second failure is a real failure, not a second bounce.
  const rescueEligible = modelUnavailableFlagged && step.status === "in_progress" && !!step.model_tier;

  // AC-7: the guard read is separate from the initial step fetch and never
  // throws — on a DB without migration 00195 this must degrade to "can't
  // rescue" (ordinary fail, exactly as on master), not break fail_step for
  // everyone.
  let stepUnavailableAt: string | null = null;
  let markerReadOk = true;
  if (rescueEligible) {
    try {
      const { data: markerRow, error: markerReadError } = await ctx.supabase
        .from("task_workflow_steps")
        .select("model_unavailable_at")
        .eq("id", params.step_id)
        .maybeSingle();
      if (markerReadError) {
        markerReadOk = false;
        logger.warn("model-availability rescue-guard read failed in fail_step — falling back to ordinary failure", {
          stepId: params.step_id,
          error: markerReadError.message,
        });
      } else {
        stepUnavailableAt = markerRow?.model_unavailable_at ?? null;
      }
    } catch (err) {
      markerReadOk = false;
      logger.warn("model-availability rescue-guard read threw in fail_step — falling back to ordinary failure", {
        stepId: params.step_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const canRescue = rescueEligible && markerReadOk;
  const rescueDecision = canRescue
    ? shouldRescueStep(params.model_unavailable, stepUnavailableAt !== null)
    : { rescue: false, reason: "not-a-model-failure" as const };

  // Applied against the LIVE marker (same lookup claim_next_step used to
  // build this claim's directive) so the model named here is whichever one
  // this claim was ACTUALLY directed at — the tier's normal model on a first
  // failure, or the backup on a second failure after an earlier rescue
  // (Design Review note 2: the second-failure comment must name the backup,
  // not the unswitched primary).
  let rescueResolution: { unavailableModel: string; backupModel: string } | null = null;
  if (canRescue) {
    const baseResolution = resolveModelTier(step.model_tier as "frontier" | "standard" | "cheap", failingAgent, userModelTierMap, platformDefaults, step.effort_override);
    if (baseResolution) {
      const liveUnavailable = await readLiveUnavailableModel(ctx, step.idea_id);
      const applied = applyModelAvailability(baseResolution, liveUnavailable);
      rescueResolution = { unavailableModel: applied.directed, backupModel: applied.fallback };
    }
  }

  // AC-7: for an intended rescue, write the marker FIRST as a guarded,
  // best-effort update — only flip the step to pending if that write
  // actually succeeded. Otherwise the rescue-once guard could be bypassed
  // (a step rescued but never marked could be rescued again) on a DB
  // without migration 00195, so an intended rescue falls back to an
  // ordinary failure instead.
  let actuallyRescue = false;
  if (rescueDecision.rescue && rescueResolution) {
    try {
      const { error: markerWriteError } = await ctx.supabase
        .from("task_workflow_steps")
        .update({
          model_unavailable_at: new Date().toISOString(),
          model_unavailable_model: rescueResolution.unavailableModel,
        })
        .eq("id", params.step_id);
      if (markerWriteError) {
        logger.warn("model-availability marker write failed before rescue in fail_step — falling back to ordinary failure", {
          stepId: params.step_id,
          error: markerWriteError.message,
        });
      } else {
        actuallyRescue = true;
      }
    } catch (err) {
      logger.warn("model-availability marker write threw before rescue in fail_step — falling back to ordinary failure", {
        stepId: params.step_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // The failure text. A helper's saved write-up (in-progress steps only, and
  // never on the model-unavailable rescue, where the model failed rather than
  // the work) stands in when none is passed; on an awaiting_approval step the
  // saved deliverable is never used as rejection text.
  const failureText: string | undefined =
    params.output !== undefined
      ? params.output
      : step.status === "in_progress" && savedOutput && !actuallyRescue
        ? savedOutput
        : undefined;
  // A saved write-up about to be overwritten or cleared (a different passed
  // text, or the rescue's reset to pending) is kept as an 'output' comment
  // (written after the update succeeds, from this read).
  const archiveSaved =
    !!savedOutput &&
    (actuallyRescue || (params.output !== undefined && params.output.trim() !== savedOutput.trim()));

  const updateFields: Record<string, unknown> = {
    status: actuallyRescue ? "pending" : "failed",
    completed_at: actuallyRescue ? null : new Date().toISOString(),
    claim_token_hash: null,
    work_token_hash: null,
    executed_model: executedModel,
    reasoning_effort_used: executedEffort,
    tier_honored: tierHonored,
    persona_used: personaUsed,
    persona_honored: personaHonored,
    ...(ranInOwnAgentValue ? { ran_in_own_agent: ranInOwnAgentValue } : {}),
  };
  if (actuallyRescue) {
    // Mirror the cascade reset's shape so a rescued step is indistinguishable
    // from any other re-claimable pending step. The failure text is not
    // lost — it survives as the 'failure' comment posted below, which is
    // also what claim_next_step hands back as rework_instructions.
    updateFields.started_at = null;
    updateFields.claimed_by = null;
    updateFields.output = null;
    // The attempt is void: so is its agent report and result.
    updateFields.ran_in_own_agent = null;
    updateFields.attested_agent_type = null;
    updateFields.attested_agent_id = null;
    updateFields.attested_at = null;
  } else if (params.output !== undefined) {
    updateFields.output = params.output;
  }

  // Card 688: answered by the session itself, so close the approval bar first
  // (the trigger only touches waiting ones: it never flashes "Sent back").
  if (step.status === "awaiting_approval") await closeApprovalNotice(ctx, params.step_id);

  const { data: updated, error: updateError } = await ctx.supabase
    .from("task_workflow_steps")
    .update(updateFields)
    .eq("id", params.step_id)
    .in("status", ["in_progress", "awaiting_approval"])
    .select("id, task_id, run_id, title, agent_role, status, output, model_tier, executed_model, reasoning_effort_used, tier_honored, persona_used, persona_honored, ran_in_own_agent, skills_used")
    .maybeSingle();

  if (updateError) throw new Error(`Failed to fail step: ${updateError.message}`);
  if (!updated) throw new Error("Step is not in a state that can be failed (must be in_progress or awaiting_approval)");

  // Card ba37039b: the failed attempt still cost tokens. A human rejecting an
  // awaiting_approval step ran no subagent, so only in_progress attempts count.
  if (step.status === "in_progress") await recordStepUsage(ctx, step, "failed", params.usage, params.usage_unavailable, failingAgent);

  if (archiveSaved) {
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: step.bot_id ?? ctx.userId,
      type: "output",
      content: savedOutput!,
    });
  }

  // Touch board_tasks so Realtime fires before denormalized counts arrive
  await touchBoardTask(ctx, updated.task_id);

  // Make the auto-switch visible in-product rather than leaving a step that
  // silently un-failed itself, or silently stayed failed a second time.
  if (actuallyRescue && rescueResolution) {
    logger.warn("workflow step auto-rescued onto backup model", {
      stepId: params.step_id,
      tier: step.model_tier,
      unavailable: rescueResolution.unavailableModel,
      backup: rescueResolution.backupModel,
      ownerUserId: ctx.ownerUserId,
    });
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: attributedTo,
      type: "comment",
      content: rescueSentence(rescueResolution.unavailableModel, rescueResolution.backupModel),
    });
  } else if (canRescue && rescueDecision.reason === "already-rescued" && rescueResolution) {
    // Ordinary failure regardless of whether this best-effort marker refresh
    // succeeds — AC-7: never let a marker write affect the outcome here.
    try {
      const { error: markerRefreshError } = await ctx.supabase
        .from("task_workflow_steps")
        .update({
          model_unavailable_at: new Date().toISOString(),
          model_unavailable_model: rescueResolution.unavailableModel,
        })
        .eq("id", params.step_id);
      if (markerRefreshError) {
        logger.warn("model-availability marker refresh failed on second failure — failure unaffected", {
          stepId: params.step_id,
          error: markerRefreshError.message,
        });
      }
    } catch (err) {
      logger.warn("model-availability marker refresh threw on second failure — failure unaffected", {
        stepId: params.step_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    logger.warn("workflow step failed again after a model-unavailability rescue — leaving it failed", {
      stepId: params.step_id,
      tier: step.model_tier,
      unavailable: rescueResolution.unavailableModel,
      ownerUserId: ctx.ownerUserId,
    });
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: attributedTo,
      type: "comment",
      content: secondFailureSentence(rescueResolution.unavailableModel),
    });
  }

  // Auto-create a failure comment so the output is preserved as a comment
  // (especially important before cascade wipes the step's output column)
  if (failureText) {
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: attributedTo,
      type: "failure",
      content: failureText,
    });
  }

  // P2c FR-12 (Design-Review CONDITION 4): dishonored tiers are signalled, never
  // blocked — mirrors complete_step. Plain 'comment' type (not 'failure') so it
  // reads distinctly from the failure comment above. Honored/unknown post nothing.
  const noticeResolution = tierHonored === false
    ? resolveModelTier(step.model_tier as "frontier" | "standard" | "cheap", failingAgent, userModelTierMap, platformDefaults, step.effort_override)
    : null;
  const modelNotice = tierHonored === false
    ? failingAgent === "antigravity"
      ? antigravityNoticeFor(measuredAntigravity, directedSnapshot, noticeResolution)
      : modelNoticeFor(measuredModel, directedSnapshot, noticeResolution)
    : null;
  if (tierHonored === false) {
    const resolution = resolveModelTier(step.model_tier as "frontier" | "standard" | "cheap", failingAgent, userModelTierMap, platformDefaults, step.effort_override);
    logger.warn("workflow step tier dishonored", {
      stepId: params.step_id,
      tier: step.model_tier,
      agent: failingAgent,
      directed: directedSnapshot?.model || resolution?.resolved,
      directedEffort: (directedSnapshot?.model ? directedSnapshot.effort : null) || resolution?.effort,
      fallback: resolution?.fallback,
      executed: executedModel,
      executedEffort,
      ownerUserId: ctx.ownerUserId,
    });
    await ctx.supabase.from("workflow_step_comments").insert({
      step_id: params.step_id,
      idea_id: step.idea_id,
      author_id: attributedTo,
      type: "comment",
      // Nick's gate note 4: name the LIVE platform default, never a stale
      // hard-coded constant (mirrors complete_step above). Codex model ids
      // are never capitalized (reviewer build condition).
      content: modelNotice
        ? modelNotice.comment
        : tierMismatchSentence(
            step.model_tier as string,
            executedModel as string,
            directedSnapshot?.model || platformDefaults.defaults[step.model_tier as "frontier" | "standard" | "cheap"]?.[failingAgent]?.model,
            failingAgent
          ),
    });
  }

  // Compliance alert to the idea owner (docs/design-compliance-alerts.html) —
  // fires on either an honored-false tier or persona; no-ops otherwise. Uses
  // the tierHonored/personaHonored locals already computed above.
  await notifyComplianceViolation(ctx, {
    ideaId: step.idea_id,
    taskId: updated.task_id,
    tierHonored,
    personaHonored,
    // A rescued step goes back to waiting: its attempt is void, so no "not confirmed" alert.
    ranInOwnAgent: actuallyRescue ? null : ranInOwnAgentValue,
    agentRole: step.agent_role,
  });

  // Cascade rejection: reset all steps from the target step onward
  let stepsReset = 0;
  if (params.reset_to_step_id && step.run_id) {
    const { data: targetStep } = await ctx.supabase
      .from("task_workflow_steps")
      .select("step_order, position")
      .eq("id", params.reset_to_step_id)
      .eq("run_id", step.run_id)
      .single();

    if (targetStep) {
      // Snapshot outputs from steps that will be wiped — preserves work history as comments
      const { data: stepsWithOutput } = await ctx.supabase
        .from("task_workflow_steps")
        .select("id, output, claimed_by")
        .eq("run_id", step.run_id)
        .neq("id", params.step_id)
        .gte("step_order", targetStep.step_order ?? 0)
        .not("output", "is", null);

      if (stepsWithOutput?.length) {
        await ctx.supabase.from("workflow_step_comments").insert(
          stepsWithOutput.map((s) => ({
            step_id: s.id,
            idea_id: step.idea_id,
            author_id: s.claimed_by || ctx.userId,
            type: "output" as const,
            content: s.output!,
          }))
        );
      }

      const { data: resetSteps } = await ctx.supabase
        .from("task_workflow_steps")
        .update({
          status: "pending",
          output: null,
          started_at: null,
          completed_at: null,
          claimed_by: null,
          claim_token_hash: null, // FR3: resets invalidate outstanding tokens
          work_token_hash: null, // design §1.2: cleared everywhere claim_token_hash is
          attested_agent_type: null,
          attested_agent_id: null,
          attested_at: null,
          ran_in_own_agent: null,
        })
        .eq("run_id", step.run_id)
        .gte("step_order", targetStep.step_order ?? 0)
        .select("id");

      stepsReset = resetSteps?.length ?? 0;

      // Propagate rework context to the cascade target step
      if (stepsReset > 0) {
        await ctx.supabase.from("workflow_step_comments").insert({
          step_id: params.reset_to_step_id,
          idea_id: step.idea_id,
          author_id: attributedTo,
          type: "changes_requested",
          content: failureText || "Rework required — step was rejected and sent back for revision.",
        });
      }
    }
  }

  // Mark the run as running (cascade continues, or the step was auto-rescued
  // and is about to be re-run on the backup) or failed (no cascade, no rescue).
  if (step.run_id) {
    await ctx.supabase
      .from("workflow_runs")
      .update({ status: params.reset_to_step_id || actuallyRescue ? "running" : "failed" })
      .eq("id", step.run_id);
  }

  return { step: savedStep(updated), steps_reset: stepsReset, ...(modelNotice && { model_notice: modelNotice.notice }) };
}

// --- Skip Step ---

export const skipStepSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID (must be in pending status)"),
  reason: z.string().max(10000).optional().describe("Reason for skipping (e.g. 'Not applicable to this task')"),
  from_session: finishingSessionParam,
});

export async function skipStep(
  ctx: McpContext,
  params: z.infer<typeof skipStepSchema>
) {
  const { data: step, error: fetchError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, idea_id, run_id, status, human_check_required")
    .eq("id", params.step_id)
    .single();

  if (fetchError || !step) throw new Error(`Step not found: ${params.step_id}`);
  if (step.status !== "pending") throw new Error(`Can only skip pending steps (current: ${step.status})`);
  // Card 1158: skipping a step that needs the person's OK is a way round that OK, so a chat
  // message handed to a session must not be able to do it any more than approve it.
  if (step.human_check_required) {
    const chatRefusal = await chatHandoverBlocksApproval(ctx, step.idea_id, params.from_session);
    if (chatRefusal) throw new Error(chatRefusal);
  }

  const { data: updated, error: updateError } = await ctx.supabase
    .from("task_workflow_steps")
    .update({
      status: "skipped",
      completed_at: new Date().toISOString(),
      output: params.reason ?? "Skipped — not applicable to this task",
    })
    .eq("id", params.step_id)
    .eq("status", "pending")
    .select("id, task_id, run_id, title, agent_role, status, output, completed_at")
    .maybeSingle();

  if (updateError) throw new Error(`Failed to skip step: ${updateError.message}`);
  if (!updated) throw new Error("Step is no longer pending — it may have been claimed by another agent");

  // Touch board_tasks so Realtime fires before denormalized counts arrive
  await touchBoardTask(ctx, updated.task_id);

  // Check if all steps in the run are now resolved
  let runComplete = false;
  if (step.run_id) {
    runComplete = await completeRunAndMoveCard(ctx, step.run_id, updated.task_id, step.idea_id);
  }

  return {
    step: savedStep(updated),
    run_complete: runComplete,
    ...(runComplete && (await workflowFinishedReply(ctx, updated.task_id, params.from_session))),
  };
}

// --- Update Step (pending only) ---

export const updateStepSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID (must be in pending status)"),
  title: z.string().min(1).max(200).optional().describe("New step title"),
  description: z.string().max(5000).nullable().optional().describe("New description (null to clear)"),
  agent_role: z.string().max(100).nullable().optional().describe("New agent role (null to clear)"),
  human_check_required: z.boolean().optional()
    .describe("Whether human approval is required after completion. Change true to false only when the person clearly asked for that on this step."),
  expected_deliverables: z.array(z.string().max(200)).max(20).nullable().optional()
    .describe("Expected deliverables (null to clear)"),
  model_tier: z.enum(["frontier", "standard", "cheap"]).nullish()
    .describe("Model tier (frontier | standard | cheap, or null to clear back to Auto). Steps with a tier run on the tier's mapped model. Applied to pending steps only."),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).nullish()
    .describe("This step's own reasoning effort (low | medium | high | xhigh | max, or null for the tier's own). Needs a model tier. Applied to pending steps only."),
  from_session: switchOffApprovalSessionParam,
});

export async function updateStep(
  ctx: McpContext,
  params: z.infer<typeof updateStepSchema>
) {
  const patch: Record<string, unknown> = {};
  if (params.title !== undefined) patch.title = params.title;
  if (params.description !== undefined) patch.description = params.description;
  if (params.agent_role !== undefined) patch.agent_role = params.agent_role;
  if (params.human_check_required !== undefined) patch.human_check_required = params.human_check_required;
  if (params.expected_deliverables !== undefined) patch.expected_deliverables = params.expected_deliverables ?? [];
  if (params.model_tier !== undefined) patch.model_tier = params.model_tier ?? null;
  // Auto promises no model, so it carries no level of its own.
  if (params.model_tier === null) patch.effort_override = null;
  if (params.effort !== undefined) patch.effort_override = params.effort ?? null;

  if (Object.keys(patch).length === 0) {
    throw new Error("No fields to update — provide at least one field to change");
  }

  // Card 1158: switching a person's OK off is the same way round it as skipping or approving.
  if (params.human_check_required === false) {
    const { data: current, error: currentError } = await ctx.supabase
      .from("task_workflow_steps")
      .select("idea_id, human_check_required")
      .eq("id", params.step_id)
      .maybeSingle();
    // Fail closed: a step we can't read must not have its OK switched off on the strength of nothing.
    if (currentError) throw new Error(`Couldn't read the step to check it needs approval: ${currentError.message}`);
    const row = current as { idea_id: string; human_check_required: boolean } | null;
    if (row?.human_check_required) {
      const chatRefusal = await chatHandoverBlocksApproval(ctx, row.idea_id, params.from_session);
      if (chatRefusal) throw new Error(chatRefusal);
    }
  }

  // An effort needs a tier: Auto promises no model, so it has no level to adjust.
  if (params.effort != null) {
    let resultingTier: string | null | undefined = params.model_tier;
    if (resultingTier === undefined) {
      const { data: current } = await ctx.supabase
        .from("task_workflow_steps")
        .select("model_tier")
        .eq("id", params.step_id)
        .maybeSingle();
      resultingTier = (current as { model_tier?: string | null } | null)?.model_tier ?? null;
    }
    if (resultingTier === null) {
      throw new Error("An effort needs a model tier — set a tier on the step first (Auto has no effort)");
    }
  }

  // A new role makes the stored agent (and how it was matched, even a hand-pick)
  // wrong for the step: drop it and rematch below. An unchanged role keeps it.
  let roleChanged = false;
  if (params.agent_role !== undefined) {
    const { data: before } = await ctx.supabase
      .from("task_workflow_steps")
      .select("agent_role")
      .eq("id", params.step_id)
      .maybeSingle();
    if (before && !sameRole((before as { agent_role: string | null }).agent_role, params.agent_role)) {
      roleChanged = true;
      patch.bot_id = null;
      patch.match_tier = null;
    }
  }

  const { data: updated, error } = await ctx.supabase
    .from("task_workflow_steps")
    .update(patch)
    .eq("id", params.step_id)
    .eq("status", "pending")
    .select("id, task_id, run_id, title, description, agent_role, human_check_required, expected_deliverables, model_tier, effort_override, status")
    .maybeSingle();

  if (error) throw new Error(`Failed to update step: ${error.message}`);
  if (!updated) throw new Error("Step not found or is no longer pending — only pending steps can be edited");

  if (roleChanged && updated.agent_role) {
    try {
      await rematchWorkflowAgents(ctx, { task_id: updated.task_id });
    } catch (err) {
      // The role edit is saved; the step just has no agent until a rematch runs.
      logger.warn("update_step: rematch after role change failed", {
        stepId: params.step_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return updated;
}

// --- Approve Step ---

export const approveStepSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID (must be in awaiting_approval status)"),
  comment: z.string().max(5000).optional().describe("Optional approval comment"),
  from_session: finishingSessionParam,
});

export async function approveStep(
  ctx: McpContext,
  params: z.infer<typeof approveStepSchema>
) {
  // Block bot callers — only humans can approve human-gated steps
  const { data: caller } = await ctx.supabase
    .from("users")
    .select("is_bot")
    .eq("id", ctx.userId)
    .single();

  if (caller?.is_bot) {
    // A connection's agent identity is only ever a stdio install's static
    // VIBECODES_BOT_ID; remotely ctx.userId is always the real human.
    // The guard stays (docs/agent-voice-comments-design.html §4.1, Q7 §5):
    // it still protects a bot-configured stdio install, and it keeps
    // "approval is a human act" enforced rather than assumed.
    throw new Error(
      "Only humans can approve workflow steps. This connection is authenticated as an agent " +
      "(a stdio install configured with VIBECODES_BOT_ID). Ask the human to approve from the " +
      "task's workflow panel in the web UI, or run approval from a connection authenticated as " +
      "the human account. Do NOT approve without explicit human instruction."
    );
  }

  // Fetch step — must be awaiting_approval
  const { data: step, error: fetchError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, run_id, idea_id, status")
    .eq("id", params.step_id)
    .single();

  if (fetchError || !step) throw new Error(`Step not found: ${params.step_id}`);
  if (step.status !== "awaiting_approval") {
    throw new Error(`Step is not awaiting approval (current status: ${step.status})`);
  }

  // Card 1158: a chat message handed to a session is never an approval.
  const chatRefusal = await chatHandoverBlocksApproval(ctx, step.idea_id, params.from_session);
  if (chatRefusal) throw new Error(chatRefusal);

  // Card 688: approved from the session, so close the approval bar first
  // (the trigger only touches waiting ones: it never flashes "Approved").
  await closeApprovalNotice(ctx, params.step_id);

  const { data: updated, error: updateError } = await ctx.supabase
    .from("task_workflow_steps")
    .update({
      status: "completed",
      completed_at: new Date().toISOString(),
      claim_token_hash: null, // token lifecycle ends with the step
      work_token_hash: null, // belt-and-braces — normally already null by this point
    })
    .eq("id", params.step_id)
    .eq("status", "awaiting_approval")
    .select("id, task_id, run_id, title, agent_role, status, output, completed_at")
    .maybeSingle();

  if (updateError) throw new Error(`Failed to approve step: ${updateError.message}`);
  if (!updated) throw new Error("Step is no longer awaiting approval — it may have been modified concurrently");

  // Touch board_tasks so Realtime fires before denormalized counts arrive
  await touchBoardTask(ctx, updated.task_id);

  // Insert approval comment if provided
  if (params.comment && step.idea_id) {
    const { error: commentError } = await ctx.supabase
      .from("workflow_step_comments")
      .insert({
        step_id: params.step_id,
        idea_id: step.idea_id,
        author_id: ctx.userId,
        type: "approval",
        content: params.comment,
      });
    if (commentError) {
      // Non-fatal: step is already approved, just log
      logger.warn("Failed to insert approval comment", { error: commentError.message, stepId: params.step_id });
    }
  }

  // Check if all steps in the run are done
  let runComplete = false;
  if (step.run_id) {
    runComplete = await completeRunAndMoveCard(ctx, step.run_id, updated.task_id, step.idea_id);
  }

  return {
    step: savedStep(updated),
    run_complete: runComplete,
    ...(runComplete && (await workflowFinishedReply(ctx, updated.task_id, params.from_session))),
  };
}


// --- Add Step Comment ---

export const addStepCommentSchema = z.object({
  step_id: z.string().uuid().describe("The workflow step ID"),
  idea_id: z.string().uuid().describe("The idea ID (required for RLS)"),
  content: z.string().min(1).max(5000).describe("Comment content"),
  type: z
    .enum(["comment", "output", "failure", "approval", "changes_requested"])
    .optional()
    .default("comment")
    .describe("Comment type (default: comment)"),
  mentioned_user_ids: mentionedUserIdsSchema,
  work_token: workTokenSchema,
});

export async function addStepComment(
  ctx: McpContext,
  params: z.infer<typeof addStepCommentSchema>
) {
  // Agent voice (docs/agent-voice-comments-design.html §1.4): a valid
  // work_token — for THIS step — attributes the comment to the step's
  // assigned agent instead of ctx.userId. Resolution throws (never falls
  // back) on an invalid/expired/mismatched token; returns null —
  // byte-identical to today — when work_token is omitted.
  const attribution = await resolveStepCommentAuthor(ctx, params.step_id, params.work_token);
  const authorId = attribution?.authorId ?? ctx.userId;

  const { data, error } = await ctx.supabase
    .from("workflow_step_comments")
    .insert({
      step_id: params.step_id,
      idea_id: params.idea_id,
      author_id: authorId,
      type: params.type,
      content: params.content,
    })
    .select("id, step_id, idea_id, author_id, type, content, created_at")
    .single();

  if (error) throw new Error(`Failed to add step comment: ${error.message}`);

  // Resolve the step's parent task (needed to route the notification to a
  // real task view — a step comment carries no task_id of its own, design §6).
  // A work_token resolution already fetched the step (and its task_id) above
  // — reuse it instead of a second round-trip.
  let taskId: string | null = attribution?.taskId ?? null;
  let stepError: { message: string } | null = null;
  if (!attribution) {
    const { data: stepRow, error: fetchError } = await ctx.supabase
      .from("task_workflow_steps")
      .select("task_id")
      .eq("id", params.step_id)
      .maybeSingle();
    taskId = stepRow?.task_id ?? null;
    stepError = fetchError;
  }

  let mentions;
  if (stepError || !taskId) {
    if (stepError) {
      logger.warn("Failed to resolve step's parent task for mention routing", {
        error: stepError.message,
        stepId: params.step_id,
      });
    }
    mentions = stepTaskUnresolvedMentions(params.content, params.mentioned_user_ids);
  } else {
    mentions = await notifyMentions(ctx, {
      ideaId: params.idea_id,
      taskId,
      content: params.content,
      mentionedUserIds: params.mentioned_user_ids,
      actorId: attribution?.authorId,
      // data.id here is workflow_step_comments.id, NOT board_task_comments.id
      // — there is no `notifications` column FK'd to workflow_step_comments,
      // so taskCommentId MUST be omitted (passing it would hit the same P0
      // as the pre-fix comment_id: a doomed FK insert, silently dropping the
      // whole notification). Known, accepted gap: with neither id set, the
      // email route's task_mention branch (selectSnippetSource) can't tell
      // this apart from a genuine description-edit mention, so it degrades
      // to "mentioned you in the description of <task>" quoting the task's
      // CURRENT description — inaccurate for a step comment, but still a
      // real notification/email, which is the P0 fix. Tracked follow-up:
      // give workflow_step_comments its own notifications column so this
      // path can quote the actual step comment.
    });
  }

  return { ...data, mentions };
}

// --- Rematch Workflow Agents ---

export const rematchWorkflowAgentsSchema = z.object({
  task_id: taskRefField("The board task"),
  idea_id: z.string().uuid().optional().describe("The idea ID (the board). Needed when task_id is a card number like #42"),
});

export async function rematchWorkflowAgents(
  ctx: McpContext,
  params: z.infer<typeof rematchWorkflowAgentsSchema>
) {
  // Fetch ALL pending steps with agent_role (not just bot_id IS NULL)
  const { data: pendingSteps, error: stepsError } = await ctx.supabase
    .from("task_workflow_steps")
    .select("id, agent_role, bot_id, match_tier")
    .eq("task_id", params.task_id)
    .eq("status", "pending")
    .not("agent_role", "is", null);

  if (stepsError) throw new Error(`Failed to fetch pending steps: ${stepsError.message}`);

  if (!pendingSteps || pendingSteps.length === 0) {
    return { matched: 0, unmatched: 0, upgraded: 0, matches: {} };
  }

  // Fetch task to get idea_id
  const { data: task, error: taskError } = await ctx.supabase
    .from("board_tasks")
    .select("idea_id")
    .eq("id", params.task_id)
    .single();

  if (taskError || !task) throw new Error(`Task not found: ${params.task_id}`);

  // Fetch idea agent pool with bot profiles
  const { data: ideaAgents } = await ctx.supabase
    .from("idea_agents")
    .select("bot_id, bot:bot_profiles!idea_agents_bot_id_fkey(id, name, role)")
    .eq("idea_id", task.idea_id);

  const candidates = (ideaAgents ?? [])
    .map((entry) => {
      const bot = (entry as Record<string, unknown>).bot as Record<string, unknown> | null;
      return bot?.role && entry.bot_id
        ? { botId: entry.bot_id, name: String(bot.name ?? ""), role: String(bot.role) }
        : null;
    })
    .filter((c): c is { botId: string; name: string; role: string } => c !== null);

  // Collect unique step roles for AI/fuzzy matching
  const stepRoles = [...new Set(pendingSteps.map((s) => s.agent_role!))];

  // Match roles using AI (with fuzzy fallback) — returns tier info
  const matchUserId = ctx.ownerUserId ?? ctx.userId;
  const roleMatches = await matchRolesWithAiOrFuzzy(ctx.supabase, matchUserId, stepRoles, candidates);

  const roleByBot = new Map(candidates.map((c) => [c.botId, c.role]));
  let matched = 0;
  let unmatched = 0;
  let upgraded = 0;
  const matches: Record<string, string> = {};

  for (const step of pendingSteps) {
    const role = step.agent_role!;
    const newMatch = roleMatches[role];
    const newBotId = newMatch?.botId ?? null;
    const newTier = newMatch?.tier ?? "none";

    const decision = decideStepRematch({
      step,
      newBotId,
      newTier,
      assignedAgentRole: step.bot_id ? roleByBot.get(step.bot_id) : undefined,
    });

    if (decision.action === "keep") {
      if (!newBotId && !step.bot_id) unmatched++;
      continue;
    }

    // Status guard: a step claimed since we read it must not be rewritten.
    if (decision.action === "clear") {
      await ctx.supabase
        .from("task_workflow_steps")
        .update({ bot_id: null, match_tier: null })
        .eq("id", step.id)
        .eq("status", "pending");
      unmatched++;
      continue;
    }

    if (step.bot_id) upgraded++;

    await ctx.supabase
      .from("task_workflow_steps")
      .update({ bot_id: decision.botId, match_tier: decision.tier })
      .eq("id", step.id)
      .eq("status", "pending");

    matches[role] = decision.botId;
    matched++;
  }

  return { matched, unmatched, upgraded, matches };
}

// ============================================================
// Workflow Reset & Remove Tools
// ============================================================

// --- Reset Workflow ---

export const resetWorkflowSchema = z.object({
  task_id: taskRefField("The board task whose active workflow should be reset"),
  idea_id: z.string().uuid().optional().describe("The idea ID (the board). Needed when task_id is a card number like #42"),
});

export async function resetWorkflow(
  ctx: McpContext,
  params: z.infer<typeof resetWorkflowSchema>
) {
  // Find the active run for this task
  const { data: run, error: runError } = await ctx.supabase
    .from("workflow_runs")
    .select("id")
    .eq("task_id", params.task_id)
    .not("status", "in", '("completed","failed")')
    .maybeSingle();

  if (runError) throw new Error(`Failed to find workflow run: ${runError.message}`);
  if (!run) throw new Error("No active workflow found on this task");

  // Reset all steps
  const { error: stepsError } = await ctx.supabase
    .from("task_workflow_steps")
    .update({
      status: "pending",
      output: null,
      started_at: null,
      completed_at: null,
      claimed_by: null,
      claim_token_hash: null, // FR3: resets invalidate outstanding tokens
      // Design Review condition 2 (agent-voice-comments-design.html §1.2, §7):
      // this site was missing from the original claim-token lifecycle and
      // would have left a stale work_token_hash usable after a full reset.
      work_token_hash: null,
      attested_agent_type: null,
      attested_agent_id: null,
      attested_at: null,
      ran_in_own_agent: null,
    })
    .eq("run_id", run.id);

  if (stepsError) throw new Error(`Failed to reset steps: ${stepsError.message}`);

  // Auto-switch (card 5d0665a2, AC-9): a full workflow reset is a fresh run,
  // so both the rescue-once guard and the board-wide marker clear here.
  // Cascade rejection (fail_step's reset_to_step_id) and skip_step
  // deliberately do NOT clear these — see model-availability.ts.
  //
  // Separate, best-effort update (AC-7): on a DB where migration 00195
  // hasn't landed yet, naming these columns in the main reset update above
  // would make PostgREST reject the WHOLE statement, breaking reset_workflow
  // for every user. A code deploy can reach production a little before or
  // after its migration, so this must degrade quietly instead.
  try {
    const { error: markerError } = await ctx.supabase
      .from("task_workflow_steps")
      .update({ model_unavailable_at: null, model_unavailable_model: null })
      .eq("run_id", run.id);
    if (markerError) {
      logger.warn("model-availability marker clear failed on reset_workflow — reset unaffected", {
        runId: run.id,
        error: markerError.message,
      });
    }
  } catch (err) {
    logger.warn("model-availability marker clear threw on reset_workflow — reset unaffected", {
      runId: run.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Reset run
  const { error: resetError } = await ctx.supabase
    .from("workflow_runs")
    .update({
      status: "pending",
      current_step: 0,
      completed_at: null,
    })
    .eq("id", run.id);

  if (resetError) throw new Error(`Failed to reset workflow run: ${resetError.message}`);

  return { success: true, run_id: run.id, message: "Workflow reset — all steps are now pending" };
}

// --- Remove Workflow ---

export const removeWorkflowSchema = z.object({
  task_id: taskRefField("The board task whose active workflow should be removed"),
  idea_id: z.string().uuid().optional().describe("The idea ID (the board). Needed when task_id is a card number like #42"),
});

export async function removeWorkflow(
  ctx: McpContext,
  params: z.infer<typeof removeWorkflowSchema>
) {
  // Find the active run for this task
  const { data: run, error: runError } = await ctx.supabase
    .from("workflow_runs")
    .select("id")
    .eq("task_id", params.task_id)
    .not("status", "in", '("completed","failed")')
    .maybeSingle();

  if (runError) throw new Error(`Failed to find workflow run: ${runError.message}`);
  if (!run) throw new Error("No active workflow found on this task");

  // Delete every run on the card, not just the active one: otherwise an earlier
  // run would become the card's current run. Steps cascade via ON DELETE CASCADE.
  const { error } = await ctx.supabase
    .from("workflow_runs")
    .delete()
    .eq("task_id", params.task_id);

  if (error) throw new Error(`Failed to remove workflow: ${error.message}`);

  return { success: true, run_id: run.id, message: "Workflow removed — all runs and steps deleted" };
}

// ============================================================
// Workflow Trigger Tools
// ============================================================

// --- List Workflow Auto Rules ---

export const listWorkflowAutoRulesSchema = z.object({
  idea_id: z.string().uuid().describe("The idea ID"),
});

export async function listWorkflowAutoRules(
  ctx: McpContext,
  params: z.infer<typeof listWorkflowAutoRulesSchema>
) {
  const { data, error } = await ctx.supabase
    .from("workflow_auto_rules")
    .select("*, workflow_templates(id, name), board_labels(id, name, color)")
    .eq("idea_id", params.idea_id)
    .order("created_at", { ascending: false });

  if (error) throw new Error(`Failed to list workflow triggers: ${error.message}`);
  return data ?? [];
}

// --- Create Workflow Auto Rule ---

export const createWorkflowAutoRuleSchema = z.object({
  idea_id: z.string().uuid().describe("The idea ID"),
  label_id: z.string().uuid().describe("The board label ID that triggers this rule"),
  template_id: z.string().uuid().describe("The workflow template ID to apply when the label is added"),
});

export async function createWorkflowAutoRule(
  ctx: McpContext,
  params: z.infer<typeof createWorkflowAutoRuleSchema>
) {
  const { data, error } = await ctx.supabase
    .from("workflow_auto_rules")
    .insert({
      idea_id: params.idea_id,
      label_id: params.label_id,
      template_id: params.template_id,
    })
    .select("*, workflow_templates(id, name), board_labels(id, name, color)")
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new Error("A workflow trigger already exists for this label. Update or delete the existing trigger first.");
    }
    throw new Error(`Failed to create workflow trigger: ${error.message}`);
  }
  return data;
}

// --- Update Workflow Auto Rule ---

export const updateWorkflowAutoRuleSchema = z.object({
  rule_id: z.string().uuid().describe("The workflow trigger ID"),
  template_id: z.string().uuid().optional().describe("New workflow template ID"),
});

export async function updateWorkflowAutoRule(
  ctx: McpContext,
  params: z.infer<typeof updateWorkflowAutoRuleSchema>
) {
  const patch: Record<string, unknown> = {};
  if (params.template_id !== undefined) patch.template_id = params.template_id;

  if (Object.keys(patch).length === 0) {
    return { success: true, message: "No changes to apply" };
  }

  const { data, error } = await ctx.supabase
    .from("workflow_auto_rules")
    .update(patch)
    .eq("id", params.rule_id)
    .select("*, workflow_templates(id, name), board_labels(id, name, color)")
    .single();

  if (error) throw new Error(`Failed to update workflow trigger: ${error.message}`);
  return data;
}

// --- Delete Workflow Auto Rule ---

export const deleteWorkflowAutoRuleSchema = z.object({
  rule_id: z.string().uuid().describe("The workflow trigger ID to delete"),
});

export async function deleteWorkflowAutoRule(
  ctx: McpContext,
  params: z.infer<typeof deleteWorkflowAutoRuleSchema>
) {
  const { error } = await ctx.supabase
    .from("workflow_auto_rules")
    .delete()
    .eq("id", params.rule_id);

  if (error) throw new Error(`Failed to delete workflow trigger: ${error.message}`);
  return { success: true, rule_id: params.rule_id };
}

// --- Apply Auto Rule Retroactively ---

export const applyAutoRuleRetroactivelySchema = z.object({
  rule_id: z.string().uuid().describe("The workflow trigger ID to apply retroactively to already-labelled tasks"),
});

export async function applyAutoRuleRetroactively(
  ctx: McpContext,
  params: z.infer<typeof applyAutoRuleRetroactivelySchema>
) {
  // Fetch the rule with template info
  const { data: rule, error: ruleError } = await ctx.supabase
    .from("workflow_auto_rules")
    .select("id, idea_id, label_id, template_id")
    .eq("id", params.rule_id)
    .single();

  if (ruleError || !rule) throw new Error(`Workflow trigger not found: ${params.rule_id}`);

  // Find all non-archived tasks with the matching label. Scope by idea via the
  // inner-join filter so the lookup can't grow unbounded with global label use.
  // Paged: one label can sit on more than 1,000 cards, and a bare select stops there silently.
  const { data: labelledTasks, error: tasksError } = await fetchAllRows((from, to) =>
    ctx.supabase
      .from("board_task_labels")
      .select("task_id, board_tasks!inner(id, archived)")
      .eq("label_id", rule.label_id)
      .eq("board_tasks.idea_id", rule.idea_id)
      .eq("board_tasks.archived", false)
      .order("task_id")
      .range(from, to)
  );

  if (tasksError) throw new Error(`Failed to find labelled tasks: ${tasksError.message}`);

  // Filter out archived tasks
  const taskIds = (labelledTasks ?? [])
    .filter((t) => {
      const task = (t as Record<string, unknown>).board_tasks as Record<string, unknown> | null;
      return task && !task.archived;
    })
    .map((t) => t.task_id);

  if (taskIds.length === 0) {
    return { applied: 0, skipped: 0, message: "No tasks found with the matching label" };
  }

  // Find tasks that already have active workflow runs. Scope by idea via an
  // inner-join filter instead of a giant .in(taskIds) list (the IN URL grew
  // with task count and could silently return no rows at scale). Extra active
  // runs for non-labelled tasks are harmless — we only test membership below.
  const { data: activeRuns } = await ctx.supabase
    .from("workflow_runs")
    .select("task_id, board_tasks!inner(idea_id)")
    .eq("board_tasks.idea_id", rule.idea_id)
    .not("status", "in", '("completed","failed")');

  const tasksWithActiveRuns = new Set((activeRuns ?? []).map((r) => r.task_id));

  let applied = 0;
  let skipped = 0;
  let suggested = 0;

  const isAutonomousAgent = !!ctx.ownerUserId && ctx.ownerUserId !== ctx.userId;

  // Sequential loop bounds the async AI dispatch — awaitAdjudication runs one
  // AI call at a time rather than firing hundreds concurrently for a big board.
  for (const taskId of taskIds) {
    if (tasksWithActiveRuns.has(taskId)) {
      skipped++;
      continue;
    }

    try {
      const result = await applyOrSuggest(ctx.supabase, {
        taskId,
        labelId: rule.label_id,
        ideaId: rule.idea_id,
        ruleId: rule.id,
        templateId: rule.template_id,
        applyFn: (tId, templateId) =>
          applyWorkflowTemplate(ctx, { task_id: tId, template_id: templateId }),
        options: {
          userId: ctx.ownerUserId ?? ctx.userId,
          isAutonomousAgent,
          awaitAdjudication: true,
        },
      });
      if (result.applied) applied++;
      else if (result.suggested) suggested++;
      else skipped++;
    } catch {
      // Task may have gotten a workflow between our check and apply — skip it
      skipped++;
    }
  }

  return { applied, skipped, suggested, total: taskIds.length };
}
