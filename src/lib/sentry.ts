/*
 * Sentry error reporting. sentry-poll.yml opens a GitHub issue for each
 * new error; adding the `claude` label after a look starts the Claude Code
 * workflow (.github/workflows/claude.yml). See docs/auto-fix-pipeline.md.
 *
 * Errors only: no tracing, replays or logs, and no personal data. Reporting
 * is off unless NEXT_PUBLIC_SENTRY_DSN is set, so local dev and CI send
 * nothing. Imported by the instrumentation files, so relative imports only.
 */

/**
 * Sentry's managed tunnel: the browser posts events to this same-origin path
 * and the server forwards them, so the CSP's `connect-src 'self'` covers it
 * and ad blockers don't drop them. Set the same value on both sides.
 */
export const SENTRY_TUNNEL = { path: "/monitoring" };

export function sentryOptions({
  dsn,
  environment,
}: {
  dsn: string | undefined;
  environment: string | undefined;
}) {
  return {
    dsn,
    enabled: Boolean(dsn),
    environment: environment || "development",
    tracesSampleRate: 0,
    sendDefaultPii: false,
  };
}
