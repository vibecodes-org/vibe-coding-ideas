import { afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/nextjs";
import { serverSentryOptions } from "@/lib/sentry-options";

// Built from pieces so the test file itself never contains the whole fake key (Sentry sends source
// lines around a stack frame, which would put it in the payload for the wrong reason).
export const MARK = ["LEAK", "MARK"].join("");
export const FAKE_KEY = `123456789:AA${MARK}${MARK}_abc-1`;

export async function withLocalServer<T>(fn: (base: string) => Promise<T>): Promise<T> {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end('{"ok":true,"result":{}}');
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

export async function run(emit: () => void | Promise<void>, extra: Record<string, unknown> = {}) {
  const sent: string[] = [];
  Sentry.init({
    ...serverSentryOptions(),
    dsn: "https://public@o0.ingest.sentry.io/1",
    enabled: true,
    tracesSampleRate: 1.0,
    ...extra,
    transport: () => ({
      send: async (envelope: unknown) => {
        sent.push(JSON.stringify(envelope));
        return {};
      },
      flush: async () => true,
    }),
  });
  await emit();
  await Sentry.flush(2000);
  return sent.join("\n");
}

afterEach(async () => {
  await Sentry.close();
});

