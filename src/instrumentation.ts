import * as Sentry from "@sentry/nextjs";
import { SENTRY_TUNNEL, sentryOptions } from "./lib/sentry";

/** Starts Sentry on the server (Node.js and edge runtimes). */
export function register() {
  const options = sentryOptions({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.VERCEL_ENV,
  });
  // The Node.js server answers the browser's tunnel; the edge SDK can't.
  Sentry.init(
    process.env.NEXT_RUNTIME === "nodejs"
      ? {
          ...options,
          integrations: [Sentry.serveTunnelIntegration(SENTRY_TUNNEL)],
        }
      : options,
  );
}

/** Reports errors thrown in server components, route handlers and actions. */
export const onRequestError = Sentry.captureRequestError;
