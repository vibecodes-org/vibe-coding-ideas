import { describe, it, expect } from "vitest";
import { buildReworkInstructions, type ReworkComment } from "./rework";

// Card 1064: a Claude claim gets pointers for background feedback and for the
// step's own last list; the feedback for the step being redone stays in full.
// Codex and Antigravity (no ids) get everything pasted, as before.

const STEP = "step-me";
const OTHER = "step-other";
const ids = { taskId: "task-1", ideaId: "idea-1" };
const titles = new Map([[STEP, "Build"], [OTHER, "Review"]]);

const c = (over: Partial<ReworkComment>): ReworkComment => ({
  content: "text",
  created_at: "2026-01-01T00:00:00Z",
  step_id: STEP,
  type: "changes_requested",
  ...over,
});

describe("buildReworkInstructions pointers", () => {
  it("keeps feedback for this step in full, even for Claude", () => {
    const out = buildReworkInstructions([c({ content: "fix the thing" })], [], titles, STEP, ids)!;
    expect(out.scope).toBe("this_step");
    expect(out.feedback).toMatchObject({ content: "fix the thing" });
  });

  it("gives Claude a pointer for background feedback from an earlier step", () => {
    const long = "z".repeat(4000);
    const out = buildReworkInstructions([], [c({ step_id: OTHER, content: long })], titles, STEP, ids)!;
    expect(out.scope).toBe("earlier_step");
    expect(out.feedback).toMatchObject({ from_step: "Review", step_id: OTHER, chars: 4000 });
    expect(out.feedback).not.toHaveProperty("content");
    expect((out.feedback as { read_with: string }).read_with).toBe(
      'get_task(task_id "task-1", idea_id "idea-1", step_ids ["step-other"])',
    );
    expect(JSON.stringify(out)).not.toContain(long);
  });

  it("gives Claude a pointer for the step's own last list", () => {
    const out = buildReworkInstructions(
      [c({ type: "failure", content: "my own list" })],
      [],
      titles,
      STEP,
      ids,
    )!;
    expect(out.own_last_list).toMatchObject({ step_id: STEP, chars: "my own list".length });
    expect(out.own_last_list).not.toHaveProperty("content");
  });

  it("pastes everything in full when no ids are given (Codex, Antigravity)", () => {
    const out = buildReworkInstructions(
      [c({ type: "failure", content: "my own list" })],
      [c({ step_id: OTHER, content: "background" })],
      titles,
      STEP,
    )!;
    expect(out.own_last_list).toEqual({ content: "my own list", created_at: "2026-01-01T00:00:00Z" });
    expect(out.feedback).toMatchObject({ content: "background", from_step: "Review" });
    expect(out.feedback).not.toHaveProperty("read_with");
  });
});
