// Cross-board resume fix (bug 62e57071, Sentinel's investigation): the mint
// route is the SERVER backstop for the same bug the client-side chooser/
// task-choice fixes close — `terminal_sessions.task_id` carries no FK to
// `idea_id` (see the 00141_terminal_sessions migration), so nothing at the
// DB layer stops a client from minting a session that claims a task from one
// board while registering it under a different idea_id. These tests cover
// only the NEW task/idea guard this card adds — the route's pre-existing
// auth/cap/rate-limit/budget behaviour is unchanged and untested here.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// BodySchema requires ideaId/taskId to be real (RFC4122-variant) UUIDs
// (z.string().uuid()) — plain slugs like "idea-1", or an all-same-digit
// string, fail validation before the guard under test ever runs.
const { NOW_ISO, IDEA_1, IDEA_OTHER, TASK_ID } = vi.hoisted(() => ({
  NOW_ISO: "2026-08-19T12:00:00.000Z",
  IDEA_1: "faed9703-f223-4a32-8f3b-1aee2f2ddefd",
  IDEA_OTHER: "2100fcf5-6d9b-4d4f-a53d-7fcf9f70d16a",
  TASK_ID: "3d75a431-bc13-4f03-ae38-f90bb759e56b",
}));

// One configurable chain per table name — every chain method returns the
// SAME chain object, which is itself thenable (resolves to that table's
// configured `result` no matter which method the route happened to call
// last), mirroring oauth.test.ts's makeChain pattern in this repo.
function makeChain(result: { data?: unknown; error?: unknown; count?: number | null } = { data: null, error: null }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain: any = {};
  const methods = ["select", "insert", "eq", "in", "gte", "lt", "order", "limit", "maybeSingle"];
  for (const m of methods) chain[m] = vi.fn().mockReturnValue(chain);
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

const { mockFrom, mockGetUser, tableResults, insertSpy, mockGetPlatformTerminalCodexDefault, mockGetPlatformAntigravityDefault, mockGetPlatformEffort } = vi.hoisted(() => {
  const mockFrom = vi.fn();
  const mockGetUser = vi.fn();
  const tableResults: Record<string, { data?: unknown; error?: unknown; count?: number | null }> = {};
  const insertSpy = vi.fn();
  const mockGetPlatformTerminalCodexDefault = vi.fn();
  const mockGetPlatformEffort = vi.fn();
  const mockGetPlatformAntigravityDefault = vi.fn();
  return { mockFrom, mockGetUser, tableResults, insertSpy, mockGetPlatformTerminalCodexDefault, mockGetPlatformAntigravityDefault, mockGetPlatformEffort };
});

vi.mock("@/lib/terminal/platform-terminal-codex-model", () => ({
  getPlatformTerminalCodexModelDefault: (...args: unknown[]) => mockGetPlatformTerminalCodexDefault(...args),
}));

vi.mock("@/lib/terminal/platform-terminal-antigravity-model", () => ({
  getPlatformTerminalAntigravityModelDefault: (...args: unknown[]) => mockGetPlatformAntigravityDefault(...args),
}));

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

// Reap is exercised elsewhere (session-reap.test.ts) — stub it to "nothing to
// reap" so the cap/rate-limit reads below see a clean 0 active count.
vi.mock("@/lib/terminal/session-reap", () => ({
  reapExpiredSessions: vi.fn().mockResolvedValue({ activeBefore: 0, reapedIds: [] }),
}));

vi.mock("../../../../../terminal/shared/session-token.mjs", () => ({
  mintSessionTokens: vi.fn().mockResolvedValue({
    sid: "sid-minted-1",
    idea: IDEA_1,
    exp: Date.parse(NOW_ISO) + 60_000,
    browser: "browser-tok",
    bridge: "bridge-tok",
  }),
  mintHelperToken: vi.fn().mockResolvedValue("helper-tok"),
}));

import { POST } from "./route";
import { logger } from "@/lib/logger";
import { MACHINE_DEFAULT_TERMINAL_MODEL } from "@/lib/terminal/model-resolution";
import { SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS } from "@/lib/platform-model-defaults";

function req(body: unknown) {
  return new Request("http://localhost/api/terminal/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("TERMINAL_SESSION_SECRET", "test-secret");
  vi.setSystemTime(new Date(NOW_ISO));
  mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
  mockGetPlatformTerminalCodexDefault.mockResolvedValue(null);
  mockGetPlatformAntigravityDefault.mockReset();
  mockGetPlatformAntigravityDefault.mockResolvedValue(null);
  mockGetPlatformEffort.mockReset();
  mockGetPlatformEffort.mockResolvedValue(null);
  for (const key of Object.keys(tableResults)) delete tableResults[key];
  tableResults.ideas = { data: { id: IDEA_1, author_id: "user-1" }, error: null };
  tableResults.collaborators = { data: null, error: null };
  tableResults.board_tasks = { data: null, error: null }; // "no such task" by default
  // terminal_sessions backs the daily-budget read, the rate-limit read, AND
  // the final insert — all three only ever read `.count`/`.error`, so one
  // shared shape (0 rows so far, insert succeeds) covers every call.
  tableResults.terminal_sessions = { data: null, error: null, count: 0 };
  mockFrom.mockImplementation((table: string) => {
    if (table === "terminal_sessions") {
      // Distinguish the insert (asserted on separately) from the read-only
      // count queries, without changing what either resolves to.
      const chain = makeChain(tableResults.terminal_sessions);
      const realInsert = chain.insert;
      chain.insert = (...args: unknown[]) => {
        insertSpy(...args);
        return realInsert(...args);
      };
      return chain;
    }
    return makeChain(tableResults[table] ?? { data: null, error: null });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("POST /api/terminal/session — task/idea correctness guard (bug 62e57071)", () => {
  it("rejects a task_id that resolves to a DIFFERENT idea_id than the mint is targeting", async () => {
    tableResults.board_tasks = { data: { id: "task-1", idea_id: IDEA_OTHER }, error: null };

    const res = await POST(req({ ideaId: IDEA_1, taskId: TASK_ID }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/doesn't belong to this board/);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "Terminal session mint refused: task belongs to a different board",
      expect.objectContaining({ ideaId: IDEA_1, taskIdeaId: IDEA_OTHER }),
    );
  });

  it("accepts a task_id that resolves to the SAME idea_id as the mint", async () => {
    tableResults.board_tasks = { data: { id: "task-1", idea_id: IDEA_1 }, error: null };

    const res = await POST(req({ ideaId: IDEA_1, taskId: TASK_ID }));

    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ idea_id: IDEA_1, task_id: TASK_ID }),
    );
  });

  it("accepts a task_id that resolves to NO row at all — no FK exists, so a task deleted between page load and this click is a benign race, not a boundary this guard polices", async () => {
    tableResults.board_tasks = { data: null, error: null };

    const res = await POST(req({ ideaId: IDEA_1, taskId: TASK_ID }));

    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalled();
  });

  it("accepts a board-level launch with NO task_id at all — the guard only ever runs when a task_id is present", async () => {
    const res = await POST(req({ ideaId: IDEA_1 }));

    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ idea_id: IDEA_1, task_id: null }));
  });

  it("fails open (mints anyway, logs an error) when the task lookup read itself errors — a transient read failure must never block a legitimate mint", async () => {
    tableResults.board_tasks = { data: null, error: { message: "connection reset" } };

    const res = await POST(req({ ideaId: IDEA_1, taskId: TASK_ID }));

    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      "Terminal session mint: task lookup failed",
      expect.objectContaining({ error: "connection reset" }),
    );
  });
});

describe("POST /api/terminal/session — effective terminal model resolution (task c4ca2d95)", () => {
  it("omits model entirely when neither a user override nor a platform default is set", async () => {
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).not.toHaveProperty("model");
  });

  it("resolves to the platform default when the user has no override", async () => {
    tableResults.platform_settings = { data: { value: { model: "opus" } }, error: null };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(body.model).toBe("opus");
  });

  it("resolves to the user's own override, beating the platform default", async () => {
    tableResults.users = { data: { terminal_model: "sonnet" }, error: null };
    tableResults.platform_settings = { data: { value: { model: "opus" } }, error: null };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(body.model).toBe("sonnet");
  });

  it("omits model when the user opted into their machine's default, even with a platform default set (AC-5)", async () => {
    tableResults.users = { data: { terminal_model: MACHINE_DEFAULT_TERMINAL_MODEL }, error: null };
    tableResults.platform_settings = { data: { value: { model: "opus" } }, error: null };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(body).not.toHaveProperty("model");
  });

  it("degrades to omitting the model (never blocks the mint) when reading the user's row errors", async () => {
    tableResults.users = { data: null, error: { message: "connection reset" } };
    tableResults.platform_settings = { data: { value: { model: "opus" } }, error: null };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();

    expect(res.status).toBe(200);
    // Falls back to "no user override" -> resolves to the platform default,
    // rather than blocking or failing the mint.
    expect(body.model).toBe("opus");
    expect(logger.warn).toHaveBeenCalledWith(
      "Terminal session mint: failed to read terminal_model/terminal_auto_accept — omitting user overrides",
      expect.objectContaining({ error: "connection reset" }),
    );
  });
});

describe("POST /api/terminal/session — effective auto-accept resolution (task d3de150c)", () => {
  it("omits permissionMode entirely when the user's preference is off (default)", async () => {
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).not.toHaveProperty("permissionMode");
  });

  it("resolves to the literal 'auto' when the user's own preference is on", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_auto_accept: true }, error: null };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(body.permissionMode).toBe("auto");
  });

  it("has no platform-wide default input — a platform_settings row never turns this on by itself", async () => {
    tableResults.platform_settings = { data: { value: { permissionMode: "auto" } }, error: null };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(body).not.toHaveProperty("permissionMode");
  });

  it("degrades to omitting permissionMode (never blocks the mint) when reading the user's row errors", async () => {
    tableResults.users = { data: null, error: { message: "connection reset" } };

    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).not.toHaveProperty("permissionMode");
  });
});

describe("POST /api/terminal/session — remote control (task 5c8969cc)", () => {
  it("omits remoteControl when the preference is off/absent (byte-identical response)", async () => {
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).not.toHaveProperty("remoteControl");

    tableResults.users = { data: { terminal_model: null, terminal_remote_control: false }, error: null };
    const offBody = await (await POST(req({ ideaId: IDEA_1 }))).json();
    expect(offBody).not.toHaveProperty("remoteControl");
  });

  it("returns true when the user's own preference is on", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_remote_control: true }, error: null };
    const body = await (await POST(req({ ideaId: IDEA_1 }))).json();
    expect(body.remoteControl).toBe(true);
  });

  it("reads the column in the same single users query as the other terminal settings", async () => {
    await POST(req({ ideaId: IDEA_1 }));
    const selects = mockFrom.mock.results
      .map((r) => r.value)
      .filter((chain) => chain?.select)
      .flatMap((chain) => chain.select.mock.calls.map((c: unknown[]) => c[0]));
    expect(selects).toContain(
      "terminal_model, terminal_codex_model, terminal_codex_effort, terminal_antigravity_model, terminal_antigravity_effort, terminal_auto_accept, terminal_remote_control, terminal_effort",
    );
  });

  it("returns true on a resumeId mint too", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_remote_control: true }, error: null };
    const res = await POST(req({ ideaId: IDEA_1, resumeId: "5a22fd93-0aad-4872-a28f-61c90ff7f25b" }));
    expect(res.status).toBe(200);
    expect((await res.json()).remoteControl).toBe(true);
  });

  it.each(["codex", "antigravity"])("the one switch covers %s too (card ea6519ad)", async (agent) => {
    tableResults.users = { data: { terminal_model: null, terminal_remote_control: true }, error: null };
    const body = await (await POST(req({ ideaId: IDEA_1, agent }))).json();
    expect(body.remoteControl).toBe(true);
  });

  it("a users read error -> omitted, and the mint still succeeds (AC11)", async () => {
    tableResults.users = { data: null, error: { message: "connection reset" } };
    const res = await POST(req({ ideaId: IDEA_1 }));
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty("remoteControl");
  });
});

describe("POST /api/terminal/session — Claude starting effort (task 18a37612)", () => {
  const RESUME = "5a22fd93-0aad-4872-a28f-61c90ff7f25b";

  it("omits effort when neither the user nor the site set one (byte-identical response)", async () => {
    const body = await (await POST(req({ ideaId: IDEA_1 }))).json();
    expect(body).not.toHaveProperty("effort");
  });

  it("user level wins over the site level", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_effort: "xhigh" }, error: null };
    mockGetPlatformEffort.mockResolvedValue("high");
    expect((await (await POST(req({ ideaId: IDEA_1 }))).json()).effort).toBe("xhigh");
  });

  it("falls to the site level when the user is on Default", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_effort: null }, error: null };
    mockGetPlatformEffort.mockResolvedValue("high");
    expect((await (await POST(req({ ideaId: IDEA_1 }))).json()).effort).toBe("high");
  });

  it("user level with no site level", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_effort: "high" }, error: null };
    expect((await (await POST(req({ ideaId: IDEA_1 }))).json()).effort).toBe("high");
  });

  it("applies to resume mints too", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_effort: "max" }, error: null };
    expect((await (await POST(req({ ideaId: IDEA_1, resumeId: RESUME }))).json()).effort).toBe("max");
  });

  it("ignores an invalid stored user value and uses the site level", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_effort: "ultracode" }, error: null };
    mockGetPlatformEffort.mockResolvedValue("low");
    expect((await (await POST(req({ ideaId: IDEA_1 }))).json()).effort).toBe("low");
  });

  it("never lets a Claude effort reach a Codex launch, and skips the site read", async () => {
    tableResults.users = { data: { terminal_model: null, terminal_effort: "max" }, error: null };
    mockGetPlatformEffort.mockResolvedValue("high");
    const body = await (await POST(req({ ideaId: IDEA_1, agent: "codex" }))).json();
    expect(body.effort).not.toBe("max");
    expect(body.effort).not.toBe("high");
    expect(mockGetPlatformEffort).not.toHaveBeenCalled();
  });

  it("a users read error still lets the site level through, and the mint succeeds", async () => {
    tableResults.users = { data: null, error: { message: "connection reset" } };
    mockGetPlatformEffort.mockResolvedValue("high");
    const res = await POST(req({ ideaId: IDEA_1 }));
    expect(res.status).toBe(200);
    expect((await res.json()).effort).toBe("high");
  });
});

// Nick, 28 Aug 2026: isolating EVERY launch put even a lone first session in
// a throwaway `.claude/worktrees/<id>` copy. The mint route now answers
// "is another of your sessions already live on this board?" and the client
// only fires `--worktree` when it says yes.
describe("POST /api/terminal/session — concurrent-session isolation flag (isolate)", () => {
  it("isolate is false when this user has no other live session on the board", async () => {
    tableResults.terminal_sessions = { data: null, error: null, count: 0 };
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isolate).toBe(false);
  });

  it("isolate is true when another live session already exists on the board", async () => {
    tableResults.terminal_sessions = { data: null, error: null, count: 1 };
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isolate).toBe(true);
  });

  it("scopes the sibling count to this user, this board, live rows only", async () => {
    tableResults.terminal_sessions = { data: null, error: null, count: 1 };
    await POST(req({ ideaId: IDEA_1 }));
    // Every terminal_sessions chain shares one mock; the eq calls across the
    // route's reads must include the three scoping predicates.
    const eqCalls = mockFrom.mock.results
      .map((r) => r.value)
      .filter((chain) => chain?.eq)
      .flatMap((chain) => chain.eq.mock.calls as unknown[][]);
    expect(eqCalls).toEqual(
      expect.arrayContaining([
        ["user_id", "user-1"],
        ["idea_id", IDEA_1],
        ["status", "active"],
      ]),
    );
  });

  it("defaults to isolate=true (the safe side) when the sibling count read fails — and still mints", async () => {
    tableResults.terminal_sessions = { data: null, error: { message: "connection reset" }, count: null };
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isolate).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/live-sibling count failed/),
      expect.objectContaining({ ideaId: IDEA_1 }),
    );
  });
});

// Card 0301fe8e (Nick, 2026-08-25): the SAME claude conversation resumed
// twice at once. The mint route is the server backstop — a resume whose
// conversation this user already has a LIVE row on is refused, and a
// permitted resume stamps its conversation id onto the new row at insert
// time (closing the window in which the row carried null until the bridge
// announced it).
describe("POST /api/terminal/session — duplicate-conversation guard (card 0301fe8e)", () => {
  const CONV = "5a22fd93-0aad-4872-a28f-61c90ff7f25b";

  it("refuses a resume whose conversation is already live — 409 conversation_live, naming the live session, and mints NOTHING", async () => {
    tableResults.terminal_sessions = { data: { sid: "live-1", idea_id: IDEA_1 }, error: null, count: 0 };
    const res = await POST(req({ ideaId: IDEA_1, resumeId: CONV }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("conversation_live");
    expect(body.liveSid).toBe("live-1");
    expect(body.liveIdeaId).toBe(IDEA_1);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "Terminal session mint refused: conversation already live",
      expect.objectContaining({ resumeId: CONV, liveSid: "live-1" }),
    );
  });

  it("mints when no live row matches, stamping claude_session_id from resumeId at insert time", async () => {
    const res = await POST(req({ ideaId: IDEA_1, resumeId: CONV }));
    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ claude_session_id: CONV }));
  });

  it("a fresh (non-resume) mint never runs the guard — a live row is irrelevant — and inserts claude_session_id null", async () => {
    tableResults.terminal_sessions = { data: [{ sid: "live-1", idea_id: IDEA_1 }], error: null, count: 0 };
    const res = await POST(req({ ideaId: IDEA_1 }));
    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ claude_session_id: null }));
  });

  it("rejects a malformed resumeId at the schema (400) rather than passing it towards the shell", async () => {
    const res = await POST(req({ ideaId: IDEA_1, resumeId: "not-a-uuid; rm -rf /" }));
    expect(res.status).toBe(400);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it("fails open (mints anyway, logs an error) when the live-conversation lookup itself errors", async () => {
    tableResults.terminal_sessions = { data: null, error: { message: "boom" }, count: 0 };
    const res = await POST(req({ ideaId: IDEA_1, resumeId: CONV }));
    expect(res.status).toBe(200);
    expect(logger.error).toHaveBeenCalledWith(
      "Terminal session mint: live-conversation lookup failed",
      expect.objectContaining({ error: "boom", resumeId: CONV }),
    );
  });
});

describe("POST /api/terminal/session — Codex support (docs/codex-terminal-requirements.md FR-1/FR-5, implementation slice 2)", () => {
  it("stamps the new row 'claude' when agent is absent (AC-1: byte-identical to before this field existed)", async () => {
    const res = await POST(req({ ideaId: IDEA_1 }));
    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ agent: "claude" }));
  });

  it("stamps the new row 'codex' when the client sends agent: 'codex'", async () => {
    const res = await POST(req({ ideaId: IDEA_1, agent: "codex" }));
    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ agent: "codex" }));
  });

  // Card 6b2cb8ac: the "wrong agent" report couldn't be reproduced because the
  // mint log never said which agent a session started. It must now.
  it("logs which agent the session was minted for", async () => {
    await POST(req({ ideaId: IDEA_1, agent: "codex" }));
    expect(logger.info).toHaveBeenCalledWith(
      "Minted terminal session tokens",
      expect.objectContaining({ agent: "codex", sid: "sid-minted-1" }),
    );
    vi.mocked(logger.info).mockClear();
    await POST(req({ ideaId: IDEA_1 }));
    expect(logger.info).toHaveBeenCalledWith(
      "Minted terminal session tokens",
      expect.objectContaining({ agent: "claude" }),
    );
  });

  it("transfers a complete independent user Codex pair on a fresh launch", async () => {
    tableResults.users = {
      data: { terminal_codex_model: "gpt-6-astra", terminal_codex_effort: "high" }, error: null,
    };
    const res = await POST(req({ ideaId: IDEA_1, agent: "codex" }));
    expect(await res.json()).toMatchObject({ model: "gpt-6-astra", effort: "high" });
  });

  it("uses the independent platform terminal pair when the user inherits", async () => {
    mockGetPlatformTerminalCodexDefault.mockResolvedValue({ model: "gpt-daybreak-blue-latest", effort: "high" });
    const res = await POST(req({ ideaId: IDEA_1, agent: "codex" }));
    expect(await res.json()).toMatchObject({ model: "gpt-daybreak-blue-latest", effort: "high" });
  });

  it("omits the entire Codex pair for a machine-default opt-out", async () => {
    tableResults.users = {
      data: { terminal_codex_model: MACHINE_DEFAULT_TERMINAL_MODEL, terminal_codex_effort: null }, error: null,
    };
    const res = await POST(req({ ideaId: IDEA_1, agent: "codex" }));
    const body = await res.json();
    expect(body).not.toHaveProperty("model");
    expect(body).not.toHaveProperty("effort");
  });

  it("leaves Claude's existing model resolution unchanged when Codex settings exist", async () => {
    tableResults.users = {
      data: { terminal_model: "sonnet", terminal_codex_model: "gpt-6-astra", terminal_codex_effort: "high" }, error: null,
    };
    const res = await POST(req({ ideaId: IDEA_1 }));
    const body = await res.json();
    expect(body.model).toBe("sonnet");
    expect(body).not.toHaveProperty("effort");
  });

  it("rejects a malformed agent value at the schema (400)", async () => {
    const res = await POST(req({ ideaId: IDEA_1, agent: "chatgpt" }));
    expect(res.status).toBe(400);
    expect(insertSpy).not.toHaveBeenCalled();
  });
});

describe("POST /api/terminal/session — Antigravity starting model (card ea6519ad)", () => {
  const mint = async (user: Record<string, unknown> | null = null) => {
    if (user) tableResults.users = { data: user, error: null };
    return (await POST(req({ ideaId: IDEA_1, agent: "antigravity" }))).json();
  };

  it("sends the person's own model and effort, never Claude's or Codex's", async () => {
    const body = await mint({
      terminal_model: "sonnet",
      terminal_codex_model: "gpt-6-astra",
      terminal_codex_effort: "high",
      terminal_antigravity_model: "gemini-4-neon",
      terminal_antigravity_effort: "xhigh",
    });
    expect(body).toMatchObject({ model: "gemini-4-neon", effort: "xhigh" });
  });

  it("uses the site default when the person has none", async () => {
    mockGetPlatformAntigravityDefault.mockResolvedValue({ model: "gemini-4-carbon", effort: "low" });
    expect(await mint()).toMatchObject({ model: "gemini-4-carbon", effort: "low" });
  });

  it("otherwise starts on the Standard level's model", async () => {
    const standard = SEED_AGENT_AWARE_PLATFORM_MODEL_DEFAULTS.defaults.standard.antigravity;
    expect(await mint()).toMatchObject({ model: standard.model, effort: standard.effort });
  });

  it("sends no effort for a model that sets its own", async () => {
    const body = await mint({ terminal_antigravity_model: "gemini-pro-orchestrator", terminal_antigravity_effort: null });
    expect(body.model).toBe("gemini-pro-orchestrator");
    expect(body).not.toHaveProperty("effort");
  });

  it("sends nothing for My machine's default", async () => {
    const body = await mint({ terminal_antigravity_model: MACHINE_DEFAULT_TERMINAL_MODEL });
    expect(body).not.toHaveProperty("model");
    expect(body).not.toHaveProperty("effort");
  });
});

describe("POST /api/terminal/session: the automatic name on a resume (card e90cd22f)", () => {
  it("saves the name the conversation already had", async () => {
    const res = await POST(req({ ideaId: IDEA_1, autoName: "List sharing" }));
    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({ auto_name: "List sharing", display_name: null }));
  });

  it("cleans it first, and saves none when there is none", async () => {
    await POST(req({ ideaId: IDEA_1, autoName: "List\n\u202esharing  " }));
    const saved = insertSpy.mock.calls[0][0] as { auto_name: string | null };
    expect(saved.auto_name).not.toMatch(/[\n\u202e]/);
    await POST(req({ ideaId: IDEA_1, autoName: "   " }));
    await POST(req({ ideaId: IDEA_1 }));
    expect((insertSpy.mock.calls[1][0] as { auto_name: unknown }).auto_name).toBeNull();
    expect((insertSpy.mock.calls[2][0] as { auto_name: unknown }).auto_name).toBeNull();
  });
});
