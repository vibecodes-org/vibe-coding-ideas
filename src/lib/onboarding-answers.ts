// Helpers for the three fixed questions on the onboarding project screen.
// The answers are stored as the project description; the server later works
// out which questions were skipped from that stored text.

export type ProjectAnswers = { whoFor: string; mainThing: string; extra: string };
export type MissingAnswer = "whoFor" | "mainThing";

export const ANSWER_LIMITS = { whoFor: 200, mainThing: 500, extra: 2000 } as const;

export const WHO_FOR_MARKER = "**Who it's for:**";
export const MAIN_THING_MARKER = "**The main thing it must do:**";
export const EXTRA_MARKER = "**Anything else:**";

const MAX_GUESS_LENGTH = 200;
const NOT_GIVEN = "not given, so these tasks are based on the project name";

/** Combine the answers into the stored description. Returns undefined when all are blank. */
export function combineProjectAnswers(a: ProjectAnswers): string | undefined {
  const parts: string[] = [];
  const who = a.whoFor.trim();
  const main = a.mainThing.trim();
  const extra = a.extra.trim();
  if (who) parts.push(`${WHO_FOR_MARKER} ${who}`);
  if (main) parts.push(`${MAIN_THING_MARKER} ${main}`);
  if (extra) parts.push(`${EXTRA_MARKER} ${extra}`);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

/** Work out which of the first two questions were skipped, from the stored description. */
export function missingProjectAnswers(description: string | null, title: string): MissingAnswer[] {
  const text = (description ?? "").trim();
  if (!text || text === title.trim()) return ["whoFor", "mainThing"];

  const lines = text.split("\n").map((l) => l.trim());
  const hasWho = lines.some((l) => l.startsWith(WHO_FOR_MARKER));
  const hasMain = lines.some((l) => l.startsWith(MAIN_THING_MARKER));
  const hasExtra = lines.some((l) => l.startsWith(EXTRA_MARKER));

  // Free text (for example a pasted write-up): nothing was skipped.
  if (!hasWho && !hasMain && !hasExtra) return [];

  const missing: MissingAnswer[] = [];
  if (!hasWho) missing.push("whoFor");
  if (!hasMain) missing.push("mainThing");
  return missing;
}

function cleanGuess(guess: string | undefined): string | undefined {
  const cleaned = (guess ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_GUESS_LENGTH).trim();
  return cleaned || undefined;
}

export const ASSUMPTIONS_HEADING = "**What I assumed**";

/** The "What I assumed" note that goes at the top of the first task. */
export function formatAssumptionsNote(
  missing: MissingAnswer[],
  assumptions?: { whoFor?: string; mainThing?: string }
): string {
  const lines: string[] = [];
  if (missing.includes("whoFor")) {
    lines.push(`- It's for: ${cleanGuess(assumptions?.whoFor) ?? NOT_GIVEN}`);
  }
  if (missing.includes("mainThing")) {
    lines.push(`- The main thing it must do: ${cleanGuess(assumptions?.mainThing) ?? NOT_GIVEN}`);
  }
  const notSaid = [
    missing.includes("whoFor") ? "who it's for" : null,
    missing.includes("mainThing") ? "what it must do" : null,
  ]
    .filter(Boolean)
    .join(" or ");
  // A quote block, so the task screen can show it as the amber "What I assumed" box.
  return [
    `${ASSUMPTIONS_HEADING} (you didn't say ${notSaid}, so I guessed):`,
    "",
    ...lines,
    "",
    "If I guessed wrong, correct your project's description. To rebuild these starter tasks from it, use **AI Generate Tasks** on the board and choose **Replace existing board**.",
  ]
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function prependAssumptionsNote(description: string | undefined, note: string): string {
  const body = description?.trim();
  return body ? `${note}\n\n${body}` : note;
}
