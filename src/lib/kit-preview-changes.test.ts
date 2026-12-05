import { describe, it, expect } from "vitest";
import { kitChanges, type KitPreviewData } from "./kit-preview-changes";
import type { Seg } from "./kit-summary";

const text = (segs: Seg[]) =>
  segs.map((s) => ("chip" in s ? `[${s.chip.name}]` : "br" in s ? "\n" : s.text)).join("");

// The mock's example: Recipe Swap, already on the Web Application kit, adding AI App / Agent.
const RECIPE_SWAP: KitPreviewData = {
  agents: { add: [], onBoard: ["Planner", "Full Stack Engineer", "Code Reviewer", "QA Engineer"] },
  workflows: { add: ["AI / ML Feature"], onBoard: ["Bug Fix", "Technical Spike"] },
  labels: {
    add: [
      { name: "Prompt", color: "emerald" },
      { name: "Eval", color: "blue" },
      { name: "Dataset", color: "amber" },
    ],
    onBoard: [
      { name: "Bug", color: "red" },
      { name: "Feature", color: "violet" },
      { name: "Integration", color: "cyan" },
    ],
  },
  triggers: {
    add: [
      { labelName: "Integration", workflowName: "AI / ML Feature" },
      { labelName: "Prompt", workflowName: "AI / ML Feature" },
      { labelName: "Dataset", workflowName: "Technical Spike" },
      { labelName: "Eval", workflowName: "Technical Spike" },
    ],
    kept: [
      { labelName: "Bug", workflowName: "Bug Fix" },
      { labelName: "Feature", workflowName: "Bug Fix" },
    ],
  },
  cards: { count: 2, labelNames: ["Integration"], workflowNames: ["AI / ML Feature"] },
  hasExisting: true,
  nothingToAdd: false,
};

describe("kit window: what this changes on this board", () => {
  it("matches the mock on a computer", () => {
    const c = kitChanges(RECIPE_SWAP, false);
    expect(c.added.map(text)).toEqual([
      "1 workflow: AI / ML Feature",
      "3 labels: [Prompt] [Eval] [Dataset]",
      "4 triggers: Integration and Prompt start AI / ML Feature; Dataset and Eval start Technical Spike",
    ]);
    expect(c.kept.map(text)).toEqual([
      "All 4 agents: Planner, Full Stack Engineer, Code Reviewer, QA Engineer",
      "2 workflows: Bug Fix, Technical Spike",
      "3 labels: Bug, Feature, Integration",
      "2 triggers: Bug and Feature keep the workflows they start today",
    ]);
  });

  it("matches the mock on a phone", () => {
    const c = kitChanges(RECIPE_SWAP, true);
    expect(c.added.map(text)).toEqual(["1 workflow, 3 labels, 4 triggers"]);
    expect(c.kept.map(text)).toEqual(["4 agents, 2 workflows, 3 labels, 2 triggers"]);
  });

  it("names new agents and counts your own agents that join", () => {
    const c = kitChanges(
      {
        ...RECIPE_SWAP,
        agents: {
          add: [
            { role: "Code Reviewer", joins: false },
            { role: "DevOps Engineer", joins: false },
            { role: "Planner", joins: true },
          ],
          onBoard: ["QA Engineer"],
        },
      },
      false
    );
    expect(c.added.slice(0, 2).map(text)).toEqual([
      "2 agents: Code Reviewer, DevOps Engineer",
      "1 of your agents joins this team",
    ]);
    expect(text(c.kept[0])).toBe("1 agent: QA Engineer");
  });

  it("is empty when nothing would be added", () => {
    const none = kitChanges(
      { ...RECIPE_SWAP, workflows: { add: [], onBoard: [] }, labels: { add: [], onBoard: [] }, triggers: { add: [], kept: [] } },
      true
    );
    expect(none.added).toEqual([]);
  });
});
