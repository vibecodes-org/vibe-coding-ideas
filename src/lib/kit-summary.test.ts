import { describe, it, expect } from "vitest";
import { summaryTitle, summarySubtitle, summaryLines, problemText, lineText, type KitSummary } from "./kit-summary";

const FRESH: KitSummary = {
  ideaId: "i",
  kitId: "k",
  kitName: "Web App",
  kitIcon: "🌐",
  mode: "fresh",
  agents: { created: ["Front End Engineer", "QA Engineer"], joined: ["Full Stack Engineer", "UX Designer", "Code Reviewer"], onBoard: [] },
  workflows: { added: ["Feature Development", "Bug Fix", "Design Review"], onBoard: [] },
  labels: {
    added: [
      { name: "Feature", color: "blue" },
      { name: "Bug", color: "red" },
      { name: "UX Review", color: "lime" },
    ],
    onBoard: [],
  },
  triggers: {
    added: [
      { labelName: "Feature", labelColor: "blue", workflowName: "Feature Development" },
      { labelName: "Bug", labelColor: "red", workflowName: "Bug Fix" },
      { labelName: "UX Review", labelColor: "lime", workflowName: "Design Review" },
    ],
    kept: 0,
  },
  cards: { count: 0, labels: [] },
  problems: [],
};

const TOPUP: KitSummary = {
  ...FRESH,
  kitName: "AI App / Agent",
  kitIcon: "🤖",
  mode: "topup",
  agents: { created: [], joined: [], onBoard: ["A", "B", "C", "D"] },
  workflows: { added: ["AI / ML Feature"], onBoard: ["Bug Fix", "Feature Development"] },
  labels: {
    added: [
      { name: "Integration", color: "cyan" },
      { name: "Prompt", color: "emerald" },
      { name: "Model", color: "violet" },
    ],
    onBoard: [
      { name: "Bug", color: "red" },
      { name: "Feature", color: "blue" },
      { name: "Docs", color: "zinc" },
    ],
  },
  triggers: {
    added: [
      { labelName: "Integration", labelColor: "cyan", workflowName: "AI / ML Feature" },
      { labelName: "Prompt", labelColor: "emerald", workflowName: "AI / ML Feature" },
      { labelName: "Model", labelColor: "violet", workflowName: "AI / ML Feature" },
      { labelName: "Eval", labelColor: "amber", workflowName: "AI / ML Feature" },
    ],
    kept: 2,
  },
  cards: { count: 2, labels: [{ name: "Integration", color: "cyan" }, { name: "Prompt", color: "emerald" }] },
};

const texts = (s: KitSummary, compact: boolean) => summaryLines(s, compact).map(lineText);

describe("kit summary wording", () => {
  it("heads the strip with the kit and any problems", () => {
    expect(summaryTitle(FRESH)).toBe("🌐 Web App kit applied");
    expect(summaryTitle({ ...FRESH, problems: [{ what: "x", reason: "y" }] })).toBe("🌐 Web App kit applied, with one problem");
    expect(summaryTitle({ ...FRESH, kitIcon: "", problems: [{ what: "x", reason: "y" }, { what: "z", reason: "y" }] })).toBe(
      "Web App kit applied, with 2 problems"
    );
  });

  it("describes a fresh board on a computer", () => {
    expect(summarySubtitle(FRESH, false)).toBe("Here's what it set up on this board and where to find it. No cards were added.");
    expect(texts(FRESH, false)).toEqual([
      "5 agents on your AI team. 2 new (Front End Engineer, QA Engineer) and 3 of your existing agents (Full Stack Engineer, UX Designer, Code Reviewer).",
      "3 workflows: Feature Development, Bug Fix, Design Review.",
      "3 triggers. For example, tag a card Bug and it gets the Bug Fix workflow.",
      "3 labels: Feature Bug UX Review\nAdd them to a card from its Labels menu.",
    ]);
    expect(summaryLines(FRESH, false).map((l) => l.link?.label)).toEqual([
      "Open AI Team",
      "Open Workflows",
      "See triggers",
      undefined,
    ]);
  });

  it("describes a fresh board on a phone", () => {
    expect(summarySubtitle(FRESH, true)).toBe("What it set up and where to find it. No cards were added.");
    expect(texts(FRESH, true)).toEqual([
      "5 agents on your AI team. 2 new, 3 you already had.",
      "3 workflows and 3 triggers. Tag a card Bug and it gets Bug Fix.",
      "3 labels. Add them from a card's Labels menu.",
    ]);
  });

  it("describes a top-up, including cards that got a workflow and what was left alone", () => {
    expect(summarySubtitle(TOPUP, false)).toBe("It added only what this board didn't already have.");
    expect(texts(TOPUP, false)).toEqual([
      "1 workflow (AI / ML Feature) and 4 triggers.",
      "3 labels: Integration Prompt Model",
      "2 existing cards got a workflow because they're labelled Integration or Prompt.",
      "Already here, left as they were: 4 agents, 2 workflows, 3 labels, 2 triggers.",
    ]);
    expect(texts(TOPUP, true)[0]).toBe("1 workflow and 4 triggers.");
  });

  it("uses the short form and no example when something failed", () => {
    const failed: KitSummary = {
      ...FRESH,
      agents: { ...FRESH.agents, created: ["Front End Engineer"] },
      problems: [{ what: "the QA Engineer agent", reason: "Couldn't copy the agent's skills: boom" }],
    };
    expect(summarySubtitle(failed, false)).toBe("Everything else below was added.");
    expect(texts(failed, false)).toEqual([
      "4 agents on your AI team. 1 new, 3 you already had.",
      "3 workflows and 3 triggers.",
      "3 labels. Add them from a card's Labels menu.",
    ]);
    expect(problemText(failed.problems[0])).toEqual({
      bold: "Couldn't add the QA Engineer agent.",
      rest: "The agent's skills couldn't be copied. Trying again only adds what's missing.",
    });
  });
});
