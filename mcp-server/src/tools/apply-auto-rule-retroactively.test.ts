import { describe, it, expect, vi, beforeEach } from "vitest";
import type { McpContext } from "../context";
import { fakeSupabase } from "../../../src/test/fake-supabase";

vi.mock("../../../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const applyOrSuggest = vi.fn();
vi.mock("../../../src/lib/workflow-helpers", async (orig) => ({
  ...(await orig<typeof import("../../../src/lib/workflow-helpers")>()),
  applyOrSuggest: (...args: unknown[]) => applyOrSuggest(...args),
}));

import { applyAutoRuleRetroactively } from "./workflows";

// Card 8d972387, item 7: the lookup of already-labelled cards selected a column
// that does not exist (`is_archived`; the real one is `archived`), so every call
// failed and attached nothing. The fake records the select text so we can check it.

const OWNER = "00000000-0000-4000-a000-000000000001";
const IDEA = "00000000-0000-4000-a000-0000000000aa";
const RULE = "00000000-0000-4000-a000-0000000000cc";

function setup(labelRows: unknown[]) {
  return fakeSupabase({
    tables: {
      workflow_auto_rules: () => ({
        data: { id: RULE, idea_id: IDEA, label_id: "label-1", template_id: "tpl-1" },
      }),
      board_task_labels: () => ({ data: labelRows }),
      workflow_runs: () => ({ data: [] }),
    },
  });
}

function ctxFor(fake: ReturnType<typeof setup>) {
  return { supabase: fake.client, userId: OWNER, ownerUserId: OWNER } as unknown as McpContext;
}

beforeEach(() => {
  applyOrSuggest.mockReset();
  applyOrSuggest.mockResolvedValue({ applied: true });
});

describe("applyAutoRuleRetroactively", () => {
  it("selects the real `archived` column, never `is_archived`", async () => {
    const fake = setup([]);
    await applyAutoRuleRetroactively(ctxFor(fake), { rule_id: RULE });
    const lookup = fake.calls.find((c) => c.table === "board_task_labels");
    expect(lookup?.columns).toContain("archived");
    expect(lookup?.columns).not.toContain("is_archived");
  });

  it("skips archived cards and hands a live labelled card to the workflow applier", async () => {
    const fake = setup([
      { task_id: "t-live", board_tasks: { id: "t-live", archived: false } },
      { task_id: "t-old", board_tasks: { id: "t-old", archived: true } },
    ]);
    const res = await applyAutoRuleRetroactively(ctxFor(fake), { rule_id: RULE });
    expect(applyOrSuggest).toHaveBeenCalledTimes(1);
    expect((applyOrSuggest.mock.calls[0][1] as { taskId: string }).taskId).toBe("t-live");
    expect(res).toMatchObject({ applied: 1, total: 1 });
  });
});
