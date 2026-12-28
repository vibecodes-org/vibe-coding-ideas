// Card 1553d11e: which model really ran a step, measured from the token rows a
// session reports (not from what it says it used), and the plain wording when
// that differs from what the user's settings asked for.

import type { StepUsage } from "../../../src/lib/step-cost/usage-schema";
import { antigravityIdLabel, antigravityModelId, parseAntigravityModelId, type AntigravityEffort } from "../../../src/lib/antigravity-models";

export type ModelFamily = "opus" | "sonnet" | "haiku" | "fable";

const FAMILIES: ModelFamily[] = ["opus", "sonnet", "haiku", "fable"];

/** "claude-opus-4-7", "Opus", "opus" -> "opus"; anything else -> null. */
export function modelFamily(name: string | null | undefined): ModelFamily | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  return FAMILIES.find((f) => lower.includes(f)) ?? null;
}

/**
 * The model that did the step's main work: the family with the most output
 * tokens (so a few background haiku calls don't outweigh the helper). Ties
 * go to the first listed. Null when nothing is measured or no model is
 * recognised.
 *
 * Card 80284573: when the rows say how much of their output the helpers wrote
 * (helper_output_tokens), only that decides, so the session's own calls (often
 * Opus) can't outvote a cheaper helper. No helper output (the session did the
 * step itself) or an older line without the field: every row counts.
 */
export function mainMeasuredModel(usage: Pick<StepUsage, "models"> | null | undefined): ModelFamily | null {
  return mostOutput(usage, modelFamily);
}

/**
 * The same rule for an Antigravity step, keeping the exact recorded id: it
 * carries the effort, so it is compared whole. "unknown" is a turn with no
 * model on record.
 */
export function mainMeasuredAntigravityId(usage: Pick<StepUsage, "models"> | null | undefined): string | null {
  return mostOutput(usage, (model) => (model === "unknown" ? null : model));
}

function mostOutput<K extends string>(
  usage: Pick<StepUsage, "models"> | null | undefined,
  keyOf: (model: string) => K | null
): K | null {
  if (!usage?.models?.length) return null;
  const helperOnly = usage.models.some((m) => (m.helper_output_tokens ?? 0) > 0);
  const totals = new Map<K, number>();
  for (const m of usage.models) {
    const key = keyOf(m.model);
    if (!key) continue;
    totals.set(key, (totals.get(key) ?? 0) + (helperOnly ? (m.helper_output_tokens ?? 0) : m.output_tokens));
  }
  let best: K | null = null;
  let bestTokens = -1;
  for (const [key, tokens] of totals) {
    if (tokens > bestTokens) {
      best = key;
      bestTokens = tokens;
    }
  }
  return best;
}

/**
 * The comment and session notice when an Antigravity step's recorded id is not
 * the model and effort the claim asked for. Null when it is, or when the id is
 * one we don't know (that shows as "not confirmed", not as a mismatch).
 */
export function antigravityMismatch(
  measuredId: string | null,
  askedModel: string,
  askedEffort: AntigravityEffort
): { comment: string; notice: string } | null {
  const ran = measuredId ? parseAntigravityModelId(measuredId) : null;
  if (!measuredId || !ran || (ran.model === askedModel && ran.effort === askedEffort)) return null;
  const got = antigravityIdLabel(measuredId);
  const wanted = antigravityIdLabel(antigravityModelId(askedModel, askedEffort));
  const stated = `This step ran on ${got}, not ${wanted} as your settings ask.`;
  if (ran.model.startsWith("claude-")) {
    return {
      comment: `${stated} Antigravity can use your level settings only in a session that runs on a Gemini model; start the next session on one.`,
      notice: `This step ran on ${got}: this session is on a Claude model, so its helpers can't use Gemini models. Tell the user to start the next session on a Gemini model. Don't report ${wanted} as unavailable.`,
    };
  }
  return {
    comment: `${stated} Later steps will be told to use the model your settings ask for; if it happens again, update the VibeCodes Mac app and restart the session.`,
    notice: `This step's helper ran on ${got} but your settings ask for ${wanted}. From now on, when you hand work to a board helper, pass the exact Model text the claim gives. If it still runs on another model, tell the user to update the VibeCodes Mac app and restart the session.`,
  };
}

/**
 * The model the settings asked for when it differs from the measured one,
 * else null. `fallback` (the tier's backup model) is accepted too, but pass
 * it only when there is no saved asked-for model: a backup VibeCodes switched
 * to is already saved as the asked-for model. Unrecognised
 * names never count as a mismatch.
 */
export function measuredModelMismatch(
  measured: ModelFamily | null,
  asked: string | null | undefined,
  fallback?: string | null
): ModelFamily | null {
  const askedFamily = modelFamily(asked);
  if (!measured || !askedFamily) return null;
  if (measured === askedFamily) return null;
  if (measured === modelFamily(fallback)) return null;
  return askedFamily;
}

/** The note posted on the card (Nick-approved wording). */
export function modelMismatchComment(measured: string, asked: string): string {
  return (
    `This step ran on ${measured}, not ${asked} as your settings ask. This session's helpers were loaded before ` +
    `the setting changed. Later steps will be told to use ${asked}; if it happens again, restart or resume the session.`
  );
}

/** The notice in the complete_step / fail_step reply (Nick-approved wording). */
export function modelMismatchNotice(measured: string, asked: string): string {
  return (
    `This step's helper ran on ${measured} but your settings ask for ${asked}. From now on spawn each helper with ` +
    `the model and effort the claim gives. If your Agent tool can't take them, tell the user: 'Your model setting ` +
    `changed after this session started. Restart or Resume the session to use it.'`
  );
}
