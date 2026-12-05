import { describe, it, expect, vi } from "vitest";
import { fakeSupabase, type FakeResult } from "@/test/fake-supabase";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("./idea-agents", () => ({ allocateAllAgents: vi.fn() }));
vi.mock("./board", () => ({ triggerAutoRulesForTasks: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { createClient } from "@/lib/supabase/server";
import { applyKit } from "./kits";

// Card 8d972387, item 5: applying a project type twice copied its workflows a
// second time, and the success message counted rules that were never created.

const USER = "22222222-2222-4222-a222-222222222222";
const LABEL = "label-feature";

function setup(opts: {
  existingTemplates?: { id: string; name: string }[];
  existingRules?: { label_id: string }[];
  ruleInsert?: FakeResult;
}) {
  const fake = fakeSupabase({
    tables: {
      project_kits: () => ({
        data: { id: "kit", agent_roles: [], label_presets: [], workflow_library_template_id: null },
      }),
      kit_workflow_mappings: () => ({
        data: [
          {
            label_name: "Feature",
            is_primary: true,
            workflow_library_template_id: "lib1",
            // The kit apply reads the library workflow joined onto its mapping.
            template: { id: "lib1", name: "Feature Workflow", description: null, steps: [], is_active: true },
          },
        ],
      }),
      board_labels: () => ({ data: [{ id: LABEL, name: "Feature", color: "blue" }] }),
      workflow_library_templates: () => ({
        data: { id: "lib1", name: "Feature Workflow", description: null, steps: [] },
      }),
      workflow_templates: (c) =>
        c.op === "insert" ? { data: { id: "t-new" } } : { data: opts.existingTemplates ?? [] },
      workflow_auto_rules: (c) =>
        c.op === "insert"
          ? (opts.ruleInsert ?? { data: { id: "r-new" } })
          : { data: opts.existingRules ?? [] },
      ideas: () => ({ error: null }),
    },
  });
  Object.assign(fake.client, { auth: { getUser: async () => ({ data: { user: { id: USER } } }) } });
  vi.mocked(createClient).mockResolvedValue(fake.client as never);
  return fake;
}

describe("applyKit (app) — workflows", () => {
  it("imports the workflow and its trigger on the first apply", async () => {
    const fake = setup({});
    const result = await applyKit("idea", "kit");
    expect(fake.writesTo("workflow_templates", "insert")).toHaveLength(1);
    expect(fake.writesTo("workflow_auto_rules", "insert")).toHaveLength(1);
    expect(result.templatesImported).toBe(1);
    expect(result.triggersCreated).toBe(1);
  });

  it("does not copy the workflow or add a trigger again on a second apply", async () => {
    const fake = setup({
      existingTemplates: [{ id: "t-old", name: "Feature Workflow" }],
      existingRules: [{ label_id: LABEL }],
    });
    const result = await applyKit("idea", "kit");
    expect(fake.writesTo("workflow_templates", "insert")).toHaveLength(0);
    expect(fake.writesTo("workflow_auto_rules", "insert")).toHaveLength(0);
    expect(result.templatesImported).toBe(0);
    expect(result.triggersCreated).toBe(0);
  });

  it("reuses an existing copy of the workflow for a label that has no trigger yet", async () => {
    const fake = setup({ existingTemplates: [{ id: "t-old", name: "Feature Workflow" }] });
    const result = await applyKit("idea", "kit");
    expect(fake.writesTo("workflow_templates", "insert")).toHaveLength(0);
    const [rule] = fake.writesTo("workflow_auto_rules", "insert");
    expect((rule.payload as { template_id: string }).template_id).toBe("t-old");
    expect(result.templatesImported).toBe(0);
    expect(result.triggersCreated).toBe(1);
  });

  it("does not count a trigger whose insert failed", async () => {
    setup({ ruleInsert: { data: null, error: { message: "duplicate key" } } });
    const result = await applyKit("idea", "kit");
    expect(result.triggersCreated).toBe(0);
    expect(result.autoRuleCreated).toBe(false);
  });
});
