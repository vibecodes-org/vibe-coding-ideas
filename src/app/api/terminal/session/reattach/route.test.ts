// Terminal P2 (E2EE) — the reattach route now hands the session's key back
// too, so any of the owner's authenticated tabs/devices (not just the one
// that minted the session) can decrypt a live session. Covers only that new
// behaviour; the route's pre-existing auth/ownership/decideReattach logic is
// exercised indirectly (decideReattach itself is unit-tested elsewhere).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { NOW_ISO, SID, mockFrom, mockGetUser, mockGetPlatformEffort } = vi.hoisted(() => ({
  mockGetPlatformEffort: vi.fn(),
  NOW_ISO: "2026-08-19T12:00:00.000Z",
  SID: "sid-1",
  mockFrom: vi.fn(),
  mockGetUser: vi.fn(),
}));

function makeChain(result: { data?: unknown; error?: unknown }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain: any = {};
  const methods = ["select", "eq", "maybeSingle"];
  for (const m of methods) chain[m] = vi.fn().mockReturnValue(chain);
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

vi.mock("@/lib/terminal/platform-terminal-effort", () => ({
  getPlatformTerminalEffortDefault: (...args: unknown[]) => mockGetPlatformEffort(...args),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: (...args: unknown[]) => mockFrom(...args),
    auth: { getUser: () => mockGetUser() },
  }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/terminal/session-reap", () => ({
  reapExpiredSessions: vi.fn().mockResolvedValue({ activeBefore: 0, reapedIds: [] }),
}));

vi.mock("../../../../../../terminal/shared/session-token.mjs", () => ({
  mintSessionTokens: vi.fn().mockResolvedValue({
    sid: SID,
    idea: "idea-1",
    exp: Date.parse(NOW_ISO) + 60_000,
    browser: "browser-tok",
    bridge: "bridge-tok",
  }),
  mintHelperToken: vi.fn().mockResolvedValue("helper-tok"),
}));

import { POST } from "./route";

function req(body: unknown) {
  return new Request("http://localhost/api/terminal/session/reattach", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("TERMINAL_SESSION_SECRET", "test-secret");
  vi.setSystemTime(new Date(NOW_ISO));
  mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
  mockGetPlatformEffort.mockReset();
  mockGetPlatformEffort.mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("POST /api/terminal/session/reattach", () => {
  it("returns the registry's e2ee_session_key alongside the fresh tokens — happy path", async () => {
    mockFrom.mockReturnValue(
      makeChain({
        data: {
          sid: SID,
          idea_id: "idea-1",
          status: "active",
          expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
          cwd: "/repo",
          claude_session_id: null,
          display_name: null,
          e2ee_session_key: "a-base64-key",
        },
        error: null,
      }),
    );

    const res = await POST(req({ sid: SID }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sessionKey).toBe("a-base64-key");
    expect(body.browserToken).toBe("browser-tok");
  });

  it("returns the row's agent so a reattached Codex session keeps its label after a reload (Nick, 7 Sep 2026)", async () => {
    mockFrom.mockReturnValue(
      makeChain({
        data: {
          sid: SID,
          idea_id: "idea-1",
          status: "active",
          expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
          cwd: "/repo",
          claude_session_id: null,
          display_name: null,
          e2ee_session_key: null,
          agent: "codex",
        },
        error: null,
      }),
    );

    const res = await POST(req({ sid: SID }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agent).toBe("codex");
  });

  it("returns everything that names the tab, from the session's own row (card e90cd22f)", async () => {
    const row: Record<string, unknown> = {
      sid: SID,
      idea_id: "idea-1",
      status: "active",
      expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
      cwd: "/repo",
      claude_session_id: null,
      display_name: null,
      auto_name: "List sharing",
      task_id: "task-1",
      task_title: "Add a print button",
      created_at: "2026-08-19T11:00:00.000Z",
      e2ee_session_key: null,
      agent: "claude",
    };
    // Only the columns asked for, as the real database answers.
    const chain = makeChain({ data: null, error: null });
    chain.select = vi.fn((columns: string) => {
      const data = Object.fromEntries(columns.split(",").map((c) => [c.trim(), row[c.trim()]]));
      return makeChain({ data, error: null });
    });
    mockFrom.mockReturnValue(chain);

    const res = await POST(req({ sid: SID }));
    expect(await res.json()).toMatchObject({
      displayName: null,
      autoName: "List sharing",
      taskId: "task-1",
      taskTitle: "Add a print button",
      createdAt: "2026-08-19T11:00:00.000Z",
    });
  });

  it("returns null sessionKey for a session that predates the feature (no key ever stored)", async () => {
    mockFrom.mockReturnValue(
      makeChain({
        data: {
          sid: SID,
          idea_id: "idea-1",
          status: "active",
          expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
          cwd: "/repo",
          claude_session_id: null,
          display_name: null,
          e2ee_session_key: null,
        },
        error: null,
      }),
    );

    const res = await POST(req({ sid: SID }));
    const body = await res.json();
    expect(body.sessionKey).toBeNull();
  });

  it("error path: a session already ended is refused before any key is ever considered", async () => {
    mockFrom.mockReturnValue(
      makeChain({
        data: {
          sid: SID,
          idea_id: "idea-1",
          status: "ended",
          expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
          cwd: "/repo",
          claude_session_id: null,
          display_name: null,
          e2ee_session_key: "a-base64-key",
        },
        error: null,
      }),
    );

    const res = await POST(req({ sid: SID }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("reattach_ended");
    expect(body.sessionKey).toBeUndefined();
  });
});

// Task 5c8969cc: a relaunch of a silent bridge is resume-shaped, so the route
// carries the user's CURRENT Remote Control preference into it.
describe("POST /api/terminal/session/reattach — remote control (task 5c8969cc)", () => {
  const liveRow = (agent?: string) => ({
    sid: SID,
    idea_id: "idea-1",
    status: "active",
    expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
    cwd: "/repo",
    claude_session_id: null,
    display_name: null,
    e2ee_session_key: null,
    ...(agent ? { agent } : {}),
  });
  function tables(row: unknown, users: { data?: unknown; error?: unknown }) {
    mockFrom.mockImplementation((t: string) => (t === "users" ? makeChain(users) : makeChain({ data: row, error: null })));
  }

  it("returns remoteControl true for a Claude row when the preference is on", async () => {
    tables(liveRow("claude"), { data: { terminal_remote_control: true }, error: null });
    const res = await POST(req({ sid: SID }));
    expect(res.status).toBe(200);
    expect((await res.json()).remoteControl).toBe(true);
  });

  it("omits it when the preference is off", async () => {
    tables(liveRow(), { data: { terminal_remote_control: false }, error: null });
    const body = await (await POST(req({ sid: SID }))).json();
    expect(body).not.toHaveProperty("remoteControl");
  });

  it("omits it for a Codex row and never reads the user's preference", async () => {
    tables(liveRow("codex"), { data: { terminal_remote_control: true }, error: null });
    const body = await (await POST(req({ sid: SID }))).json();
    expect(body).not.toHaveProperty("remoteControl");
    expect(mockFrom).not.toHaveBeenCalledWith("users");
  });

  it("a users read error -> omitted, and the reattach still succeeds", async () => {
    tables(liveRow("claude"), { data: null, error: { message: "connection reset" } });
    const res = await POST(req({ sid: SID }));
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty("remoteControl");
  });

  // Task 18a37612: the resume-shaped relaunch carries the resolved Claude effort.
  describe("starting effort", () => {
    function setup(opts: { agent?: string; user?: unknown; usersError?: boolean }) {
      const row = {
        sid: SID,
        idea_id: "idea-1",
        status: "active",
        expires_at: new Date(Date.parse(NOW_ISO) + 60_000).toISOString(),
        cwd: "/repo",
        claude_session_id: null,
        display_name: null,
        e2ee_session_key: null,
        agent: opts.agent ?? "claude",
      };
      mockFrom.mockImplementation((table: string) =>
        table === "users"
          ? makeChain(
              opts.usersError
                ? { data: null, error: { message: "boom" } }
                : { data: { terminal_remote_control: false, terminal_effort: opts.user ?? null }, error: null },
            )
          : makeChain({ data: row, error: null }),
      );
    }

    it("user level wins over the site level", async () => {
      setup({ user: "xhigh" });
      mockGetPlatformEffort.mockResolvedValue("high");
      expect((await (await POST(req({ sid: SID }))).json()).effort).toBe("xhigh");
    });

    it("only the site level set -> the site level", async () => {
      setup({});
      mockGetPlatformEffort.mockResolvedValue("high");
      expect((await (await POST(req({ sid: SID }))).json()).effort).toBe("high");
    });

    it("nothing set -> omitted", async () => {
      setup({});
      expect(await (await POST(req({ sid: SID }))).json()).not.toHaveProperty("effort");
    });

    it("a users read error still lets the site level through", async () => {
      setup({ usersError: true });
      mockGetPlatformEffort.mockResolvedValue("low");
      const res = await POST(req({ sid: SID }));
      expect(res.status).toBe(200);
      expect((await res.json()).effort).toBe("low");
    });

    it("a Codex row never reads or carries it", async () => {
      setup({ agent: "codex", user: "max" });
      mockGetPlatformEffort.mockResolvedValue("high");
      const body = await (await POST(req({ sid: SID }))).json();
      expect(body).not.toHaveProperty("effort");
      expect(mockGetPlatformEffort).not.toHaveBeenCalled();
    });
  });
});
