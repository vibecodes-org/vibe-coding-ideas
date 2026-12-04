import { describe, it, expect, vi, beforeEach } from "vitest";

// Supabase chain — every method returns the chain itself so calls can be
// chained arbitrarily; terminals (single/maybeSingle) return data/error.
const chain: Record<string, unknown> = {};
const mockFrom = vi.fn((..._args: unknown[]) => chain);
const mockSelect = vi.fn(() => chain);
const mockUpdate = vi.fn<(values: Record<string, unknown>) => unknown>(() => chain);
const mockInsert = vi.fn(() => Promise.resolve({ data: null, error: null }));
const mockEq = vi.fn(() => chain);
const mockIn = vi.fn(() => chain);
const mockSingle = vi.fn();
const mockMaybeSingle = vi.fn();
Object.assign(chain, {
  select: mockSelect,
  update: mockUpdate,
  insert: mockInsert,
  eq: mockEq,
  in: mockIn,
  single: mockSingle,
  maybeSingle: mockMaybeSingle,
});

const HUMAN_USER_ID = "human-user-1";
const BOT_USER_ID = "bot-user-1";

const mockGetUser = vi.fn().mockResolvedValue({
  data: { user: { id: HUMAN_USER_ID } },
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: (...args: unknown[]) => mockFrom(...args),
    auth: { getUser: () => mockGetUser() },
  }),
}));

vi.mock("@/lib/workflow-helpers", () => ({
  checkAndCompleteRun: vi.fn().mockResolvedValue(false),
}));

const mockRaiseBar = vi.fn().mockResolvedValue(undefined);
vi.mock("../../mcp-server/src/tools/session-offers", () => ({
  raiseBarAfterWebsiteFinish: (...args: unknown[]) => mockRaiseBar(...args),
}));

const mockRematch = vi.fn().mockResolvedValue({ matched: 1, unmatched: 0, upgraded: 0, matches: {} });
vi.mock("./workflow-templates", () => ({
  rematchWorkflowAgentsWithClient: (...args: unknown[]) => mockRematch(...args),
}));

import { checkAndCompleteRun } from "@/lib/workflow-helpers";
import {
  approveWorkflowStep,
  skipWorkflowStep,
  completeWorkflowStep,
  failWorkflowStep,
  removeWorkflow,
  resetWorkflow,
  retryWorkflowStep,
  updateWorkflowStep,
} from "./workflow";

describe("completeWorkflowStep — manual UI submission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not throw when the step is bot-assigned and the caller is a human", async () => {
    // First call: SELECT returns the existing step; second call: UPDATE returns the row.
    mockSingle.mockResolvedValueOnce({
      data: { human_check_required: false, idea_id: "idea-1" },
      error: null,
    });
    mockMaybeSingle.mockResolvedValueOnce({
      data: { id: "step-1", run_id: null, status: "completed" },
      error: null,
    });

    await expect(completeWorkflowStep("step-1")).resolves.toBeDefined();
  });

  it("transitions to awaiting_approval when human_check_required is true", async () => {
    mockSingle.mockResolvedValueOnce({
      data: { human_check_required: true, idea_id: "idea-1" },
      error: null,
    });
    mockMaybeSingle.mockResolvedValueOnce({
      data: { id: "step-1", run_id: null, status: "awaiting_approval" },
      error: null,
    });

    await completeWorkflowStep("step-1", "manual deliverable text");

    // Verify the update was issued with status = awaiting_approval and the
    // provided output. The first .update() call is the one we care about.
    const updateArgs = mockUpdate.mock.calls[0]?.[0];
    expect(updateArgs?.status).toBe("awaiting_approval");
    expect(updateArgs?.output).toBe("manual deliverable text");
    // awaiting_approval must NOT set completed_at
    expect(updateArgs?.completed_at).toBeNull();
  });

  it("transitions to completed when human_check_required is false", async () => {
    mockSingle.mockResolvedValueOnce({
      data: { human_check_required: false, idea_id: "idea-1" },
      error: null,
    });
    mockMaybeSingle.mockResolvedValueOnce({
      data: { id: "step-1", run_id: null, status: "completed" },
      error: null,
    });

    await completeWorkflowStep("step-1");

    const updateArgs = mockUpdate.mock.calls[0]?.[0];
    expect(updateArgs?.status).toBe("completed");
    expect(updateArgs?.completed_at).toBeTypeOf("string");
  });

  it("throws when the row is no longer in_progress", async () => {
    mockSingle.mockResolvedValueOnce({
      data: { human_check_required: false, idea_id: "idea-1" },
      error: null,
    });
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

    await expect(completeWorkflowStep("step-1")).rejects.toThrow(
      /no longer in progress/i
    );
  });
});

describe("failWorkflowStep — manual UI rejection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not throw when the step is bot-assigned and the caller is a human", async () => {
    // failWorkflowStep updates the step (terminal: maybeSingle) — no SELECT
    // pre-fetch any more, so a single maybeSingle response covers it. Then
    // it does an unconditional update on workflow_runs (no terminal we await).
    mockMaybeSingle.mockResolvedValueOnce({
      data: { id: "step-1", run_id: null, idea_id: "idea-1", bot_id: BOT_USER_ID },
      error: null,
    });

    await expect(failWorkflowStep("step-1", "rejected by human")).resolves.toBeDefined();
  });

  it("throws when the row is not in a failable status", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

    await expect(failWorkflowStep("step-1")).rejects.toThrow(
      /not in a state that can be failed/i
    );
  });
});

describe("removeWorkflow — removes every run on the card", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads the run's task, then deletes by task_id (not by run id)", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { task_id: "task-9" }, error: null });
    const deleteEq = vi.fn().mockResolvedValue({ error: null });
    (chain as Record<string, unknown>).delete = vi.fn(() => ({ eq: deleteEq }));

    await removeWorkflow("run-1");

    expect(mockFrom).toHaveBeenCalledWith("workflow_runs");
    expect(deleteEq).toHaveBeenCalledWith("task_id", "task-9");
  });

  it("throws and deletes nothing when the run is not found", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const deleteFn = vi.fn();
    (chain as Record<string, unknown>).delete = deleteFn;

    await expect(removeWorkflow("run-x")).rejects.toThrow("Workflow not found");
    expect(deleteFn).not.toHaveBeenCalled();
  });
});

describe("updateWorkflowStep - effort needs a tier", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects an effort on a step whose tier is Auto", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { model_tier: null }, error: null });
    await expect(updateWorkflowStep("s1", { effort: "high" })).rejects.toThrow(/needs a model tier/);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("rejects clearing the tier and setting an effort in one call", async () => {
    await expect(updateWorkflowStep("s1", { model_tier: null, effort: "high" })).rejects.toThrow(/needs a model tier/);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("accepts an effort when the step already has a tier", async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { model_tier: "frontier" }, error: null })
      .mockResolvedValueOnce({ data: { id: "s1" }, error: null });
    await updateWorkflowStep("s1", { effort: "high" });
    expect(mockUpdate).toHaveBeenCalledWith({ effort_override: "high" });
  });

  it("accepts a tier and effort together without a lookup", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1" }, error: null });
    await updateWorkflowStep("s1", { model_tier: "frontier", effort: "high" });
    expect(mockUpdate).toHaveBeenCalledWith({ model_tier: "frontier", effort_override: "high" });
  });
});

describe("updateWorkflowStep - role change (card a5ecfbd6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears the old agent and rematches the task when the role changes", async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { agent_role: "QA Engineer" }, error: null })
      .mockResolvedValueOnce({ data: { id: "s1", task_id: "t1", agent_role: "Code Reviewer" }, error: null });
    await updateWorkflowStep("s1", { agent_role: "Code Reviewer" });
    expect(mockUpdate).toHaveBeenCalledWith({ agent_role: "Code Reviewer", bot_id: null, match_tier: null });
    expect(mockRematch).toHaveBeenCalledWith(expect.anything(), HUMAN_USER_ID, "t1");
  });

  it("drops a hand-picked agent too when the role changes", async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { agent_role: "QA Engineer" }, error: null })
      .mockResolvedValueOnce({ data: { id: "s1", task_id: "t1", agent_role: "Code Reviewer" }, error: null });
    await updateWorkflowStep("s1", { agent_role: "Code Reviewer" });
    expect(mockUpdate.mock.calls[0][0]).toMatchObject({ bot_id: null, match_tier: null });
  });

  it("keeps the agent and skips the rematch when the role is unchanged", async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { agent_role: "QA Engineer" }, error: null })
      .mockResolvedValueOnce({ data: { id: "s1", task_id: "t1", agent_role: "QA Engineer" }, error: null });
    await updateWorkflowStep("s1", { agent_role: " qa engineer ", title: "Renamed" });
    expect(mockUpdate.mock.calls[0][0]).toEqual({ agent_role: "qa engineer", title: "Renamed" });
    expect(mockRematch).not.toHaveBeenCalled();
  });

  it("keeps an agent picked in the same edit as the role change", async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { agent_role: "QA Engineer" }, error: null })
      .mockResolvedValueOnce({ data: { id: "s1", task_id: "t1", agent_role: "Code Reviewer" }, error: null });
    await updateWorkflowStep("s1", { agent_role: "Code Reviewer", bot_id: "bot-9" });
    expect(mockUpdate.mock.calls[0][0]).toEqual({ agent_role: "Code Reviewer", bot_id: "bot-9" });
    expect(mockRematch).not.toHaveBeenCalled();
  });
});

// Card 24936814: the work token is the key for "ran in its own agent" reports,
// so every web path that ends or restarts a step must clear it, as the MCP
// paths do.
describe("web paths clear the work token (card 24936814)", () => {
  const BOTH_CLEARED = { claim_token_hash: null, work_token_hash: null };
  const REPORT_CLEARED = {
    attested_agent_type: null,
    attested_agent_id: null,
    attested_at: null,
    ran_in_own_agent: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockSingle.mockReset(); // drop queued answers left by earlier tests
    mockMaybeSingle.mockReset();
  });

  it("retryWorkflowStep clears both hashes and the agent report", async () => {
    mockSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: null }, error: null });
    await retryWorkflowStep("s1");
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "pending", ...BOTH_CLEARED, ...REPORT_CLEARED }));
  });

  it("resetWorkflow clears both hashes and the agent report on every step", async () => {
    await resetWorkflow("run-1").catch(() => undefined);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "pending", ...BOTH_CLEARED, ...REPORT_CLEARED }));
  });

  it("the send-back cascade clears both hashes and the agent report", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s2", run_id: "run-1", idea_id: "idea-1" }, error: null });
    mockSingle.mockResolvedValueOnce({ data: { step_order: 1, position: 1 }, error: null });
    // The cascade also filters with neq / gte / not and awaits the snapshot read.
    const thenable: Record<string, unknown> = { then: (r: (v: unknown) => void) => r({ data: [], error: null }) };
    for (const k of ["neq", "gte", "not"]) {
      thenable[k] = () => thenable;
      (chain as Record<string, unknown>)[k] = () => thenable;
    }
    await failWorkflowStep("s2", "redo", "s1").catch(() => undefined);
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "pending", ...BOTH_CLEARED, ...REPORT_CLEARED }));
  });

  it("fail, complete and approve clear both hashes but keep the agent report", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: null }, error: null });
    await failWorkflowStep("s1", "no");
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", ...BOTH_CLEARED }));
    expect(mockUpdate.mock.calls[0][0]).not.toHaveProperty("attested_agent_type");

    mockSingle.mockResolvedValueOnce({ data: { human_check_required: false, idea_id: "i" }, error: null });
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: null }, error: null });
    await completeWorkflowStep("s1");
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", ...BOTH_CLEARED }));

    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: null }, error: null });
    await approveWorkflowStep("s1");
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", ...BOTH_CLEARED }));
  });
});

// Card 5f769707: finishing the last step on the website puts the next-card bar
// in the terminal tab that ran the card.
describe("website finishes raise the next-card bar", () => {
  const finished = vi.mocked(checkAndCompleteRun);

  beforeEach(() => {
    vi.clearAllMocks();
    mockSingle.mockReset();
    mockMaybeSingle.mockReset();
    finished.mockResolvedValue(false);
  });

  it("approving the last step raises the bar for this card and person", async () => {
    finished.mockResolvedValueOnce(true);
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: "run-1", task_id: "task-1" }, error: null });
    const step = await approveWorkflowStep("s1");
    expect(step).toMatchObject({ id: "s1" });
    expect(mockRaiseBar).toHaveBeenCalledWith(expect.anything(), HUMAN_USER_ID, "task-1");
  });

  it("completing (no approval needed) the last step raises the bar", async () => {
    finished.mockResolvedValueOnce(true);
    mockSingle.mockResolvedValueOnce({ data: { human_check_required: false, idea_id: "i" }, error: null });
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: "run-1", task_id: "task-1" }, error: null });
    await completeWorkflowStep("s1");
    expect(mockRaiseBar).toHaveBeenCalledWith(expect.anything(), HUMAN_USER_ID, "task-1");
  });

  it("skipping the last step raises the bar", async () => {
    finished.mockResolvedValueOnce(true);
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: "run-1", task_id: "task-1" }, error: null });
    await skipWorkflowStep("s1");
    expect(mockRaiseBar).toHaveBeenCalledWith(expect.anything(), HUMAN_USER_ID, "task-1");
  });

  it("does nothing when the workflow has not finished (approval pause, more steps to go)", async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: "run-1", task_id: "task-1" }, error: null });
    await approveWorkflowStep("s1");
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: "s1", run_id: "run-1", task_id: "task-1" }, error: null });
    await skipWorkflowStep("s1");
    expect(mockRaiseBar).not.toHaveBeenCalled();
  });
});
