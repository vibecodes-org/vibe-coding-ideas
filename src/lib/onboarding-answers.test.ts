import { describe, it, expect } from "vitest";
import {
  combineProjectAnswers,
  missingProjectAnswers,
  formatAssumptionsNote,
  prependAssumptionsNote,
} from "./onboarding-answers";
import { buildOnboardingBoardPrompt } from "./onboarding-board-prompt";

const blank = { whoFor: "", mainThing: "", extra: "" };

describe("combineProjectAnswers", () => {
  it("joins all answers with bold labels", () => {
    expect(combineProjectAnswers({ whoFor: " Parents ", mainThing: "Plan meals", extra: "Phone-first" })).toBe(
      "**Who it's for:** Parents\n\n**The main thing it must do:** Plan meals\n\n**Anything else:** Phone-first"
    );
  });
  it("leaves blank answers out", () => {
    expect(combineProjectAnswers({ ...blank, mainThing: "Plan meals" })).toBe(
      "**The main thing it must do:** Plan meals"
    );
  });
  it("returns undefined when all blank or whitespace", () => {
    expect(combineProjectAnswers(blank)).toBeUndefined();
    expect(combineProjectAnswers({ whoFor: "  ", mainThing: "\n", extra: " " })).toBeUndefined();
  });
});

describe("missingProjectAnswers", () => {
  it("both missing for empty, null, or title-only descriptions", () => {
    expect(missingProjectAnswers("", "Plantpal")).toEqual(["whoFor", "mainThing"]);
    expect(missingProjectAnswers(null, "Plantpal")).toEqual(["whoFor", "mainThing"]);
    expect(missingProjectAnswers("Plantpal", "Plantpal")).toEqual(["whoFor", "mainThing"]);
  });
  it("nothing missing when both answered", () => {
    const d = combineProjectAnswers({ whoFor: "a", mainThing: "b", extra: "" })!;
    expect(missingProjectAnswers(d, "X")).toEqual([]);
  });
  it("reports the one skipped", () => {
    const d = combineProjectAnswers({ ...blank, mainThing: "b" })!;
    expect(missingProjectAnswers(d, "X")).toEqual(["whoFor"]);
    const d2 = combineProjectAnswers({ ...blank, whoFor: "a" })!;
    expect(missingProjectAnswers(d2, "X")).toEqual(["mainThing"]);
  });
  it("both missing when only Anything else was answered", () => {
    const d = combineProjectAnswers({ ...blank, extra: "Phone-first" })!;
    expect(missingProjectAnswers(d, "X")).toEqual(["whoFor", "mainThing"]);
  });
  it("nothing missing for a pasted write-up", () => {
    expect(missingProjectAnswers("A long write-up about my app.", "X")).toEqual([]);
  });
});

describe("assumptions note", () => {
  it("lists only skipped items and trims guesses", () => {
    const note = formatAssumptionsNote(["whoFor"], { whoFor: "  Gig\nfans ", mainThing: "ignored" });
    expect(note).toContain("- It's for: Gig fans");
    expect(note).not.toContain("main thing it must do:");
    expect(note).toContain("**What I assumed**");
    expect(note).toContain("**Replace existing board**");
  });
  it("names only what was missing, as a quote block", () => {
    const both = formatAssumptionsNote(["whoFor", "mainThing"], {});
    expect(both).toContain("(you didn't say who it's for or what it must do, so I guessed)");
    expect(both.split("\n").every((l) => l.startsWith(">"))).toBe(true);
    expect(formatAssumptionsNote(["mainThing"], {})).toContain("(you didn't say what it must do, so I guessed)");
    expect(both).not.toContain("skipped");
  });
  it("uses the fallback line when a guess is missing", () => {
    const note = formatAssumptionsNote(["whoFor", "mainThing"], {});
    expect(note).toContain("- It's for: not given, so these tasks are based on the project name");
    expect(note).toContain("- The main thing it must do: not given, so these tasks are based on the project name");
  });
  it("caps a guess at 200 characters", () => {
    const note = formatAssumptionsNote(["whoFor"], { whoFor: "x".repeat(500) });
    expect(note).toContain(`- It's for: ${"x".repeat(200)}\n`);
  });
  it("prepends to the description", () => {
    expect(prependAssumptionsNote("Body", "NOTE")).toBe("NOTE\n\nBody");
    expect(prependAssumptionsNote(undefined, "NOTE")).toBe("NOTE");
  });
});

describe("buildOnboardingBoardPrompt", () => {
  const base = { title: "T", description: "D", kit: null, allowedColumns: ["To Do"], labelNames: ["Feature"] };
  it("has no guess instruction when nothing was skipped", () => {
    const p = buildOnboardingBoardPrompt({ ...base, missing: [] });
    expect(p).not.toContain("assumptions");
    expect(p).toContain("**Project Description:**\nD");
  });
  it("asks for guesses when something was skipped", () => {
    const p = buildOnboardingBoardPrompt({ ...base, missing: ["whoFor", "mainThing"] });
    expect(p).toContain("skipped these questions: who it is for and the main thing it must do");
    expect(p).toContain("`assumptions`");
  });
});
