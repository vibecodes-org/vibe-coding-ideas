import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockGetUser = vi.fn();
const mockUsersEq = vi.fn();
const mockUsersUpdate = vi.fn(() => ({ eq: mockUsersEq }));
const userClient = {
  auth: { getUser: () => mockGetUser() },
  from: vi.fn(() => ({ update: mockUsersUpdate })),
};
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => userClient),
}));

const mockRpc = vi.fn();
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({ rpc: (...a: unknown[]) => mockRpc(...a) }),
}));

const afterCallbacks: Array<() => unknown> = [];
vi.mock("next/server", () => ({
  after: (cb: () => unknown) => {
    afterCallbacks.push(cb);
  },
}));

const mockJob = vi.fn();
vi.mock("@/lib/starter-tasks-job", () => ({
  runStarterTasksJob: (...a: unknown[]) => mockJob(...a),
}));

import { POST } from "./route";

const IDEA = "11111111-1111-4111-8111-111111111111";
const req = (body: unknown) =>
  new Request("http://localhost/api/onboarding/starter-tasks", {
    method: "POST",
    body: JSON.stringify(body),
  });
const claim = (over: Record<string, unknown>) => ({
  data: [{ claimed: false, status: "generating", attempts: 1, reason: "running", ...over }],
  error: null,
});

const originalEnv = process.env;
beforeEach(() => {
  vi.clearAllMocks();
  afterCallbacks.length = 0;
  process.env = { ...originalEnv, ANTHROPIC_API_KEY: "sk-test" };
  mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  mockUsersEq.mockResolvedValue({ error: null });
});
afterEach(() => {
  process.env = originalEnv;
});

describe("POST /api/onboarding/starter-tasks", () => {
  it("returns 400 for a bad id", async () => {
    const res = await POST(req({ ideaId: "nope" }));
    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 401 without a signed-in user", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await POST(req({ ideaId: IDEA }));
    expect(res.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns 503 when the platform key is missing", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const res = await POST(req({ ideaId: IDEA }));
    expect(res.status).toBe(503);
  });

  it.each([
    ["running", 409],
    ["done", 409],
    ["no_tries_left", 429],
    ["not_owner", 403],
    ["not_eligible", 403],
    ["already_used", 403],
  ])("maps the claim reason %s to %i and starts nothing", async (reason, status) => {
    mockRpc.mockResolvedValue(claim({ reason }));
    const res = await POST(req({ ideaId: IDEA }));
    expect(res.status).toBe(status);
    expect(afterCallbacks).toHaveLength(0);
    expect(mockUsersUpdate).not.toHaveBeenCalled();
  });

  it("returns 500 when the claim itself fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db" } });
    const res = await POST(req({ ideaId: IDEA }));
    expect(res.status).toBe(500);
  });

  it("on the first claim: answers 202, marks onboarding complete, schedules the job", async () => {
    mockRpc.mockResolvedValue(claim({ claimed: true, attempts: 1, reason: "claimed" }));
    const res = await POST(req({ ideaId: IDEA }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "generating", attempts: 1 });
    expect(mockRpc).toHaveBeenCalledWith("claim_starter_task_run", {
      p_idea_id: IDEA,
      p_user_id: "user-1",
      p_max_attempts: 3,
    });
    expect(mockUsersUpdate).toHaveBeenCalledTimes(1);
    expect(afterCallbacks).toHaveLength(1);
    expect(mockJob).not.toHaveBeenCalled();

    await afterCallbacks[0]();
    expect(mockJob).toHaveBeenCalledWith(
      expect.any(Function),
      expect.anything(),
      { userId: "user-1", ideaId: IDEA, attempt: 1 }
    );
  });

  it("on a retry: schedules the job with the new attempt and leaves onboarding alone", async () => {
    mockRpc.mockResolvedValue(claim({ claimed: true, attempts: 2, reason: "claimed" }));
    const res = await POST(req({ ideaId: IDEA }));
    expect(res.status).toBe(202);
    expect(mockUsersUpdate).not.toHaveBeenCalled();
    await afterCallbacks[0]();
    expect(mockJob).toHaveBeenCalledWith(
      expect.any(Function),
      expect.anything(),
      expect.objectContaining({ attempt: 2 })
    );
  });
});
