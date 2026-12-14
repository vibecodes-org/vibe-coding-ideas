import * as Sentry from "@sentry/nextjs";
import { scrubBreadcrumb, scrubEvent } from "./src/lib/sentry-scrub";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Performance monitoring — sample 10% of transactions in production
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,

  // Don't send events in development
  enabled: process.env.NODE_ENV === "production",

  // Prevent OTel module duplication with Next.js 16 + Turbopack
  skipOpenTelemetrySetup: true,

  // The Telegram code never runs on the edge today. The same scrub is applied anyway, so the bot
  // key still could not reach Sentry if that changed.
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubEvent,
  beforeSendSpan: scrubEvent,
});
