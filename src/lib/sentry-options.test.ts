// @vitest-environment node
import { describe, it, expect } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { FAKE_KEY, MARK, run, withLocalServer } from "@/test/sentry-harness";
import { scrubString, scrubDeep } from "./sentry-scrub";

describe("Sentry never carries the Telegram bot key", () => {
  it("an error after an outgoing call to a bot address", async () => {
    const payload = await run(() =>
      withLocalServer(async (base) => {
        await fetch(`${base}/bot${FAKE_KEY}/sendMessage`, { method: "POST" });
        Sentry.captureException(new Error(`boom for ${base}/bot${FAKE_KEY}/sendMessage`));
      })
    );
    expect(payload).toContain("boom"); // the event was really captured
    expect(payload).not.toContain(MARK);
    expect(payload).not.toContain(FAKE_KEY);
  });

});

describe("scrubbing", () => {
  it("replaces a bot address and leaves other text alone", () => {
    expect(scrubString(`GET https://api.telegram.org/bot${FAKE_KEY}/getMe failed`)).toBe("GET https://api.telegram.org/bot[redacted]/getMe failed");
    expect(scrubString("https://vibecodes.co.uk/ideas/abc/board")).toBe("https://vibecodes.co.uk/ideas/abc/board");
  });
  it("scrubs nested values, the secret header and read-only fields without throwing", () => {
    const frozen = Object.freeze({ url: "/ok" });
    const out = scrubDeep({ a: [{ b: `x /bot${FAKE_KEY}/y` }], headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret" }, frozen });
    expect(JSON.stringify(out)).not.toContain(MARK);
    expect(JSON.stringify(out)).not.toContain("s3cret");
  });
});
