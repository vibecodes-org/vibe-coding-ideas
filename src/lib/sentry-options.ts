import * as Sentry from "@sentry/nextjs";
import { scrubBreadcrumb, scrubEvent, TELEGRAM_API } from "./sentry-scrub";

/** Server settings, kept here so a test can load the same ones the server uses. See sentry-scrub.ts. */
export function serverSentryOptions(): Sentry.NodeOptions {
  return {
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

    // Performance monitoring: sample 10% of transactions in production
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,

    // Don't send events in development
    enabled: process.env.NODE_ENV === "production",

    // Prevent OTel module duplication with Next.js 16 + Turbopack
    // that causes intermittent "No response is returned" 500s on cold starts
    skipOpenTelemetrySetup: true,

    // Guard 1: calls to Telegram are never recorded.
    integrations: [
      Sentry.nativeNodeFetchIntegration({ ignoreOutgoingRequests: (url) => url.startsWith(TELEGRAM_API) }),
      // disableIncomingRequestSpans is Sentry's own Next.js default; replacing the integration would drop it.
      Sentry.httpIntegration({
        disableIncomingRequestSpans: true,
        ignoreOutgoingRequests: (url) => url.startsWith(TELEGRAM_API),
      }),
    ],

    // Guard 2: whatever is sent is scrubbed first.
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubEvent,
    beforeSendSpan: scrubEvent,
  };
}
