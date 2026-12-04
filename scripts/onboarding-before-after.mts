// Before/after check for the onboarding questions (card 9d65f875).
// Prints the real system + user prompt for an invented project so it can be piped to
// `claude -p --model sonnet` (subscription, no API spend).
// Usage: node scripts/onboarding-before-after.mts <name> <blank|full|extra>
import { NEW_BOARD_SYSTEM_PROMPT } from "../src/lib/generate-tasks-stream.ts";
import { buildOnboardingBoardPrompt } from "../src/lib/onboarding-board-prompt.ts";
import { combineProjectAnswers, missingProjectAnswers } from "../src/lib/onboarding-answers.ts";

const SAMPLES: Record<string, { whoFor: string; mainThing: string; extra: string }> = {
  Plantpal: { whoFor: "Beginner indoor gardeners", mainThing: "Remind me when each plant needs water or light, based on its species", extra: "Phone-first" },
  Gigbook: { whoFor: "Small venues and local bands", mainThing: "Let bands request a slot and let venues accept and schedule them", extra: "" },
  Tidyhome: { whoFor: "Housemates sharing a flat", mainThing: "Split chores fairly and track who did what", extra: "Free to use" },
};

const [name, variant] = process.argv.slice(2);
const a = SAMPLES[name];
const answers =
  variant === "full" ? a : variant === "extra" ? { whoFor: "", mainThing: "", extra: a.extra || "Keep it simple" } : { whoFor: "", mainThing: "", extra: "" };
const description = combineProjectAnswers(answers) ?? name;
const prompt = buildOnboardingBoardPrompt({
  title: name,
  description,
  kit: { name: "Web Application", category: null },
  allowedColumns: ["Backlog", "To Do"],
  labelNames: ["Feature", "Bug", "Chore"],
  missing: missingProjectAnswers(description, name),
});
console.log(
  `${NEW_BOARD_SYSTEM_PROMPT}\n\n=====\n\n${prompt}\n\n=====\nReply with JSON only: {"tasks":[{"title","description","columnName","labels"}],"assumptions":{"whoFor","mainThing"}} (assumptions only if asked).`
);
