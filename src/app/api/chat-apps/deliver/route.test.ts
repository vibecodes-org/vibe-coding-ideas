import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const process = vi.hoisted(() => vi.fn());
const afters = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("@/lib/chat-apps/deliver", () => ({ processDeliveries: process }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({}) }));
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => void afters.push(fn) }));

import { POST } from "./route";

const req = (auth?: string) =>
  new Request("http://x/api/chat-apps/deliver", { method: "POST", headers: auth ? { authorization: auth } : {}, body: "{}" });

beforeEach(() => { process.mockReset(); afters.length = 0; });
afterEach(() => vi.unstubAllEnvs());

describe("deliver address", () => {
  it("refuses everything when no bot key is set", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    vi.stubEnv("NOTIFICATION_WEBHOOK_SECRET", "s3cret");
    expect((await POST(req("Bearer s3cret"))).status).toBe(404);
    expect(afters).toHaveLength(0);
  });
  it("refuses a wrong, missing or blank secret and sends nothing", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
    vi.stubEnv("NOTIFICATION_WEBHOOK_SECRET", "s3cret");
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req("Bearer nope"))).status).toBe(401);
    vi.stubEnv("NOTIFICATION_WEBHOOK_SECRET", "");
    expect((await POST(req("Bearer "))).status).toBe(401);
    expect(afters).toHaveLength(0);
  });
  it("answers 202 at once and does the sending afterwards", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
    vi.stubEnv("NOTIFICATION_WEBHOOK_SECRET", "s3cret");
    expect((await POST(req("Bearer s3cret"))).status).toBe(202);
    expect(process).not.toHaveBeenCalled();
    await afters[0]();
    expect(process).toHaveBeenCalledTimes(1);
  });
});
