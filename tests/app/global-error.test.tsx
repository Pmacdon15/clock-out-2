import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);

import GlobalError from "@/app/global-error";

describe("GlobalError", () => {
  it("reports the error to Sentry and lets the user retry", () => {
    const error = new Error("root layout failed");
    const reset = vi.fn();
    // React warns about rendering <html> inside the test's <div>.
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<GlobalError error={error} reset={reset} />);

    expect(sentry.captureException).toHaveBeenCalledWith(error);
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledOnce();
  });
});
