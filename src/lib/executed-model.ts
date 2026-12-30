// How to show the model a step really ran on. A step stores only that model's
// name (no column says which agent ran it), so the agent is read from its shape.

import { MODEL_ALIASES, capitalizeModelName } from "@/lib/constants";
import { antigravityModelLabel, parseAntigravityModelId } from "@/lib/antigravity-models";
import type { AgentKind } from "@/lib/platform-model-defaults";

/**
 * A Claude alias (fable/opus/sonnet/haiku) is Claude. A Gemini name, or any id
 * with an effort on the end as Antigravity records it, is Antigravity. A Claude
 * name in full with no effort is Claude: the name alone can't say which program
 * ran it. Anything else is a Codex model id. Null when no model was reported.
 */
export function inferExecutedAgent(executedModel: string | null | undefined): AgentKind | null {
  if (!executedModel) return null;
  const lower = executedModel.toLowerCase();
  if ((MODEL_ALIASES as readonly string[]).includes(lower)) return "claude";
  if (lower.startsWith("gemini") || parseAntigravityModelId(lower)) return "antigravity";
  if (lower.startsWith("claude-")) return "claude";
  return "codex";
}

/** Claude aliases are capitalised, Codex ids are shown as typed, Antigravity ids by their model's name. */
export function executedModelLabel(executedModel: string): string {
  const agent = inferExecutedAgent(executedModel);
  if (agent === "codex") return executedModel;
  if (agent === "antigravity") {
    return antigravityModelLabel(parseAntigravityModelId(executedModel)?.model ?? executedModel);
  }
  return capitalizeModelName(executedModel);
}
