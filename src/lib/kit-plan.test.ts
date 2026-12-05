import { describe, it, expect } from "vitest";
import {
  planKitApply,
  shortList,
  shortListParts,
  triggerSentence,
  keptTriggerSentence,
  countsLine,
  cardsNoteSentence,
  joinAnd,
  joinOr,
  friendlyProblemReason,
  type KitSource,
  type BoardSnapshot,
} from "./kit-plan";

const KIT: KitSource = {
  agentRoles: [
    { role: "Full Stack Engineer", name_suggestion: "Atlas" },
    { role: "QA Engineer", name_suggestion: "Sentinel" },
    { role: "ML Engineer", name_suggestion: "Neuron" },
  ],
  labelPresets: [
    { name: "Bug", color: "red" },
    { name: "Integration", color: "blue" },
    { name: "Prompt", color: "purple" },
  ],
  workflows: [
    { libraryTemplateId: "lib-bug", name: "Bug Fix" },
    { libraryTemplateId: "lib-ai", name: "AI / ML Feature" },
  ],
  triggers: [
    { labelName: "Bug", libraryTemplateId: "lib-bug", isPrimary: false },
    { labelName: "Integration", libraryTemplateId: "lib-ai", isPrimary: true },
    { labelName: "Prompt", libraryTemplateId: "lib-ai", isPrimary: false },
  ],
};

const EMPTY: BoardSnapshot = {
  teamAgents: [],
  ownedAgents: [],
  workflows: [],
  labels: [],
  triggers: [],
  openLabelledCards: [],
};

describe("planKitApply", () => {
  it("adds everything to an empty board", () => {
    const plan = planKitApply(KIT, EMPTY);
    expect(plan.agents.create.map((a) => a.nameSuggestion)).toEqual(["Atlas", "Sentinel", "Neuron"]);
    expect(plan.workflows.add.map((w) => w.name)).toEqual(["Bug Fix", "AI / ML Feature"]);
    expect(plan.labels.add).toHaveLength(3);
    expect(plan.triggers.add.map((t) => t.labelName)).toEqual(["Bug", "Integration", "Prompt"]);
    expect(plan.hasExisting).toBe(false);
    expect(plan.nothingToAdd).toBe(false);
    expect(plan.cards.taskIds).toEqual([]);
  });

  it("reuses team agents first, then agents you own, matching roles ignoring capitals", () => {
    const plan = planKitApply(KIT, {
      ...EMPTY,
      teamAgents: [{ id: "t1", name: "Atlas", role: "full stack engineer" }],
      ownedAgents: [
        { id: "o0", name: "Atlas 2", role: "Full Stack Engineer" },
        { id: "o1", name: "Sentinel", role: "QA Engineer" },
      ],
    });
    expect(plan.agents.onBoard).toEqual([{ role: "Full Stack Engineer", botId: "t1", name: "Atlas" }]);
    expect(plan.agents.join).toEqual([{ role: "QA Engineer", botId: "o1", name: "Sentinel" }]);
    expect(plan.agents.create.map((a) => a.role)).toEqual(["ML Engineer"]);
    expect(plan.hasExisting).toBe(true);
  });

  it("never adds a workflow the board already has (by name), and points new triggers at the board's copy", () => {
    const plan = planKitApply(KIT, {
      ...EMPTY,
      workflows: [{ id: "wf-bug", name: " bug fix " }],
    });
    expect(plan.workflows.add.map((w) => w.name)).toEqual(["AI / ML Feature"]);
    expect(plan.workflows.onBoard).toEqual([{ id: "wf-bug", name: " bug fix ", libraryTemplateId: "lib-bug" }]);
    const bug = plan.triggers.add.find((t) => t.labelName === "Bug")!;
    expect(bug.boardTemplateId).toBe("wf-bug");
  });

  it("keeps a trigger the board already has instead of adding the kit's", () => {
    const plan = planKitApply(KIT, {
      ...EMPTY,
      workflows: [{ id: "wf-mine", name: "My Bug Flow" }],
      labels: [{ id: "l-bug", name: "bug", color: "orange" }],
      triggers: [{ labelId: "l-bug", templateId: "wf-mine" }],
    });
    expect(plan.triggers.kept).toEqual([{ labelName: "bug", labelColor: "orange", workflowName: "My Bug Flow" }]);
    expect(plan.triggers.add.map((t) => t.labelName)).toEqual(["Integration", "Prompt"]);
    expect(plan.labels.onBoard).toEqual([{ name: "bug", color: "orange" }]);
    expect(plan.labels.add.map((l) => l.name)).toEqual(["Integration", "Prompt"]);
  });

  it("skips a trigger whose label is neither on the board nor made by the kit", () => {
    const plan = planKitApply(
      { ...KIT, triggers: [{ labelName: "Ghost", libraryTemplateId: "lib-bug", isPrimary: true }] },
      EMPTY
    );
    expect(plan.triggers.add).toEqual([]);
  });

  it("counts each open card with no workflow once, only for labels that get a new trigger", () => {
    const plan = planKitApply(KIT, {
      ...EMPTY,
      labels: [
        { id: "l-int", name: "Integration", color: "blue" },
        { id: "l-prompt", name: "Prompt", color: "purple" },
        { id: "l-bug", name: "Bug", color: "red" },
      ],
      triggers: [{ labelId: "l-bug", templateId: "wf-x" }],
      openLabelledCards: [
        { taskId: "c1", labelId: "l-int", hasWorkflow: false },
        { taskId: "c1", labelId: "l-prompt", hasWorkflow: false },
        { taskId: "c2", labelId: "l-int", hasWorkflow: false },
        { taskId: "c3", labelId: "l-int", hasWorkflow: true },
        { taskId: "c4", labelId: "l-bug", hasWorkflow: false },
      ],
    });
    expect(plan.cards.taskIds).toEqual(["c1", "c2"]);
    expect(plan.cards.pairs).toEqual([
      { taskId: "c1", labelIds: ["l-int", "l-prompt"] },
      { taskId: "c2", labelIds: ["l-int"] },
    ]);
    expect(plan.cards.labels.map((l) => l.name)).toEqual(["Integration", "Prompt"]);
    expect(plan.cards.workflowNames).toEqual(["AI / ML Feature"]);
  });

  it("reports nothing to add when everything is already there", () => {
    const plan = planKitApply(KIT, {
      ...EMPTY,
      teamAgents: [
        { id: "a", name: "A", role: "Full Stack Engineer" },
        { id: "b", name: "B", role: "QA Engineer" },
        { id: "c", name: "C", role: "ML Engineer" },
      ],
      workflows: [
        { id: "w1", name: "Bug Fix" },
        { id: "w2", name: "AI / ML Feature" },
      ],
      labels: [
        { id: "l1", name: "Bug", color: "red" },
        { id: "l2", name: "Integration", color: "blue" },
        { id: "l3", name: "Prompt", color: "purple" },
      ],
      triggers: [
        { labelId: "l1", templateId: "w1" },
        { labelId: "l2", templateId: "w2" },
        { labelId: "l3", templateId: "w2" },
      ],
    });
    expect(plan.nothingToAdd).toBe(true);
    expect(plan.hasExisting).toBe(true);
  });

  it("de-duplicates repeated kit roles, labels and workflows", () => {
    const plan = planKitApply(
      {
        agentRoles: [{ role: "QA" }, { role: "qa" }],
        labelPresets: [{ name: "Bug", color: "red" }, { name: "BUG", color: "blue" }],
        workflows: [
          { libraryTemplateId: "a", name: "Flow" },
          { libraryTemplateId: "a", name: "Flow" },
          { libraryTemplateId: "b", name: "flow" },
        ],
        triggers: [
          { labelName: "Bug", libraryTemplateId: "a", isPrimary: true },
          { labelName: "bug", libraryTemplateId: "b", isPrimary: false },
        ],
      },
      EMPTY
    );
    expect(plan.agents.create).toHaveLength(1);
    expect(plan.labels.add).toHaveLength(1);
    expect(plan.workflows.add).toHaveLength(1);
    expect(plan.triggers.add).toHaveLength(1);
  });
});

describe("wording helpers", () => {
  it("joins lists in plain English", () => {
    expect(joinAnd([])).toBe("");
    expect(joinAnd(["A"])).toBe("A");
    expect(joinAnd(["A", "B"])).toBe("A and B");
    expect(joinAnd(["A", "B", "C"])).toBe("A, B and C");
    expect(joinOr(["A", "B", "C"])).toBe("A, B or C");
  });

  it("keeps long lists short", () => {
    expect(shortList(["a", "b", "c", "d", "e", "f"])).toBe("a, b, c, d, e, f");
    expect(shortList(["a", "b", "c", "d", "e", "f", "g", "h"])).toBe("a, b, c, d, e and 3 more");
    expect(shortListParts([1, 2, 3, 4, 5, 6, 7])).toEqual({ shown: [1, 2, 3, 4, 5], more: 2 });
    expect(shortListParts([1, 2])).toEqual({ shown: [1, 2], more: 0 });
  });

  it("groups new triggers by the workflow they start", () => {
    expect(
      triggerSentence([
        { labelName: "Integration", workflowName: "AI / ML Feature" },
        { labelName: "Prompt", workflowName: "AI / ML Feature" },
        { labelName: "Dataset", workflowName: "Technical Spike" },
        { labelName: "Eval", workflowName: "Technical Spike" },
      ])
    ).toBe("Integration and Prompt start AI / ML Feature; Dataset and Eval start Technical Spike");
    expect(triggerSentence([{ labelName: "Bug", workflowName: "Bug Fix" }])).toBe("Bug starts Bug Fix");
  });

  it("describes kept triggers", () => {
    expect(keptTriggerSentence([{ labelName: "Bug" }, { labelName: "Feature" }])).toBe(
      "Bug and Feature keep the workflows they start today"
    );
    expect(keptTriggerSentence([{ labelName: "Bug" }])).toBe("Bug keeps the workflow it starts today");
  });

  it("builds a counts line without zeros", () => {
    expect(countsLine({ workflows: 1, labels: 3, triggers: 4 })).toBe("1 workflow, 3 labels, 4 triggers");
    expect(countsLine({ agents: 4, workflows: 2, labels: 3, triggers: 2 })).toBe(
      "4 agents, 2 workflows, 3 labels, 2 triggers"
    );
  });

  it("describes the cards that will get a workflow", () => {
    expect(cardsNoteSentence({ count: 0, labelNames: [], workflowNames: [] })).toBeNull();
    expect(
      cardsNoteSentence({ count: 2, labelNames: ["Integration"], workflowNames: ["AI / ML Feature"] })
    ).toBe("2 existing cards labelled Integration will get the AI / ML Feature workflow, because of the new trigger.");
    expect(
      cardsNoteSentence({ count: 1, labelNames: ["Integration", "Prompt"], workflowNames: ["AI / ML Feature"] }, true)
    ).toBe("1 card labelled Integration or Prompt will get a workflow.");
  });

  it("turns problems into plain English", () => {
    expect(friendlyProblemReason("Couldn't copy the agent's skills: boom")).toBe("The agent's skills couldn't be copied.");
    expect(friendlyProblemReason("update failed")).toBe("Something went wrong while adding it.");
  });
});
