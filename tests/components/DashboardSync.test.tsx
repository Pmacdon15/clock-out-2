import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { resolved } from "../utils";

const mocks = vi.hoisted(() => ({
  orgSwitcher: vi.fn(),
  synced: [] as unknown[],
}));

vi.mock("@/components/OrgSwitcher", () => ({
  useOrgSwitcher: mocks.orgSwitcher,
}));
vi.mock("@/components/TimezoneSync", () => ({
  default: ({ settingsPromise }: { settingsPromise: unknown }) => {
    mocks.synced.push(settingsPromise);
    return <div data-testid="timezone-sync" />;
  },
}));
vi.mock("@/components/ArrivalPromptSync", () => ({
  default: ({ configPromise }: { configPromise: unknown }) => {
    mocks.synced.push(configPromise);
    return <div data-testid="arrival-prompt-sync" />;
  },
}));
vi.mock("@/components/PushTokenSync", () => ({
  default: ({ settingsPromise }: { settingsPromise: unknown }) => {
    mocks.synced.push(settingsPromise);
    return <div data-testid="push-token-sync" />;
  },
}));

vi.mock("@/components/GoogleCalendarKeepAlive", () => ({
  default: ({ statusPromise }: { statusPromise: unknown }) => {
    mocks.synced.push(statusPromise);
    return <div data-testid="google-calendar-keep-alive" />;
  },
}));

import DashboardSync from "@/components/DashboardSync";

describe("DashboardSync", () => {
  it("follows the active org, syncs the time zone and push token, and watches for arrivals", () => {
    const orgIdPromise = resolved("org_1");
    const settingsPromise = resolved({
      ok: false as const,
      error: { reason: "x" },
    });
    const arrivalConfigPromise = resolved({
      ok: true as const,
      value: { enabled: false, sites: [] },
    });
    render(
      <DashboardSync
        arrivalConfigPromise={arrivalConfigPromise}
        orgIdPromise={orgIdPromise}
        settingsPromise={settingsPromise}
      />,
    );
    expect(mocks.orgSwitcher).toHaveBeenCalledWith(orgIdPromise);
    expect(screen.getByTestId("timezone-sync")).toBeInTheDocument();
    expect(screen.getByTestId("push-token-sync")).toBeInTheDocument();
    expect(screen.getByTestId("arrival-prompt-sync")).toBeInTheDocument();
    expect(
      screen.queryByTestId("google-calendar-keep-alive"),
    ).not.toBeInTheDocument();
    expect(mocks.synced).toEqual([
      settingsPromise,
      settingsPromise,
      arrivalConfigPromise,
    ]);
  });

  it("keeps Google Calendar access when given its sync status", () => {
    const statusPromise = resolved("lost" as const);
    mocks.synced.length = 0;
    render(
      <DashboardSync
        arrivalConfigPromise={resolved({
          ok: true as const,
          value: { enabled: false, sites: [] },
        })}
        googleCalendarPromise={statusPromise}
        orgIdPromise={resolved("org_1")}
        settingsPromise={resolved({
          ok: false as const,
          error: { reason: "x" },
        })}
      />,
    );
    expect(
      screen.getByTestId("google-calendar-keep-alive"),
    ).toBeInTheDocument();
    expect(mocks.synced).toContain(statusPromise);
  });
});
