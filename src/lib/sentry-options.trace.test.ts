// @vitest-environment node
import { describe, it, expect } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { FAKE_KEY, MARK, run, withLocalServer } from "@/test/sentry-harness";

// Its own file: Sentry's tracing can only be switched on once per process.
describe("Sentry never carries the Telegram bot key (traces)", () => {
  it("a sampled trace that made the call", async () => {
    const payload = await run(() =>
      withLocalServer(async (base) => {
        await Sentry.startSpan({ name: "webhook" }, async () => {
          await fetch(`${base}/bot${FAKE_KEY}/sendMessage`, { method: "POST" });
        });
      }),
      // Worst case: Sentry's own tracing on, so every outgoing call becomes part of the trace.
      { skipOpenTelemetrySetup: false }
    );
    expect(payload).toContain("webhook");
    expect(payload).not.toContain(MARK);
  });
});
