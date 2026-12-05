import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the Supabase client — all chain methods return `chain` by default,
// individual tests override terminal methods (single, gte) as needed.
const mockSingle = vi.fn();
const mockMaybeSingle = vi.fn();
const mockGte = vi.fn();
const mockOrder = vi.fn();
const chain: Record<string, unknown> = {};
const mockUpdate = vi.fn(() => chain);
const mockEq = vi.fn(() => chain);
const mockInsert = vi.fn(() => chain);
const mockSelect = vi.fn(() => chain);
const mockLimit = vi.fn(() => chain);
const mockIlike = vi.fn(() => chain);
const mockIn = vi.fn(() => chain);
Object.assign(chain, {
  update: mockUpdate,
  insert: mockInsert,
  select: mockSelect,
  eq: mockEq,
  single: mockSingle,
  maybeSingle: mockMaybeSingle,
  gte: mockGte,
  order: mockOrder,
  limit: mockLimit,
  ilike: mockIlike,
  in: mockIn,
});
const mockFrom = vi.fn((..._args: unknown[]) => chain);
const mockGetUser = vi.fn();

const fakeSupabase = {
  from: (...args: unknown[]) => mockFrom(...args),
  auth: {
    getUser: () => mockGetUser(),
  },
} as never;

const mockTriggerAutoRules = vi.fn();
vi.mock("@/actions/board", () => ({
  initializeBoardColumns: vi.fn(),
  triggerAutoRulesForTasks: (...args: unknown[]) => mockTriggerAutoRules(...args),
}));

const mockRevalidatePath = vi.fn();
vi.mock("next/cache", () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

vi.mock("ai", () => ({
  generateText: vi.fn().mockResolvedValue({
    text: "Enhanced description text",
    usage: { inputTokens: 100, outputTokens: 50 },
    finishReason: "stop",
  }),
  generateObject: vi.fn().mockResolvedValue({
    object: {
      tasks: [
        { title: "Set up project", description: "Init repo", columnName: "To Do" },
        { title: "Build landing page", description: "Create UI", columnName: "Backlog" },
      ],
    },
    usage: { inputTokens: 200, outputTokens: 300 },
  }),
}));

vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: vi.fn().mockReturnValue(
    vi.fn().mockReturnValue("mock-model")
  ),
}));



describe("starter tasks run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdate.mockImplementation(() => chain);
    mockEq.mockImplementation(() => chain);
    mockInsert.mockImplementation(() => chain);
    mockSelect.mockImplementation(() => chain);
    mockFrom.mockImplementation(() => chain);
    mockOrder.mockImplementation(() => chain);
    mockLimit.mockImplementation(() => chain);
    mockIlike.mockImplementation(() => chain);
    mockIn.mockImplementation(() => chain);
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mockSingle.mockResolvedValue({ data: { id: "idea-123" }, error: null });
    mockTriggerAutoRules.mockResolvedValue(undefined);
  });

  describe("writeStarterTasks", () => {
    const originalEnv = process.env;

    beforeEach(() => {
      process.env = { ...originalEnv, ANTHROPIC_API_KEY: "sk-test-key" };
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it("generates board tasks for an idea during onboarding", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");

      mockSingle
        // Mock idea fetch
        .mockResolvedValueOnce({ data: { id: "idea-1", title: "My App", description: "A cool app" }, error: null });
      mockGte.mockResolvedValue({ count: 0, error: null });
      // Mock columns query (order returns the chain with data) — called twice:
      // 1. Initial columns fetch for AI prompt context
      // 2. Columns fetch after initializeBoardColumns for task insertion
      mockOrder
        .mockResolvedValueOnce({ data: [{ title: "To Do" }, { title: "Backlog" }], error: null })
        .mockResolvedValueOnce({ data: [{ id: "col-1", title: "To Do", position: 0 }, { id: "col-2", title: "Backlog", position: 1000 }], error: null });
      // Mock board_labels fetch (returns empty — no labels)
      mockSelect.mockImplementation(() => {
        // board_task_labels insert returns { data: null, error: null }
        return { ...chain, select: mockSelect };
      });
      // Mock task insert with .select("id") chain
      mockInsert.mockImplementation(() => ({
        ...chain,
        select: vi.fn().mockResolvedValue({
          data: [{ id: "task-1" }, { id: "task-2" }],
          error: null,
        }),
      }));

      const result = await writeStarterTasks(fakeSupabase, "user-1", "idea-1");

      expect(result.count).toBe(2);
      expect(result.tasks).toHaveLength(2);
      expect(result.tasks[0].title).toBe("Set up project");
    });

    function setupGenerate(description: string = "A cool app") {
      mockSingle
        .mockResolvedValueOnce({ data: { id: "idea-1", title: "My App", description }, error: null });
      mockGte.mockResolvedValue({ count: 0, error: null });
      mockOrder
        .mockResolvedValueOnce({ data: [{ title: "To Do" }, { title: "Backlog" }], error: null })
        .mockResolvedValueOnce({ data: [{ id: "col-1", title: "To Do", position: 0 }, { id: "col-2", title: "Backlog", position: 1000 }], error: null });
      mockSelect.mockImplementation(() => ({ ...chain, select: mockSelect }));
      mockInsert.mockImplementation(() => ({
        ...chain,
        select: vi.fn().mockResolvedValue({ data: [{ id: "task-1" }], error: null }),
      }));
    }

    it("gives the AI no task count and no how-to checklist instruction, but keeps the setup task", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");
      const { generateObject } = await import("ai");
      setupGenerate();
      await writeStarterTasks(fakeSupabase, "user-1", "idea-1");

      const call = vi.mocked(generateObject).mock.calls[0][0] as { system: string; prompt: string };
      expect(call.prompt).not.toContain("15-20");
      expect(call.prompt).not.toMatch(/Create \d/);
      expect(call.prompt).not.toContain("markdown task list");
      expect(call.system).not.toContain("markdown task list");
      expect(call.system).not.toContain("- [ ]");
      expect(call.system).not.toMatch(/\b\d+\b/);
      expect(call.system).toContain("Done when:");
      expect(call.prompt).toContain("The FIRST task should always be a project scaffolding/setup task");
    });

    it("does not ask for guesses or add a note when nothing was skipped", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");
      const { generateObject } = await import("ai");
      setupGenerate("**Who it's for:** Cooks\n\n**The main thing it must do:** Plan meals");
      vi.mocked(generateObject).mockResolvedValueOnce({
        object: {
          tasks: [{ title: "Set up", description: "Init" }, { title: "Two", description: "Second" }],
          assumptions: { whoFor: "ignored" },
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      } as never);
      const result = await writeStarterTasks(fakeSupabase, "user-1", "idea-1");
      const call = vi.mocked(generateObject).mock.calls.at(-1)![0] as { prompt: string };
      expect(call.prompt).not.toContain("`assumptions`");
      expect(result.tasks[0].description).toBe("Init");
    });

    it("asks for guesses and puts the note on the first task only when questions were skipped", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");
      const { generateObject } = await import("ai");
      setupGenerate("My App");
      vi.mocked(generateObject).mockResolvedValueOnce({
        object: {
          tasks: [{ title: "Set up", description: "Init" }, { title: "Two", description: "Second" }],
          assumptions: { whoFor: "Home cooks" },
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      } as never);
      const result = await writeStarterTasks(fakeSupabase, "user-1", "idea-1");
      const call = vi.mocked(generateObject).mock.calls.at(-1)![0] as { prompt: string };
      expect(call.prompt).toContain("`assumptions`");
      expect(result.tasks[0].description).toContain("**What I assumed**");
      expect(result.tasks[0].description).toContain("- It's for: Home cooks");
      expect(result.tasks[0].description).toContain("- The main thing it must do: not given");
      expect(result.tasks[0].description).toMatch(/Init$/);
      expect(result.tasks[1].description).toBe("Second");
    });

    it("keeps only the first 100 tasks if the AI returns more", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");
      const { generateObject } = await import("ai");
      setupGenerate();
      vi.mocked(generateObject).mockResolvedValueOnce({
        object: { tasks: Array.from({ length: 130 }, (_, i) => ({ title: `Task ${i}`, columnName: "To Do" })) },
        usage: { inputTokens: 1, outputTokens: 1 },
      } as never);
      const result = await writeStarterTasks(fakeSupabase, "user-1", "idea-1");
      expect(result.tasks).toHaveLength(100);
      expect(result.tasks[99].title).toBe("Task 99");
    });

    it("revalidates the dashboard path after generating tasks", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");

      mockSingle
        .mockResolvedValueOnce({ data: { id: "idea-1", title: "My App", description: "A cool app" }, error: null });
      mockGte.mockResolvedValue({ count: 0, error: null });
      mockOrder
        .mockResolvedValueOnce({ data: [{ title: "To Do" }, { title: "Backlog" }], error: null })
        .mockResolvedValueOnce({ data: [{ id: "col-1", title: "To Do", position: 0 }, { id: "col-2", title: "Backlog", position: 1000 }], error: null });
      mockSelect.mockImplementation(() => {
        return { ...chain, select: mockSelect };
      });
      mockInsert.mockImplementation(() => ({
        ...chain,
        select: vi.fn().mockResolvedValue({
          data: [{ id: "task-1" }, { id: "task-2" }],
          error: null,
        }),
      }));

      await writeStarterTasks(fakeSupabase, "user-1", "idea-1");

      expect(mockRevalidatePath).toHaveBeenCalledWith("/dashboard");
    });

    it("fails with the 'error' code when the platform key is missing", async () => {
      delete process.env.ANTHROPIC_API_KEY;
      const { writeStarterTasks } = await import("./starter-tasks-run");

      await expect(writeStarterTasks(fakeSupabase, "user-1", "idea-1")).rejects.toMatchObject({
        code: "error",
      });
    });

    it("fails with the 'no_tasks' code when the AI returns zero tasks", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");
      setupGenerate();
      const { generateObject } = await import("ai");
      vi.mocked(generateObject).mockResolvedValueOnce({
        object: { tasks: [] },
        usage: { inputTokens: 1, outputTokens: 1 },
      } as never);

      await expect(writeStarterTasks(fakeSupabase, "user-1", "idea-1")).rejects.toMatchObject({
        code: "no_tasks",
      });
    });

    it("fails with the 'timeout' code when the AI call is aborted", async () => {
      const { writeStarterTasks } = await import("./starter-tasks-run");
      setupGenerate();
      const { generateObject } = await import("ai");
      const abort = new Error("aborted");
      abort.name = "TimeoutError";
      vi.mocked(generateObject).mockRejectedValueOnce(abort);

      await expect(writeStarterTasks(fakeSupabase, "user-1", "idea-1")).rejects.toMatchObject({
        code: "timeout",
      });
    });
  });
});
