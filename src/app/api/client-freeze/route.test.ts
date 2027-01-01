import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));
const error = vi.fn();
vi.mock("@/lib/logger", () => ({ logger: { error: (...a: unknown[]) => error(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { POST } from "./route";

const report = { id: "abc12345", kind: "dead_click", path: "/ideas/62e57071-3645-422f-96c0-b2042e39e6dd/board", at: 1_700_000_000_000, pagesWaiting: 1 };
const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request("http://localhost/api/client-freeze", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers }));
let n = 0;

describe("POST /api/client-freeze", () => {
  beforeEach(() => {
    error.mockClear();
    getUser.mockResolvedValue({ data: { user: { id: `user-${++n}` } } });
  });

  it("writes one line to the browser fault log", async () => {
    expect((await post(report)).status).toBe(200);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("client_error_diag", expect.objectContaining({ source: "board_freeze", kind: "dead_click", url: report.path, pagesWaiting: 1 }));
  });

  it("logs what had the cursor and what is known about a sleep", async () => {
    const facts = { focusNow: "dialog:typing", secondsSinceWake: 5, wakeUncertain: true, hiddenSeconds: 3600, longestGapSeconds: 3602 };
    await post({ ...report, kind: "locked_up", ...facts });
    expect(error).toHaveBeenCalledWith("client_error_diag", expect.objectContaining({ kind: "locked_up", ...facts }));
  });

  it("never logs fields it doesn't know", async () => {
    await post({ ...report, cardTitle: "secret words", clickedTag: "secret words" });
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret");
  });

  it("refuses signed-out callers", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await post(report)).status).toBe(401);
    expect(error).not.toHaveBeenCalled();
  });

  it("refuses oversized, unreadable and invalid bodies", async () => {
    expect((await post({ ...report, junk: "x".repeat(9000) })).status).toBe(413);
    expect((await post(report, { "content-length": "90000" })).status).toBe(413);
    expect((await post("not json")).status).toBe(400);
    expect((await post({ kind: "dead_click" })).status).toBe(400);
    expect(error).not.toHaveBeenCalled();
  });

  it("stops a caller after 10 reports, without affecting others", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "noisy" } } });
    for (let i = 0; i < 10; i++) expect((await post(report)).status).toBe(200);
    expect((await post(report)).status).toBe(429);
    expect(error).toHaveBeenCalledTimes(10);
    getUser.mockResolvedValue({ data: { user: { id: "quiet" } } });
    expect((await post(report)).status).toBe(200);
  });
});
