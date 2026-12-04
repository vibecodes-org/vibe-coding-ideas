import { describe, it, expect, vi } from "vitest";
import { resolveTaskRefs, taskRefField } from "./task-ref";
import type { McpContext } from "../context";

const IDEA = "11111111-1111-4111-8111-111111111111";
const LONG = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

function makeCtx(result: { data: unknown; error: unknown }) {
  const calls: Array<[string, unknown]> = [];
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn((c: string, v: unknown) => {
      calls.push([c, v]);
      return builder;
    }),
    maybeSingle: vi.fn(async () => result),
  };
  const from = vi.fn(() => builder);
  return { ctx: { supabase: { from } } as unknown as McpContext, from, calls };
}

describe("resolveTaskRefs", () => {
  it("passes long ids through without a database call", async () => {
    const { ctx, from } = makeCtx({ data: null, error: null });
    const out = await resolveTaskRefs(ctx, { task_id: LONG });
    expect(out.task_id).toBe(LONG);
    expect(from).not.toHaveBeenCalled();
  });

  it.each(["#42", "42"])("resolves %s scoped by idea_id", async (ref) => {
    const { ctx, calls } = makeCtx({ data: { id: LONG }, error: null });
    const out = await resolveTaskRefs(ctx, { task_id: ref, idea_id: IDEA });
    expect(out.task_id).toBe(LONG);
    expect(calls).toContainEqual(["idea_id", IDEA]);
    expect(calls).toContainEqual(["task_number", 42]);
  });

  it("needs idea_id for a number", async () => {
    const { ctx } = makeCtx({ data: null, error: null });
    await expect(resolveTaskRefs(ctx, { task_id: "#42" })).rejects.toThrow(
      "A card number like #42 needs idea_id (the board). Pass idea_id, or use the card's full id."
    );
  });

  it("says so when no card has that number", async () => {
    const { ctx } = makeCtx({ data: null, error: null });
    await expect(resolveTaskRefs(ctx, { task_id: "#99", idea_id: IDEA })).rejects.toThrow(
      "No card #99 on this board."
    );
  });

  it("resolves before_task_id and after_task_id on move_task", async () => {
    const { ctx } = makeCtx({ data: { id: OTHER }, error: null });
    const out = await resolveTaskRefs(ctx, {
      task_id: LONG,
      before_task_id: "#3",
      idea_id: IDEA,
    });
    expect(out.task_id).toBe(LONG);
    expect(out.before_task_id).toBe(OTHER);
  });

  it("surfaces a lookup error", async () => {
    const { ctx } = makeCtx({ data: null, error: { message: "boom" } });
    await expect(resolveTaskRefs(ctx, { task_id: "5", idea_id: IDEA })).rejects.toThrow("boom");
  });
});

describe("taskRefField", () => {
  const f = taskRefField("The task ID");
  it("accepts ids and numbers", () => {
    expect(f.safeParse(LONG).success).toBe(true);
    expect(f.safeParse("#42").success).toBe(true);
    expect(f.safeParse("42").success).toBe(true);
  });
  it("rejects junk", () => {
    expect(f.safeParse("abc").success).toBe(false);
    expect(f.safeParse("#").success).toBe(false);
  });
  it("describes the number form", () => {
    expect(f.description).toContain('"#42"');
  });
});

describe("tool schemas accept a card number", () => {
  const idea = IDEA;
  it("the board tools take #42 as task_id", async () => {
    const { getTaskSchema } = await import("../tools/board-read");
    const w = await import("../tools/board-write");
    const a = await import("../tools/attachments");
    const c = await import("../tools/comments");
    const l = await import("../tools/labels");
    expect(getTaskSchema.safeParse({ task_id: "#42", idea_id: idea }).success).toBe(true);
    expect(w.updateTaskSchema.safeParse({ task_id: "#42", idea_id: idea }).success).toBe(true);
    expect(w.deleteTaskSchema.safeParse({ task_id: "42", idea_id: idea }).success).toBe(true);
    expect(
      w.moveTaskSchema.safeParse({
        task_id: "#1",
        idea_id: idea,
        column_id: LONG,
        before_task_id: "#2",
      }).success
    ).toBe(true);
    expect(c.addTaskCommentSchema.safeParse({ task_id: "#42", idea_id: idea, content: "x" }).success).toBe(true);
    expect(a.listAttachmentsSchema.safeParse({ task_id: "#42", idea_id: idea }).success).toBe(true);
    expect(
      l.manageLabelsSchema.safeParse({ idea_id: idea, action: "add_to_task", task_id: "#42", label_id: LONG }).success
    ).toBe(true);
  });
  it("the workflow tools take #42 with an optional idea_id", async () => {
    const wf = await import("../tools/workflows");
    for (const schema of [
      wf.suggestWorkflowSchema,
      wf.applyWorkflowTemplateSchema,
      wf.claimNextStepSchema,
      wf.rematchWorkflowAgentsSchema,
      wf.resetWorkflowSchema,
      wf.removeWorkflowSchema,
    ]) {
      const shape = schema.shape as Record<string, { description?: string }>;
      expect(shape.idea_id).toBeDefined();
      expect(shape.task_id.description).toContain('"#42"');
      const r = schema.safeParse({ task_id: "#42", idea_id: idea, template_id: LONG, reason: "fits" });
      expect(r.success).toBe(true);
    }
  });
  it("long ids still work with no idea_id on the workflow tools", async () => {
    const wf = await import("../tools/workflows");
    expect(wf.claimNextStepSchema.safeParse({ task_id: LONG }).success).toBe(true);
  });
});
