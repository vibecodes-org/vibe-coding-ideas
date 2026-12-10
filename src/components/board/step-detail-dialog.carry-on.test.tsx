// Card 1145 (D6): the step window tells the approver that a waiting session will
// carry on by itself - only when one is actually waiting and there is something
// left to carry on with.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const db = vi.hoisted(() => ({ waiting: [] as unknown[], fail: false }));

vi.mock("@/lib/supabase/client", () => {
  const make = (table: string) => {
    const chain: Record<string, unknown> = {};
    const result = () =>
      table === "terminal_session_approvals"
        ? db.fail
          ? { data: null, error: { message: "boom" } }
          : { data: db.waiting, error: null }
        : { data: [], error: null };
    for (const m of ["select", "eq", "in", "order", "limit", "neq", "is", "maybeSingle", "single"]) {
      chain[m] = () => chain;
    }
    chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve);
    return chain;
  };
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: () => {} };
  return { createClient: () => ({ from: make, channel: () => channel, removeChannel: () => {} }) };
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

const step = (over: Record<string, unknown> = {}) =>
  ({
    id: "s1",
    task_id: "t1",
    idea_id: "i1",
    run_id: "r1",
    title: "Plan",
    status: "awaiting_approval",
    step_order: 1,
    bot_id: null,
    ...over,
  }) as never;

afterEach(() => {
  cleanup();
  db.waiting = [];
  db.fail = false;
});

const NOTE = "The session waiting on this step will carry on by itself when you approve.";

describe("StepDetailDialog - session carries on by itself note", () => {
  it("shows the note when a session is waiting and more steps remain", async () => {
    db.waiting = [{ step_id: "s1" }];
    render(
      <StepDetailDialog
        open
        onOpenChange={() => {}}
        step={step()}
        stepNumber={1}
        ideaId="i1"
        allSteps={[step(), step({ id: "s2", status: "pending", step_order: 2 })]}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("session-waiting-note").textContent).toBe(NOTE));
  });

  it("leaves it out when nothing is waiting", async () => {
    render(<StepDetailDialog open onOpenChange={() => {}} step={step()} stepNumber={1} ideaId="i1" allSteps={[step(), step({ id: "s2", status: "pending" })]} />);
    await screen.findByRole("button", { name: /Approve/ });
    expect(screen.queryByTestId("session-waiting-note")).toBeNull();
  });

  it("leaves it out on the last step of the run", async () => {
    db.waiting = [{ step_id: "s1" }];
    render(<StepDetailDialog open onOpenChange={() => {}} step={step()} stepNumber={1} ideaId="i1" allSteps={[step(), step({ id: "s0", status: "completed", step_order: 0 })]} />);
    await screen.findByRole("button", { name: /Approve/ });
    expect(screen.queryByTestId("session-waiting-note")).toBeNull();
  });

  it("leaves it out when the look-up fails", async () => {
    db.fail = true;
    render(<StepDetailDialog open onOpenChange={() => {}} step={step()} stepNumber={1} ideaId="i1" allSteps={[step(), step({ id: "s2", status: "pending" })]} />);
    await screen.findByRole("button", { name: /Approve/ });
    expect(screen.queryByTestId("session-waiting-note")).toBeNull();
  });
});
