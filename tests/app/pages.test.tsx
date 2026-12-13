import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({
  Geist: () => ({ variable: "font-sans-var" }),
  Geist_Mono: () => ({ variable: "font-mono-var" }),
}));
vi.mock("@vercel/analytics/next", () => ({
  Analytics: () => <div data-testid="analytics" />,
}));
vi.mock("@/components/Providers", () => ({
  Providers: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="providers">{children}</div>
  ),
}));
vi.mock("@/components/Footer", () => ({
  default: () => <footer data-testid="footer" />,
}));
vi.mock("@clerk/nextjs", () => ({
  PricingTable: ({ for: forType }: { for: string }) => (
    <div data-testid="pricing">{forType}</div>
  ),
}));

import RootLayout, { metadata, viewport } from "@/app/layout";
import McpPage, { metadata as mcpMetadata } from "@/app/mcp/page";
import PlansPage from "@/app/plans/page";
import PrivacyPage from "@/app/privacy/page";
import TOSPage from "@/app/tos/page";

describe("RootLayout", () => {
  it("wraps pages with fonts, providers, analytics and the footer", () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <p>page body</p>
      </RootLayout>,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.documentElement.getAttribute("lang")).toBe("en");
    expect(doc.body.className).toContain("font-sans-var");
    expect(doc.body.className).toContain("font-mono-var");
    const providers = doc.querySelector('[data-testid="providers"]');
    expect(providers?.querySelector("main")?.textContent).toBe("page body");
    expect(
      providers?.querySelector('[data-testid="analytics"]'),
    ).not.toBeNull();
    expect(providers?.querySelector('[data-testid="footer"]')).not.toBeNull();
  });

  it("describes the app in its metadata and viewport", () => {
    expect(metadata).toMatchObject({
      metadataBase: new URL("https://clockout.patmac.ca"),
      title: {
        default: "Clock Out | Simple Time Tracking for Teams",
        template: "%s | Clock Out",
      },
      description: expect.stringContaining("simple time clock for teams"),
      openGraph: expect.objectContaining({ siteName: "Clock Out" }),
      twitter: expect.objectContaining({ card: "summary_large_image" }),
      manifest: "/manifest.webmanifest",
      appleWebApp: {
        capable: true,
        statusBarStyle: "default",
        title: "Clock Out",
      },
      icons: {
        icon: [
          { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { url: "/icon.svg", type: "image/svg+xml" },
        ],
        apple: [
          { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
        ],
      },
    });
    expect(viewport).toEqual({
      themeColor: "#09090b",
      width: "device-width",
      initialScale: 1,
      viewportFit: "cover",
    });
  });
});

describe("PlansPage", () => {
  it("shows the organization pricing table and a way back", () => {
    render(<PlansPage />);
    expect(
      screen.getByRole("heading", { name: "Simple, Transparent Pricing." }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("pricing")).toHaveTextContent("organization");
    expect(
      screen.getByRole("link", { name: /Back to Dashboard/ }),
    ).toHaveAttribute("href", "/");
    expect(screen.getByText("patrick@patmac.ca")).toBeInTheDocument();
  });
});

describe("McpPage", () => {
  it("explains how to connect the MCP server and what it can do", () => {
    render(<McpPage />);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Connect Clock Out to your AI assistant",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("https://clockout.patmac.ca/api/mcp"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 3, name: "Reads your data" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 3, name: "Makes changes" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Get weekly timecard")).toBeInTheDocument();
    expect(screen.getByText("Clock in")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Privacy Policy" }),
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", { name: "patrick@patmac.ca" }),
    ).toHaveAttribute("href", "mailto:patrick@patmac.ca");
  });

  it("is a public page with its own title and canonical", () => {
    expect(mcpMetadata).toMatchObject({
      title: "AI Connector",
      alternates: { canonical: "/mcp" },
    });
    expect(mcpMetadata.description).toBeTruthy();
  });
});

describe.each([
  ["PrivacyPage", PrivacyPage, "Privacy Policy"],
  ["TOSPage", TOSPage, "Terms of Service"],
])("%s", (_name, Page, title) => {
  it("renders the policy with a contact link", () => {
    render(<Page />);
    expect(
      screen.getByRole("heading", { level: 1, name: title }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).length).toBeGreaterThan(
      1,
    );
    expect(
      screen
        .getAllByRole("link")
        .some(
          (link) => link.getAttribute("href") === "mailto:patrick@patmac.ca",
        ),
    ).toBe(true);
  });
});
