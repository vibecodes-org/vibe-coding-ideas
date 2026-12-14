import * as Sentry from "@sentry/nextjs";
import { serverSentryOptions } from "./src/lib/sentry-options";

// The settings live in src/lib/sentry-options.ts so a test can load the same ones. They keep the
// Telegram bot key (part of the web address we call) out of everything Sentry sends.
Sentry.init(serverSentryOptions());
