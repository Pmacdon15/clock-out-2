import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/pipeline-test-actions", () => ({
  sendPipelineTestErrorAction: vi.fn(),
}));

import PipelineTestPage, { metadata } from "@/app/pipeline-test/page";

describe("PipelineTestPage", () => {
  it("explains the test and offers the button, hidden from search", () => {
    render(<PipelineTestPage />);
    expect(
      screen.getByRole("heading", { name: "Auto-fix pipeline test" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Send test error" }),
    ).toBeInTheDocument();
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
