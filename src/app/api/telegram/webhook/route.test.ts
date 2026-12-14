import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { telegramWebhookSecret } from "@/lib/chat-apps/telegram/config";

const handle = vi.hoisted(() => vi.fn());
vi.mock("@/lib/chat-apps/inbound", () => ({ handleTelegramUpdate: handle }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({}) }));

import { POST } from "./route";

const req = (headers: Record<string, string>, body: string) =>
  new Request("http://x/api/telegram/webhook", { method: "POST", headers, body });

beforeEach(() => handle.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe("telegram webhook address", () => {
  it("refuses everything when no bot key is set, even with a plausible secret", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    const r = await POST(req({ "x-telegram-bot-api-secret-token": "anything" }, '{"update_id":1}'));
    expect(r.status).toBe(404);
    expect(handle).not.toHaveBeenCalled();
  });
  it("answers 401 without reading the body when the secret is wrong or missing", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
    for (const headers of [{} as Record<string, string>, { "x-telegram-bot-api-secret-token": "wrong" }]) {
      const rq = req(headers, '{"update_id":1}');
      const spy = vi.spyOn(rq, "text");
      expect((await POST(rq)).status).toBe(401);
      expect(spy).not.toHaveBeenCalled();
    }
    expect(handle).not.toHaveBeenCalled();
  });
  it("hands a good update on, and refuses bad bodies and oversize bodies", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
    const h = { "x-telegram-bot-api-secret-token": telegramWebhookSecret() };
    expect((await POST(req(h, '{"update_id":1}'))).status).toBe(200);
    expect(handle).toHaveBeenCalledTimes(1);
    expect((await POST(req(h, "not json"))).status).toBe(400);
    expect((await POST(req(h, '{"nope":1}'))).status).toBe(400);
    expect((await POST(req({ ...h, "content-length": "999999" }, "{}"))).status).toBe(413);
    expect((await POST(req(h, "x".repeat(300 * 1024)))).status).toBe(413);
    expect(handle).toHaveBeenCalledTimes(1);
  });
});
