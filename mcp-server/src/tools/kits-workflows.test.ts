import { describe, it, expect, vi, beforeEach } from "vitest";
import type { McpContext } from "../context";
import { fakeSupabase, type FakeResult } from "../../../src/test/fake-supabase";

vi.mock("../../../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const applyAutoRuleRetroactively = vi.fn();
vi.mock("./workflows", () => ({
  applyAutoRuleRetroactively: (...args: unknown[]) => applyAutoRuleRetroactively(...args),
}));

import { applyKitToIdea } from "./kits";

// Card 8d972387, items 5 and 7: applying a project type from Claude Code must
// not copy workflows twice, and must attach the new workflows to cards that
// already carry a matching label (the website already does both).

const OWNER = "00000000-0000-4000-a000-000000000001";
const IDEA = "00000000-0000-4000-a000-0000000000aa";
const KIT = "00000000-0000-4000-a000-0000000000bb";
const LABEL = "label-feature";

function ctxFor(fake: ReturnType<typeof fakeSupabase>): McpContext {
  return { supabase: fake.client, userId: OWNER, ownerUserId: OWNER, sessionId: "s" } as unknown as McpContext;
}

function setup(opts: {
  existingTemplates?: { id: string; name: string }[];
  existingRules?: { label_id: string }[];
  ruleInsert?: FakeResult;
}) {
  return fakeSupabase({
    tables: {
      project_kits: () => ({
        data: { id: KIT, agent_roles: [], label_presets: [], workflow_library_template_id: null },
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
}

beforeEach(() => {
  applyAutoRuleRetroactively.mockReset();
  applyAutoRuleRetroactively.mockResolvedValue({ applied: 2, skipped: 0, suggested: 1, total: 3 });
});

describe("MCP kit apply — workflows", () => {
  it("attaches the new workflow to cards that already carry the label (item 7)", async () => {
    const fake = setup({});
    const result = await applyKitToIdea(ctxFor(fake), IDEA, KIT);

    expect(applyAutoRuleRetroactively).toHaveBeenCalledTimes(1);
    expect(applyAutoRuleRetroactively.mock.calls[0][1]).toEqual({ rule_id: "r-new" });
    expect(result.triggersCreated).toBe(1);
    expect(result.workflowsAttachedToCards).toBe(2);
    expect(result.workflowsSuggestedOnCards).toBe(1);
  });

  it("still succeeds and says so when attaching to existing cards fails", async () => {
    applyAutoRuleRetroactively.mockRejectedValue(new Error("boom"));
    const fake = setup({});
    const result = await applyKitToIdea(ctxFor(fake), IDEA, KIT);
    expect(result.success).toBe(true);
    expect(result.workflowsAttachedToCards).toBe(0);
    expect(result.retroactiveError).toBe("boom");
  });

  it("does not copy the workflow or add a trigger again on a second apply (item 5)", async () => {
    const fake = setup({
      existingTemplates: [{ id: "t-old", name: "Feature Workflow" }],
      existingRules: [{ label_id: LABEL }],
    });
    const result = await applyKitToIdea(ctxFor(fake), IDEA, KIT);

    expect(fake.writesTo("workflow_templates", "insert")).toHaveLength(0);
    expect(fake.writesTo("workflow_auto_rules", "insert")).toHaveLength(0);
    expect(result.templatesImported).toBe(0);
    expect(result.triggersCreated).toBe(0);
    expect(applyAutoRuleRetroactively).not.toHaveBeenCalled();
  });

  it("does not count a trigger whose insert failed (item 5)", async () => {
    const fake = setup({ ruleInsert: { data: null, error: { message: "duplicate key" } } });
    const result = await applyKitToIdea(ctxFor(fake), IDEA, KIT);
    expect(result.triggersCreated).toBe(0);
    expect(applyAutoRuleRetroactively).not.toHaveBeenCalled();
  });
});
