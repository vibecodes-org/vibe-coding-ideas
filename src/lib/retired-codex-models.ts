// Safety net for Codex models OpenAI is switching off. A saved setting that
// still names one of these is swapped for its successor at the moment work is
// handed to Codex. Dependency-free so any module can import it.
// Dates come from Codex's own catalogue (retirement_at 2026-12-23T20:00:00Z).

export const RETIRED_CODEX_MODELS: Readonly<Record<string, string>> = {
  "gpt-5.6-terra": "gpt-6.1-terra",
  "gpt-5.6-sol": "gpt-6.2-sol",
};

export function replaceRetiredCodexModel(model: string): string {
  return RETIRED_CODEX_MODELS[model.trim()] ?? model;
}
