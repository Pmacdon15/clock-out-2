import * as Sentry from "@sentry/nextjs";
import { SENTRY_TUNNEL, sentryOptions } from "./lib/sentry";

// Starts Sentry in the browser. Written out in full so Next inlines the
// NEXT_PUBLIC_ values into the client bundle.
Sentry.init({
  ...sentryOptions({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV,
  }),
  tunnel: SENTRY_TUNNEL,
});

// Lets Sentry follow client-side navigations between pages.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
