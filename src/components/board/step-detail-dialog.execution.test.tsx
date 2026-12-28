// Card 1187: the step window's "what it ran on" line for an Antigravity step.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit", "neq", "is", "maybeSingle", "single"]) chain[m] = () => chain;
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: () => {} };
  return { createClient: () => ({ from: () => chain, channel: () => channel, removeChannel: () => {} }) };
});
vi.mock("@/actions/workflow", () => ({
  approveWorkflowStep: vi.fn(),
  rejectWorkflowStep: vi.fn(),
  retryWorkflowStep: vi.fn(),
  startWorkflowStep: vi.fn(),
  failWorkflowStep: vi.fn(),
  completeWorkflowStep: vi.fn(),
  skipWorkflowStep: vi.fn(),
  updateWorkflowStep: vi.fn(),
}));

import { StepDetailDialog } from "./step-detail-dialog";

afterEach(cleanup);

function renderStep(executedModel: string) {
  const step = {
    id: "s1",
    task_id: "t1",
    idea_id: "i1",
    run_id: "r1",
    title: "Build",
    status: "completed",
    step_order: 1,
    bot_id: null,
    model_tier: "standard",
    tier_honored: null,
    executed_model: executedModel,
  } as never;
  render(<StepDetailDialog open onOpenChange={() => {}} step={step} stepNumber={1} ideaId="i1" allSteps={[step]} />);
}

describe("StepDetailDialog - an Antigravity step whose model wasn't confirmed", () => {
  it("names the model, says the tier isn't confirmed and marks it as Antigravity", () => {
    renderStep("gemini-helium-medium");
    const line = screen.getByLabelText("Execution: ran on Gemini Helium, tier not confirmed");
    expect(line).toHaveTextContent("Antigravity");
    expect(line).toHaveTextContent("records didn't confirm which model ran");
    expect(line).not.toHaveTextContent("Codex");
  });

  it("says a model VibeCodes has never heard of is unknown rather than failed", () => {
    renderStep("gemini-5-example");
    const line = screen.getByLabelText("Execution: ran on gemini-5-example, tier not confirmed");
    expect(line).toHaveTextContent("Not a failure — VibeCodes doesn't know this model yet.");
  });
});
