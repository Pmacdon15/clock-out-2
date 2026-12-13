import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolved } from "../utils";

const mocks = vi.hoisted(() => ({
  stop: vi.fn(async () => {}),
  reauthorize: vi.fn(),
  user: null as unknown,
  isLoaded: true,
}));

vi.mock("@/lib/google-calendar-actions", () => ({
  stopGoogleCalendarSyncAction: mocks.stop,
}));
vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: mocks.user, isLoaded: mocks.isLoaded }),
}));

import GoogleCalendarKeepAlive, {
  RESTORE_KEY,
} from "@/components/GoogleCalendarKeepAlive";
import type { GoogleCalendarSyncStatus } from "@/lib/google-calendar-actions";
import { GOOGLE_CALENDAR_SCOPE } from "@/lib/google-calendar-scope";

const HERE = "https://app.test/dashboard/hours";
let assign: ReturnType<typeof vi.fn>;
const originalLocation = window.location;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.isLoaded = true;
  mocks.reauthorize.mockResolvedValue({
    verification: {
      externalVerificationRedirectURL: new URL("https://accounts.google.com/o"),
    },
  });
  mocks.user = {
    externalAccounts: [{ provider: "google", reauthorize: mocks.reauthorize }],
  };
  assign = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { href: HERE, assign },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
});

const renderStatus = (status: GoogleCalendarSyncStatus) =>
  render(<GoogleCalendarKeepAlive statusPromise={resolved(status)} />);

describe("GoogleCalendarKeepAlive", () => {
  it("sends the user back through Google when calendar access was lost", async () => {
    renderStatus("lost");
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o"),
    );
    expect(mocks.reauthorize).toHaveBeenCalledWith({
      additionalScopes: [GOOGLE_CALENDAR_SCOPE],
      redirectUrl: HERE,
    });
    expect(sessionStorage.getItem(RESTORE_KEY)).not.toBeNull();
  });

  it.each(["connected", "off"] as const)("does nothing when %s", (status) => {
    sessionStorage.setItem(RESTORE_KEY, String(Date.now()));
    renderStatus(status);
    expect(mocks.reauthorize).not.toHaveBeenCalled();
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RESTORE_KEY) === null).toBe(
      status === "connected",
    );
  });

  it("waits for Clerk to load the user", () => {
    mocks.isLoaded = false;
    renderStatus("lost");
    expect(mocks.reauthorize).not.toHaveBeenCalled();
  });

  it("turns sync off instead of looping when the user turned Google down", async () => {
    sessionStorage.setItem(RESTORE_KEY, String(Date.now() - 60_000));
    renderStatus("lost");
    await waitFor(() => expect(mocks.stop).toHaveBeenCalled());
    expect(mocks.reauthorize).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RESTORE_KEY)).toBeNull();
  });

  it("doesn't throw when turning sync off fails", async () => {
    mocks.stop.mockRejectedValueOnce(new Error("offline"));
    sessionStorage.setItem(RESTORE_KEY, String(Date.now() - 60_000));
    renderStatus("lost");
    await waitFor(() => expect(mocks.stop).toHaveBeenCalled());
    expect(mocks.reauthorize).not.toHaveBeenCalled();
  });

  it("tries again on a later sign-in", async () => {
    sessionStorage.setItem(RESTORE_KEY, String(Date.now() - 60 * 60_000));
    renderStatus("lost");
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("lets a later page try again when Google can't be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.reauthorize.mockRejectedValue(new Error("offline"));
    renderStatus("lost");
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(sessionStorage.getItem(RESTORE_KEY)).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
