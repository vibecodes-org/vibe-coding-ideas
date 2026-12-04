import { describe, it, expect, vi } from "vitest";
import type { McpContext } from "../context";
import { fakeSupabase } from "../../../src/test/fake-supabase";

vi.mock("../../../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { applyKitToIdea } from "./kits";

// Card #443: applying a kit to a board that already has some of it adds only
// what's missing, and counts only what was really saved.

const OWNER = "00000000-0000-4000-a000-000000000001";
const ctxFor = (fake: ReturnType<typeof fakeSupabase>) =>
  ({ supabase: fake.client, userId: OWNER, ownerUserId: OWNER, sessionId: "s" }) as unknown as McpContext;

function setup(ruleInsertError: { message: string; code?: string } | null = null) {
  let n = 0;
  return fakeSupabase({
    tables: {
      project_kits: () => ({
        data: { id: "kit", agent_roles: [], label_presets: [{ name: "Prompt", color: "emerald" }], workflow_library_template_id: null },
      }),
      kit_workflow_mappings: () => ({
        data: [
          { label_name: "Bug", is_primary: false, template: { id: "lib-bug", name: "Bug Fix", description: null, steps: [], is_active: true } },
          { label_name: "Prompt", is_primary: true, template: { id: "lib-ai", name: "AI / ML Feature", description: null, steps: [], is_active: true } },
        ],
      }),
      workflow_templates: (c) => (c.op === "insert" ? { data: { id: `wf-new-${++n}` } } : { data: [{ id: "wf-bug", name: "Bug Fix" }] }),
      board_labels: (c) => (c.op === "insert" ? { data: { id: `l-new-${++n}` } } : { data: [{ id: "l-bug", name: "Bug", color: "red" }] }),
      workflow_auto_rules: (c) =>
        c.op === "insert"
          ? ruleInsertError
            ? { error: ruleInsertError }
            : { data: { id: "rule" } }
          : { data: [{ label_id: "l-bug", template_id: "wf-bug" }] },
    },
  });
}

describe("MCP kit apply on a board that already has some of the kit", () => {
  it("adds only the missing workflow, label and trigger", async () => {
    const fake = setup();
    const result = await applyKitToIdea(ctxFor(fake), "idea", "kit");

    expect(fake.writesTo("workflow_templates", "insert").map((c) => (c.payload as { name: string }).name)).toEqual([
      "AI / ML Feature",
    ]);
    expect(fake.writesTo("board_labels", "insert")).toHaveLength(1);
    expect(fake.writesTo("workflow_auto_rules", "insert")).toHaveLength(1);
    expect(result).toMatchObject({ templatesImported: 1, labelsCreated: 1, triggersCreated: 1 });
  });

  it("doesn't count a trigger the database refused", async () => {
    const fake = setup({ message: "duplicate key", code: "23505" });
    const result = await applyKitToIdea(ctxFor(fake), "idea", "kit");
    expect(result.triggersCreated).toBe(0);
  });
});
