import { describe, it, expect, vi, beforeEach } from "vitest";

const mockWrite = vi.fn();
vi.mock("@/lib/starter-tasks-run", () => ({
  writeStarterTasks: (...args: unknown[]) => mockWrite(...args),
}));

import { runStarterTasksJob } from "./starter-tasks-job";
import { StarterTaskError } from "./starter-tasks";

const mockRpc = vi.fn();
const admin = { rpc: (...a: unknown[]) => mockRpc(...a) } as never;
const getSupabase = vi.fn().mockResolvedValue({});
const args = { userId: "u1", ideaId: "i1", attempt: 2 };

beforeEach(() => {
  vi.clearAllMocks();
  getSupabase.mockResolvedValue({});
  mockRpc.mockResolvedValue({ error: null });
});

describe("runStarterTasksJob", () => {
  it("marks the run done with the task count", async () => {
    mockWrite.mockResolvedValue({ count: 9, tasks: [] });
    await runStarterTasksJob(getSupabase, admin, args);
    expect(mockRpc).toHaveBeenCalledWith("finish_starter_task_run", {
      p_idea_id: "i1",
      p_attempt: 2,
      p_status: "done",
      p_task_count: 9,
      p_error: null,
    });
  });

  it("marks the run failed with the timeout code on an abort", async () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    mockWrite.mockRejectedValue(abort);
    await runStarterTasksJob(getSupabase, admin, args);
    expect(mockRpc).toHaveBeenCalledWith(
      "finish_starter_task_run",
      expect.objectContaining({ p_status: "failed", p_error: "timeout", p_task_count: null })
    );
  });

  it("keeps the daily_limit and no_tasks codes", async () => {
    mockWrite.mockRejectedValueOnce(new StarterTaskError("daily_limit", "limit"));
    await runStarterTasksJob(getSupabase, admin, args);
    expect(mockRpc).toHaveBeenLastCalledWith(
      "finish_starter_task_run",
      expect.objectContaining({ p_error: "daily_limit" })
    );
    mockWrite.mockRejectedValueOnce(new StarterTaskError("no_tasks", "none"));
    await runStarterTasksJob(getSupabase, admin, args);
    expect(mockRpc).toHaveBeenLastCalledWith(
      "finish_starter_task_run",
      expect.objectContaining({ p_error: "no_tasks" })
    );
  });

  it("uses the generic error code for anything else", async () => {
    mockWrite.mockRejectedValue(new Error("boom"));
    await runStarterTasksJob(getSupabase, admin, args);
    expect(mockRpc).toHaveBeenCalledWith(
      "finish_starter_task_run",
      expect.objectContaining({ p_status: "failed", p_error: "error" })
    );
  });

  it("records a failure when the signed-in client cannot be created", async () => {
    getSupabase.mockRejectedValue(new Error("no cookies"));
    await runStarterTasksJob(getSupabase, admin, args);
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith(
      "finish_starter_task_run",
      expect.objectContaining({ p_status: "failed", p_error: "error" })
    );
  });

  it("never throws, even when recording the outcome fails", async () => {
    mockWrite.mockResolvedValue({ count: 1, tasks: [] });
    mockRpc.mockRejectedValue(new Error("db down"));
    await expect(runStarterTasksJob(getSupabase, admin, args)).resolves.toBeUndefined();
    mockRpc.mockResolvedValue({ error: { message: "nope" } });
    await expect(runStarterTasksJob(getSupabase, admin, args)).resolves.toBeUndefined();
  });
});
