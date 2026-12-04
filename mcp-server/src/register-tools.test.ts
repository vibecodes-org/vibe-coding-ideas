import { describe, it, expect, vi } from "vitest";
import { registerTools } from "./register-tools";
import { LIVE_DATA_SENTENCE } from "./steering-copy";
import type { McpContext } from "./context";

const EXPECTED_TOOL_NAMES = [
  "list_ideas",
  "get_idea",
  "get_idea_enhancement_prompt",
  "get_new_idea_enhancement_prompt",
  "get_board",
  "show_board",
  "get_task",
  "get_my_tasks",
  "get_cost_report",
  "create_task",
  "update_task",
  "move_task",
  "delete_task",
  "update_idea_description",
  "create_idea",
  "delete_idea",
  "update_idea_status",
  "update_idea_tags",
  "toggle_vote",
  "add_collaborator",
  "remove_collaborator",
  "list_collaborators",
  "create_column",
  "update_column",
  "delete_column",
  "reorder_columns",
  "manage_labels",
  "add_idea_comment",
  "add_task_comment",
  "list_discussions",
  "get_discussion",
  "add_discussion_reply",
  "update_discussion_reply",
  "create_discussion",
  "update_discussion",
  "delete_discussion",
  "get_discussions_ready_to_convert",
  "list_attachments",
  "upload_attachment",
  "delete_attachment",
  "request_upload_url",
  "confirm_upload",
  "download_attachment",
  "list_notifications",
  "mark_notification_read",
  "mark_all_notifications_read",
  "get_agent_mentions",
  "update_profile",
  "list_agents",
  "get_agent_prompt",
  "set_agent_identity",
  "create_agent",
  "toggle_agent_vote",
  "clone_agent",
  "publish_agent",
  "list_community_agents",
  "list_featured_teams",
  "allocate_agent",
  "remove_idea_agent",
  "allocate_all_agents",
  "list_idea_agents",
  "list_workflow_templates",
  "create_workflow_template",
  "update_workflow_template",
  "delete_workflow_template",
  "resync_workflow_template",
  "suggest_workflow",
  "resolve_workflow_suggestion",
  "apply_workflow_template",
  "claim_next_step",
  "complete_step",
  "save_step_output",
  "fail_step",
  "skip_step",
  "update_step",
  "approve_step",
  "add_step_comment",
  "rematch_workflow_agents",
  "reset_workflow",
  "remove_workflow",
  "list_workflow_auto_rules",
  "create_workflow_auto_rule",
  "update_workflow_auto_rule",
  "delete_workflow_auto_rule",
  "list_kits",
  "apply_kit",
  "apply_auto_rule_retroactively",
  "import_agent_skill",
  "record_project_path",
  "sync_board_agents",
  "offer_next_card",
  "get_agent_skill_content",
];

function createMockServer() {
  return { registerTool: vi.fn() };
}

describe("registerTools", () => {
  it("registers exactly 92 tools", () => {
    const server = createMockServer();
    const getContext = vi.fn();

    registerTools(server, getContext);

    expect(server.registerTool).toHaveBeenCalledTimes(92);
  });

  it("declares a result size limit on sync_board_agents so its file isn't saved to disk", () => {
    const registered: Record<string, { _meta?: Record<string, unknown> }> = {};
    const server = {
      registerTool: vi.fn((name: string, config: { _meta?: Record<string, unknown> }) => (registered[name] = { _meta: config._meta })),
    };
    registerTools(server, vi.fn());
    expect(registered.sync_board_agents._meta).toEqual({ "anthropic/maxResultSizeChars": 150_000 });
    expect(registered.get_board._meta).toBeUndefined();
  });

  it("registers all expected tool names", () => {
    const server = createMockServer();
    const getContext = vi.fn();

    registerTools(server, getContext);

    const registeredNames = server.registerTool.mock.calls.map(
      (call: unknown[]) => call[0]
    );
    expect(registeredNames).toEqual(EXPECTED_TOOL_NAMES);
  });

  it("registers each tool with name, config (description + input schema), and callback", () => {
    const server = createMockServer();
    const getContext = vi.fn();

    registerTools(server, getContext);

    for (const call of server.registerTool.mock.calls) {
      const [name, config, callback] = call;
      const { description, inputSchema: schema } = config;
      expect(typeof name).toBe("string");
      expect(typeof description).toBe("string");
      expect(description.length).toBeGreaterThan(0);
      expect(typeof schema.safeParse).toBe("function");
      expect(typeof callback).toBe("function");
    }
  });

  it("returns error result when getContext throws", async () => {
    const server = createMockServer();
    const getContext = vi.fn(() => {
      throw new Error("Authentication required");
    });

    registerTools(server, getContext);

    // Invoke the first tool callback (list_ideas)
    const callback = server.registerTool.mock.calls[0][2];
    const result = await callback({}, {});

    expect(result.isError).toBe(true);
    expect(result.content[0].type).toBe("text");
    expect(result.content[0].text).toContain("Authentication required");
  });

  it("returns error result when tool handler throws", async () => {
    const server = createMockServer();
    // Provide a context with a non-functional supabase client
    // The tool handler will fail when trying to use it
    const mockContext: McpContext = {
      supabase: {} as McpContext["supabase"],
      userId: "test-user",
    };
    const getContext = vi.fn(() => mockContext);

    registerTools(server, getContext);

    // Invoke create_task (index 7 — shifted by get_idea_enhancement_prompt at
    // index 2 and get_new_idea_enhancement_prompt at index 3) with
    // valid-shaped args that will fail at DB
    const callback = server.registerTool.mock.calls[7][2];
    const result = await callback(
      {
        idea_id: "00000000-0000-0000-0000-000000000001",
        column_id: "00000000-0000-0000-0000-000000000002",
        title: "Test task",
      },
      {}
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].type).toBe("text");
    expect(result.content[0].text).toMatch(/^Error: /);
  });

  it("returns error result on schema validation failure", async () => {
    const server = createMockServer();
    const getContext = vi.fn(() => ({
      supabase: {} as McpContext["supabase"],
      userId: "test-user",
    }));

    registerTools(server, getContext);

    // Invoke get_idea (index 1) with invalid args (missing required idea_id)
    const callback = server.registerTool.mock.calls[1][2];
    const result = await callback({}, {});

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Error:");
  });

  it("calls getContext with the extra argument", async () => {
    const server = createMockServer();
    const getContext = vi.fn(() => {
      throw new Error("stop here");
    });

    registerTools(server, getContext);

    const extra = { http: { authInfo: { token: "abc", userId: "user-1" } } };
    const callback = server.registerTool.mock.calls[0][2];
    await callback({}, extra);

    expect(getContext).toHaveBeenCalledWith(extra);
  });

  it("includes agent tools in the registered set", () => {
    const server = createMockServer();
    const getContext = vi.fn();

    registerTools(server, getContext);

    const registeredNames = server.registerTool.mock.calls.map(
      (call: unknown[]) => call[0]
    );
    expect(registeredNames).toContain("list_agents");
    expect(registeredNames).toContain("get_agent_prompt");
    expect(registeredNames).toContain("set_agent_identity");
    expect(registeredNames).toContain("create_agent");
  });

  // set_agent_identity is a Phase A deprecation stub (docs/agent-voice-comments-design.html
  // §4.1, §4.3): it stays registered so a stale client gets an instructive
  // error instead of an unknown-tool failure, but it does nothing else — no
  // DB write, no onIdentityChange call, with or without args.
  it("set_agent_identity rejects with the deprecation error and touches nothing", async () => {
    const server = createMockServer();
    const mockFrom = vi.fn();
    const mockContext: McpContext = {
      supabase: { from: mockFrom } as unknown as McpContext["supabase"],
      userId: "test-user",
      sessionId: "test-session",
    };
    const getContext = vi.fn(() => mockContext);
    const onIdentityChange = vi.fn();

    registerTools(server, getContext, onIdentityChange);

    const setIdentityCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "set_agent_identity"
    );
    expect(setIdentityCall).toBeDefined();

    const callback = setIdentityCall![2];
    const result = await callback({}, {});

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("set_agent_identity is retired");
    expect(onIdentityChange).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("set_agent_identity rejects the same way when onIdentityChange is not provided", async () => {
    const server = createMockServer();
    const mockContext: McpContext = {
      supabase: {} as McpContext["supabase"],
      userId: "test-user",
      sessionId: "test-session",
    };
    const getContext = vi.fn(() => mockContext);

    // Don't pass onIdentityChange
    registerTools(server, getContext);

    const setIdentityCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "set_agent_identity"
    );
    const callback = setIdentityCall![2];

    const result = await callback({ agent_id: "00000000-0000-4000-a000-000000000010" }, {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("set_agent_identity is retired");
  });

  it("list_agents returns error with non-functional supabase", async () => {
    const server = createMockServer();
    const mockContext: McpContext = {
      supabase: {} as McpContext["supabase"],
      userId: "test-user",
    };
    const getContext = vi.fn(() => mockContext);

    registerTools(server, getContext);

    const listBotsCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "list_agents"
    );
    const callback = listBotsCall![2];
    const result = await callback({}, {});

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^Error: /);
  });

  it("create_agent validates required name field", async () => {
    const server = createMockServer();
    const mockContext: McpContext = {
      supabase: {} as McpContext["supabase"],
      userId: "test-user",
    };
    const getContext = vi.fn(() => mockContext);

    registerTools(server, getContext);

    const createBotCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "create_agent"
    );
    const callback = createBotCall![2];

    // Missing required name
    const result = await callback({}, {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Error:");
  });

  it("get_idea's description points to get_idea_enhancement_prompt (Q5 discoverability)", () => {
    const server = createMockServer();
    const getContext = vi.fn();

    registerTools(server, getContext);

    const getIdeaCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "get_idea"
    );
    expect((getIdeaCall![1] as { description: string }).description).toContain("get_idea_enhancement_prompt");
  });

  // Regression: both descriptions used to instruct clients to call
  // set_agent_identity and execute the step, contradicting claim_next_step's own
  // `instruction` field (spawn a subagent; identity-switching is the no-subagent
  // fallback). A client following the description took the inline path that the
  // ec69009 hardening exists to prevent.
  it("save_step_output's description stays within 400 characters", () => {
    const server = createMockServer();
    registerTools(server, vi.fn());
    const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === "save_step_output");
    expect(((call![1] as { description: string }).description).length).toBeLessThanOrEqual(400);
  });

  it("claim_next_step's description defers to the instruction field, not set_agent_identity", () => {
    const server = createMockServer();

    registerTools(server, vi.fn());

    const claimCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "claim_next_step"
    );
    const description = (claimCall![1] as { description: string }).description;

    expect(description).toContain("`instruction` field");
    expect(description).toContain("fresh subagent");
    // Must not tell the caller to switch identity *before executing* the step.
    expect(description).not.toMatch(
      /call set_agent_identity with that bot_id before executing/i
    );
  });

  it("complete_step's description does not claim set_agent_identity is required", () => {
    const server = createMockServer();

    registerTools(server, vi.fn());

    const completeCall = server.registerTool.mock.calls.find(
      (call: unknown[]) => call[0] === "complete_step"
    );
    const description = (completeCall![1] as { description: string }).description;

    // completeStep verifies the claim_token and attributes to step.bot_id; an
    // identity mismatch only logs a warning, it does not reject the call.
    expect(description).toContain("claim_token");
    expect(description).not.toMatch(
      /you must also be acting as the step's assigned bot/i
    );
  });

  it("get_idea_enhancement_prompt is registered with an attachment-context provider passed through", async () => {
    const server = createMockServer();
    const IDEA_ID = "00000000-0000-4000-a000-00000000abcd";
    const AUTHOR_ID = "00000000-0000-4000-a000-000000000001";

    const ideaChain = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { id: IDEA_ID, title: "T", description: "D", author_id: AUTHOR_ID, project_kit: null },
        error: null,
      }),
    };
    const mockContext: McpContext = {
      supabase: { from: vi.fn(() => ideaChain) } as unknown as McpContext["supabase"],
      userId: AUTHOR_ID,
    };
    const getContext = vi.fn(() => mockContext);
    const provider = vi.fn().mockResolvedValue({
      promptBlock: "\n\n---\n**Attached Files:**\n\n## a.md\nhello",
      usage: { used: [{ id: "a1", name: "a.md", truncated: false }], omitted: [] },
    });

    registerTools(server, getContext, undefined, provider);

    const call = server.registerTool.mock.calls.find(
      (c: unknown[]) => c[0] === "get_idea_enhancement_prompt"
    );
    expect(call).toBeDefined();
    const callback = call![2];
    const result = await callback({ idea_id: IDEA_ID }, {});

    expect(result.isError).toBeUndefined();
    expect(provider).toHaveBeenCalledWith(mockContext.supabase, IDEA_ID);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.attachments.used).toEqual([{ id: "a1", name: "a.md", truncated: false }]);
    expect(parsed.user_prompt).toContain("## a.md");
    expect(parsed.next_tool).toBe("update_idea_description");
  });

  it("get_new_idea_enhancement_prompt is registered and returns the create_idea-pointed contract", async () => {
    const server = createMockServer();
    const mockContext: McpContext = {
      supabase: {} as McpContext["supabase"],
      userId: "test-user",
    };
    const getContext = vi.fn(() => mockContext);

    registerTools(server, getContext);

    const call = server.registerTool.mock.calls.find(
      (c: unknown[]) => c[0] === "get_new_idea_enhancement_prompt"
    );
    expect(call).toBeDefined();
    const callback = call![2];
    const result = await callback({ title: "New idea", description: "Draft desc" }, {});

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.next_tool).toBe("create_idea");
    expect(parsed.draft).toEqual({
      title: "New idea",
      description: "Draft desc",
    });
  });

  // Retirement sweep (docs/agent-voice-comments-design.html §4.1): nothing
  // outside set_agent_identity's own (deprecation) description should
  // instruct calling it as a working mechanism any more.
  it("no tool description instructs calling set_agent_identity as a working mechanism", () => {
    const server = createMockServer();
    registerTools(server, vi.fn());

    const offenders = server.registerTool.mock.calls
      .filter((call: unknown[]) => call[0] !== "set_agent_identity")
      .filter((call: unknown[]) => (call[1] as { description: string }).description.includes("set_agent_identity"))
      .map((call: unknown[]) => call[0]);

    expect(offenders).toEqual([]);
  });

  it("add_task_comment and add_step_comment descriptions document work_token", () => {
    const server = createMockServer();
    registerTools(server, vi.fn());

    for (const name of ["add_task_comment", "add_step_comment"]) {
      const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === name);
      expect((call![1] as { description: string }).description).toContain("work_token");
    }
  });

  // AC-4.1 / design doc §3b (Surface B): the three board read tools carry the
  // harmonised LIVE_DATA_SENTENCE — get_board's old bespoke "present this
  // data directly... NEVER write scripts to parse it" sentence is replaced by
  // it (the shared sentence carries both clauses), and it's appended for
  // get_task / get_my_tasks. No other tool description should pick it up.
  it("get_board, get_task, and get_my_tasks descriptions contain LIVE_DATA_SENTENCE, and no other tool's does", () => {
    const server = createMockServer();
    registerTools(server, vi.fn());

    const LIVE_TOOLS = ["get_board", "get_task", "get_my_tasks"];

    for (const name of LIVE_TOOLS) {
      const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === name);
      expect(call, `expected ${name} to be registered`).toBeDefined();
      expect((call![1] as { description: string }).description).toContain(LIVE_DATA_SENTENCE);
    }

    const offenders = server.registerTool.mock.calls
      .filter((call: unknown[]) => !LIVE_TOOLS.includes(call[0] as string))
      .filter((call: unknown[]) => (call[1] as { description: string }).description.includes(LIVE_DATA_SENTENCE))
      .map((call: unknown[]) => call[0]);

    expect(offenders).toEqual([]);
  });

  it("get_board's description no longer carries the old bespoke never-script-parse sentence", () => {
    const server = createMockServer();
    registerTools(server, vi.fn());

    const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === "get_board");
    const description = (call![1] as { description: string }).description;

    // Replaced by LIVE_DATA_SENTENCE, which carries both clauses — kept side
    // by side they'd read as two slightly different rules (design doc §3b).
    expect(description).not.toContain("NEVER write scripts to parse it");
  });
  // Card 1117ac6b: a missing usage report is refused before anything is read
  // or written, for complete_step and fail_step alike.
  it("complete_step and fail_step refuse a Claude attempt with no usage and touch nothing", async () => {
    for (const name of ["complete_step", "fail_step"]) {
      const server = createMockServer();
      const from = vi.fn(() => { throw new Error("database touched"); });
      registerTools(server, vi.fn(() => ({ supabase: { from } as unknown as McpContext["supabase"], userId: "u" })));
      const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === name)!;
      const result = await call[2]({ step_id: "00000000-0000-4000-8000-000000000001", claim_token: "ct_x", output: "done" }, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("usage_command");
      expect(from).not.toHaveBeenCalled();
    }
  });

  it("complete_step goes ahead with usage_unavailable, and for a Codex run", async () => {
    for (const extra of [{ usage_unavailable: "client has no shell" }, { agent: "codex" }]) {
      const server = createMockServer();
      const from = vi.fn(() => { throw new Error("database touched"); });
      registerTools(server, vi.fn(() => ({ supabase: { from } as unknown as McpContext["supabase"], userId: "u" })));
      const call = server.registerTool.mock.calls.find((c: unknown[]) => c[0] === "complete_step")!;
      const result = await call[2]({ step_id: "00000000-0000-4000-8000-000000000001", claim_token: "ct_x", output: "done", ...extra }, {});
      expect(from).toHaveBeenCalled();
      expect(result.content[0].text).toContain("database touched");
    }
  });
});
