import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { securityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  typedRoutes: true,
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Vercel restores Turbopack's disk cache between builds, and a reused
    // cache has made the build run src/instrumentation.ts through PostCSS
    // ("CssSyntaxError: Unknown word SENTRY_TUNNEL") in pats-pretrips.
    // Production builds start clean instead; `next dev` keeps its cache.
    turbopackFileSystemCacheForBuild: false,
  },
  headers() {
    return Promise.resolve([
      { source: "/:path*", headers: [...securityHeaders] },
    ]);
  },
};

export default withSentryConfig(nextConfig, {
  org: "landscapefriend",
  project: "clock-out",
  // Source maps upload only when SENTRY_AUTH_TOKEN is set (on Vercel), so
  // stack traces in Sentry, and the issues Claude fixes, show real code.
  authToken: process.env.SENTRY_AUTH_TOKEN,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  silent: !process.env.CI,
  telemetry: false,
});
