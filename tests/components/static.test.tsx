import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({
  Show: ({ when, children }: { when: string; children: React.ReactNode }) => (
    <div data-testid={`show-${when}`}>{children}</div>
  ),
  SignInButton: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="sign-in">{children}</div>
  ),
  OrganizationSwitcher: () => <div data-testid="org-switcher" />,
  UserButton: () => <div data-testid="user-button" />,
}));
vi.mock("@clerk/ui/themes", () => ({ dark: {} }));

import Footer from "@/components/Footer";
import { SettingsFallback } from "@/components/fallbacks/settings-fallback";
import TimeClockSkeleton from "@/components/fallbacks/time-clock-fallback";
import { ViewHoursFallback } from "@/components/fallbacks/view-hours-fallback";
import MainPageHeader from "@/components/headers/main-page-header";

describe("fallbacks", () => {
  it("renders the time clock skeleton", () => {
    const { container, getByRole } = render(<TimeClockSkeleton />);
    expect(container.firstChild).toHaveClass("animate-pulse");
    expect(getByRole("status", { name: "Loading time clock" })).toBeVisible();
    // Three recent-activity rows.
    expect(container.querySelectorAll(".rounded-xl.border.p-4")).toHaveLength(
      3,
    );
  });

  it("renders a placeholder for each settings section and option", () => {
    const { container } = render(<SettingsFallback />);
    expect(container.querySelectorAll(".rounded-lg.h-9")).toHaveLength(4);
    expect(container.querySelectorAll(".rounded-2xl")).toHaveLength(3);
  });

  it("renders placeholders for the hours view", () => {
    const { container } = render(<ViewHoursFallback />);
    expect(container.querySelectorAll(".h-8.w-16")).toHaveLength(5);
    expect(container.querySelectorAll(".p-4")).toHaveLength(3);
  });
});

describe("Footer", () => {
  it("links to every public page and the contact address", () => {
    render(<Footer />);
    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual([
      "/",
      "/plans",
      "/mcp",
      "/privacy",
      "/tos",
      "mailto:patrick@patmac.ca",
    ]);
    expect(screen.getByTitle("Email")).toBeInTheDocument();
  });
});

describe("MainPageHeader", () => {
  it("shows account controls when signed in and a sign-in button otherwise", () => {
    render(<MainPageHeader />);
    expect(
      screen.getByRole("heading", { name: "Clock Out" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Plans" })).toBeNull();
    expect(screen.getByTestId("show-signed-in")).toContainElement(
      screen.getByTestId("org-switcher"),
    );
    expect(screen.getByTestId("show-signed-in")).toContainElement(
      screen.getByTestId("user-button"),
    );
    expect(screen.getByTestId("show-signed-out")).toContainElement(
      screen.getByRole("button", { name: "Sign In" }),
    );
  });
});
