import { describe, it, expect, vi, afterEach } from "vitest";
import { callTelegram } from "./api";

const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

afterEach(() => vi.unstubAllEnvs());

describe("callTelegram", () => {
  it("does nothing without a key", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    const f = vi.fn();
    expect((await callTelegram("sendMessage", {}, f as unknown as typeof fetch)).kind).toBe("failed");
    expect(f).not.toHaveBeenCalled();
  });
  describe("with a fake key", () => {
    it("classifies results", async () => {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
      expect((await callTelegram("x", {}, reply(200, { ok: true, result: { message_id: 5 } }))).kind).toBe("ok");
      expect(await callTelegram("x", {}, reply(429, { ok: false, error_code: 429, parameters: { retry_after: 7 } }))).toEqual({ kind: "rate_limited", retryAfterSec: 7 });
      expect((await callTelegram("x", {}, reply(502, {}))).kind).toBe("retry");
      expect((await callTelegram("x", {}, reply(400, { ok: false, error_code: 400, description: "bad" }))).kind).toBe("failed");
    });
    it("sends bytes as multipart: text values plain, lists as JSON, files by field name", async () => {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
      let seen: RequestInit | undefined;
      const f = (async (_u: string, init: RequestInit) => {
        seen = init;
        return new Response(JSON.stringify({ ok: true, result: [{ message_id: 1 }] }), { status: 200 });
      }) as unknown as typeof fetch;
      const out = await callTelegram(
        "sendMediaGroup",
        { chat_id: "555", media: [{ type: "photo", media: "attach://file0" }] },
        f,
        { file0: { blob: new Blob(["x"], { type: "image/png" }), filename: "a.png" } }
      );
      expect(out.kind).toBe("ok");
      const form = seen?.body as FormData;
      expect(form).toBeInstanceOf(FormData);
      expect(form.get("chat_id")).toBe("555");
      expect(form.get("media")).toBe('[{"type":"photo","media":"attach://file0"}]');
      expect((form.get("file0") as File).name).toBe("a.png");
      expect(seen?.headers).toBeUndefined();
    });
    it("matches a block on the code, not the words", async () => {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
      expect((await callTelegram("x", {}, reply(403, { ok: false, error_code: 403, description: "something else entirely" }))).kind).toBe("blocked");
    });
    it("never puts the key in what it returns, even when the network error contains it", async () => {
      const key = ["123456789", "AAFakeKeyFakeKeyFakeKeyFake_1234"].join(":");
      vi.stubEnv("TELEGRAM_BOT_TOKEN", key);
      const leaky = (async () => { throw new TypeError(`fetch failed for https://api.telegram.org/bot${key}/sendMessage`); }) as unknown as typeof fetch;
      expect(JSON.stringify(await callTelegram("sendMessage", {}, leaky))).not.toContain(key);
      const timeout = (async () => { throw Object.assign(new Error(`t ${key}`), { name: "TimeoutError" }); }) as unknown as typeof fetch;
      expect(JSON.stringify(await callTelegram("sendMessage", {}, timeout))).not.toContain(key);
    });
    it("never resends after a timeout, but retries a failure before sending", async () => {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "1:fake");
      const timeout = (async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as unknown as typeof fetch;
      const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
      expect((await callTelegram("x", {}, timeout)).kind).toBe("unknown");
      expect((await callTelegram("x", {}, down)).kind).toBe("retry");
    });
  });
});
