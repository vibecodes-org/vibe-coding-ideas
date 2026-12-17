import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { nudgeSessionForChat } from "./chat-nudge";

describe("nudgeSessionForChat", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("TERMINAL_SESSION_SECRET", "test-secret-test-secret-test-secret");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends a bodiless request with only a control token, and reports who was reached", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ reached: 1 }) });
    expect(await nudgeSessionForChat("user-1", "sid-1")).toBe(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/nudge?session=sid-1");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(init.headers.Authorization).toMatch(/^Bearer /);
  });

  it("does nothing without the shared secret", async () => {
    vi.stubEnv("TERMINAL_SESSION_SECRET", "   ");
    expect(await nudgeSessionForChat("user-1", "sid-1")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws when the relay is down or answers badly", async () => {
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await nudgeSessionForChat("user-1", "sid-1")).toBeNull();
    fetchMock.mockResolvedValueOnce({ ok: false });
    expect(await nudgeSessionForChat("user-1", "sid-1")).toBeNull();
  });
});
