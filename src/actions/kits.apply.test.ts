import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeResult, type FakeCall } from "@/test/fake-supabase";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("./idea-agents", () => ({ allocateAllAgents: vi.fn() }));
vi.mock("./board", () => ({ triggerAutoRulesForTasks: vi.fn() }));
vi.mock("./bots", () => ({ cloneBotProfile: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { createClient } from "@/lib/supabase/server";
import { allocateAllAgents } from "./idea-agents";
import { triggerAutoRulesForTasks } from "./board";
import { applyKit, previewKit } from "./kits";

// Card #443: adding a kit to a board that is already set up must not add a
// workflow twice, must count only triggers that were really saved, and must
// only start workflows on open cards that have none.

const USER = "22222222-2222-4222-a222-222222222222";

const KIT = {
  id: "kit-ai",
  name: "AI App / Agent",
  icon: "🤖",
  agent_roles: [{ role: "QA Engineer", name_suggestion: "Sentinel" }],
  label_presets: [
    { name: "Bug", color: "red" },
    { name: "Prompt", color: "emerald" },
  ],
};

const MAPPINGS = [
  { label_name: "Bug", is_primary: false, template: { id: "lib-bug", name: "Bug Fix", description: null, steps: [], is_active: true } },
  { label_name: "Integration", is_primary: true, template: { id: "lib-ai", name: "AI / ML Feature", description: null, steps: [], is_active: true } },
  { label_name: "Prompt", is_primary: false, template: { id: "lib-ai", name: "AI / ML Feature", description: null, steps: [], is_active: true } },
];

function setup(opts: { ruleInsert?: (c: FakeCall) => FakeResult } = {}) {
  let n = 0;
  const fake = fakeSupabase({
    tables: {
      project_kits: () => ({ data: KIT }),
      kit_workflow_mappings: () => ({ data: MAPPINGS }),
      idea_agents: () => ({ data: [{ bot_id: "qa", bot_profiles: { id: "qa", name: "Sentinel", role: "QA Engineer" } }] }),
      bot_profiles: () => ({ data: [] }),
      workflow_templates: (c) =>
        c.op === "insert" ? { data: { id: `wf-new-${++n}` } } : { data: [{ id: "wf-bug", name: "Bug Fix" }] },
      board_labels: (c) =>
        c.op === "insert"
          ? { data: { id: `label-new-${++n}` } }
          : {
              data: [
                { id: "l-bug", name: "Bug", color: "red" },
                { id: "l-int", name: "Integration", color: "cyan" },
              ],
            },
      workflow_auto_rules: (c) =>
        c.op === "insert"
          ? (opts.ruleInsert?.(c) ?? { data: { id: "rule" } })
          : { data: [{ label_id: "l-bug", template_id: "wf-bug" }] },
      board_task_labels: () => ({
        data: [
          { task_id: "card-1", label_id: "l-int", board_tasks: { archived: false, workflow_step_total: 0 } },
          { task_id: "card-2", label_id: "l-int", board_tasks: { archived: false, workflow_step_total: 0 } },
          { task_id: "card-3", label_id: "l-int", board_tasks: { archived: false, workflow_step_total: 4 } },
        ],
      }),
      ideas: () => ({ error: null }),
    },
  });
  Object.assign(fake.client, { auth: { getUser: async () => ({ data: { user: { id: USER } } }) } });
  vi.mocked(createClient).mockResolvedValue(fake.client as never);
  return fake;
}

beforeEach(() => {
  vi.mocked(allocateAllAgents).mockReset();
  vi.mocked(triggerAutoRulesForTasks).mockReset();
});

describe("previewKit", () => {
  it("says what would be added and what is already on the board, and changes nothing", async () => {
    const fake = setup();
    const preview = await previewKit("idea", "kit-ai");

    expect(preview.agents).toEqual({ add: [], onBoard: ["QA Engineer"] });
    expect(preview.workflows).toEqual({ add: ["AI / ML Feature"], onBoard: ["Bug Fix"] });
    expect(preview.labels.add).toEqual([{ name: "Prompt", color: "emerald" }]);
    expect(preview.triggers.add.map((t) => t.labelName)).toEqual(["Integration", "Prompt"]);
    expect(preview.triggers.kept).toEqual([{ labelName: "Bug", workflowName: "Bug Fix" }]);
    expect(preview.cards).toEqual({ count: 2, labelNames: ["Integration"], workflowNames: ["AI / ML Feature"] });
    expect(preview.hasExisting).toBe(true);
    expect(preview.nothingToAdd).toBe(false);
    expect(fake.calls.filter((c) => c.op !== "select")).toEqual([]);
  });

  it("throws when the board can't be read, so the window can keep Apply off", async () => {
    const fake = setup();
    Object.assign(fake.client, {
      from: (table: string) => {
        const chain = fakeSupabase({
          tables: {
            [table]: () => (table === "board_labels" ? { error: { message: "down" } } : table === "project_kits" ? { data: KIT } : { data: [] }),
          },
        }).client.from(table as "board_labels");
        return chain;
      },
    });
    await expect(previewKit("idea", "kit-ai")).rejects.toThrow("down");
  });
});

describe("applyKit on a board that is already set up", () => {
  it("adds only the missing workflow, label and triggers", async () => {
    const fake = setup();
    const result = await applyKit("idea", "kit-ai");

    const workflowInserts = fake.writesTo("workflow_templates", "insert");
    expect(workflowInserts.map((c) => (c.payload as { name: string }).name)).toEqual(["AI / ML Feature"]);
    expect(fake.writesTo("board_labels", "insert").map((c) => (c.payload as { name: string }).name)).toEqual(["Prompt"]);
    expect(fake.writesTo("workflow_auto_rules", "insert")).toHaveLength(2);
    expect(result.templatesImported).toBe(1);
    expect(result.labelsCreated).toBe(1);
    expect(result.triggersCreated).toBe(2);
    expect(result.agentsCreated).toBe(0);
    expect(result.agentsSkipped).toBe(1);
    expect(allocateAllAgents).not.toHaveBeenCalled();
    expect(result.summary).toMatchObject({
      kitName: "AI App / Agent",
      kitIcon: "🤖",
      mode: "topup",
      agents: { created: [], joined: [], onBoard: ["QA Engineer"] },
      workflows: { added: ["AI / ML Feature"], onBoard: ["Bug Fix"] },
      triggers: { kept: 1 },
      cards: { count: 2, labels: [{ name: "Integration", color: "cyan" }] },
      problems: [],
    });
  });

  it("starts the new workflow only on open cards that have none", async () => {
    setup();
    await applyKit("idea", "kit-ai");
    expect(triggerAutoRulesForTasks).toHaveBeenCalledWith(
      [
        { taskId: "card-1", labelIds: ["l-int"] },
        { taskId: "card-2", labelIds: ["l-int"] },
      ],
      "idea"
    );
  });

  it("counts only triggers the database really saved", async () => {
    let i = 0;
    setup({
      ruleInsert: () =>
        ++i === 1 ? { error: { message: "duplicate key", code: "23505" } as never } : { data: { id: "rule" } },
    });
    const result = await applyKit("idea", "kit-ai");

    expect(result.triggersCreated).toBe(1);
    expect(result.summary.triggers.added.map((t) => t.labelName)).toEqual(["Prompt"]);
    // The refused trigger was for Integration, so no card gets a workflow.
    expect(triggerAutoRulesForTasks).not.toHaveBeenCalled();
    expect(result.summary.cards.count).toBe(0);
    // A trigger that already exists isn't a problem to report.
    expect(result.summary.problems).toEqual([]);
  });

  it("reports a trigger the database refused for another reason", async () => {
    setup({ ruleInsert: () => ({ error: { message: "permission denied" } }) });
    const result = await applyKit("idea", "kit-ai");

    expect(result.triggersCreated).toBe(0);
    expect(result.summary.problems.map((p) => p.what)).toEqual([
      "the trigger for the Integration label",
      "the trigger for the Prompt label",
    ]);
  });
});
