import { afterEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureRequestError: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
  serveTunnelIntegration: vi.fn((options: unknown) => ({ tunnel: options })),
}));
vi.mock("@sentry/nextjs", () => sentry);

import { onRequestError, register } from "@/instrumentation";
import { SENTRY_TUNNEL, sentryOptions } from "@/lib/sentry";

describe("sentryOptions", () => {
  it("reports errors only, without personal data, when a DSN is set", () => {
    expect(
      sentryOptions({
        dsn: "https://key@o1.ingest.sentry.io/1",
        environment: "production",
      }),
    ).toEqual({
      dsn: "https://key@o1.ingest.sentry.io/1",
      enabled: true,
      environment: "production",
      tracesSampleRate: 0,
      sendDefaultPii: false,
    });
  });

  it("is off without a DSN and names the environment development", () => {
    expect(sentryOptions({ dsn: undefined, environment: undefined })).toEqual(
      expect.objectContaining({
        enabled: false,
        environment: "development",
      }),
    );
  });

  it("tunnels browser events through a same-origin route", () => {
    expect(SENTRY_TUNNEL).toEqual({ path: "/monitoring" });
  });
});

describe("instrumentation", () => {
  afterEach(() => vi.resetModules());

  it("starts Sentry on the Node.js server, serving the browser tunnel", () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://key@o1.ingest.sentry.io/1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    register();
    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        environment: "preview",
        integrations: [{ tunnel: { path: "/monitoring" } }],
      }),
    );
    expect(onRequestError).toBe(sentry.captureRequestError);
  });

  it("starts Sentry on the edge runtime without the tunnel", () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://key@o1.ingest.sentry.io/1");
    vi.stubEnv("NEXT_RUNTIME", "edge");
    register();
    expect(sentry.init.mock.calls[0]?.[0]).not.toHaveProperty("integrations");
  });

  it("starts Sentry in the browser, sending events through the tunnel", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", "production");
    const client = await import("@/instrumentation-client");
    expect(client.onRouterTransitionStart).toBe(
      sentry.captureRouterTransitionStart,
    );
    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
        environment: "production",
        tunnel: { path: "/monitoring" },
      }),
    );
  });
});
