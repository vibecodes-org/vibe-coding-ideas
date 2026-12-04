import type { MissingAnswer } from "@/lib/onboarding-answers";

export interface OnboardingBoardPromptInput {
  title: string;
  description: string | null;
  kit: { name: string; category: string | null } | null;
  allowedColumns: string[];
  labelNames: string[];
  missing: MissingAnswer[];
}

const MISSING_WORDS: Record<MissingAnswer, string> = {
  whoFor: "who it is for",
  mainThing: "the main thing it must do",
};

/** Build the user prompt for first-board generation. */
export function buildOnboardingBoardPrompt(input: OnboardingBoardPromptInput): string {
  const { title, description, kit, allowedColumns, labelNames, missing } = input;
  const parts = [
    "Generate a structured task board for this project. Give each task a clear title, a description in the form set out in your instructions, an appropriate column placement, and relevant labels from the available list.",
    "The FIRST task should always be a project scaffolding/setup task (e.g. \"Set up project repository and development environment\") that covers initial setup, tooling, and dependencies.",
    "---",
    `**Project Title:** ${title}`,
    `**Project Description:**\n${description}`,
  ];

  if (missing.length > 0) {
    parts.push(
      `The person skipped these questions: ${missing.map((m) => MISSING_WORDS[m]).join(" and ")}. For each one, make one sensible guess that fits the project name and type, base the tasks on it, and return the guesses in \`assumptions\` (whoFor / mainThing, one short sentence each). Do not mention the guesses inside the tasks.`
    );
  }

  if (kit) {
    parts.push(
      `**Project Type:** ${kit.name}${kit.category ? ` (${kit.category})` : ""}`,
      "Use this project type to inform the tech stack, tooling, and scaffolding steps. Tailor tasks to this type of project."
    );
  }

  if (allowedColumns.length > 0) {
    parts.push(
      `**Allowed Columns:** ${allowedColumns.join(", ")}`,
      "IMPORTANT: Only place tasks in these columns. This is a brand-new project — no tasks should be In Progress, Verify, or Done."
    );
  }

  if (labelNames.length > 0) {
    parts.push(
      `**Available Labels:** ${labelNames.join(", ")}`,
      "Assign 1-2 relevant labels to each task from this list. Use exact label names."
    );
  }

  return parts.join("\n\n");
}
