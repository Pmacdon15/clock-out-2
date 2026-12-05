import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/pipeline-test-actions", () => ({
  sendPipelineTestErrorAction: m.send,
}));

import PipelineTestButton from "@/components/PipelineTestButton";

describe("PipelineTestButton", () => {
  it("sends a test error and shows its ID", async () => {
    m.send.mockResolvedValueOnce({ success: true, data: { id: "abc12345" } });
    render(<PipelineTestButton />);
    fireEvent.click(screen.getByRole("button", { name: "Send test error" }));
    expect(await screen.findByRole("status")).toHaveTextContent("abc12345");
    expect(m.send).toHaveBeenCalledOnce();
  });

  it("shows why it couldn't send", async () => {
    m.send.mockResolvedValueOnce({ success: false, error: "Sign in first." });
    render(<PipelineTestButton />);
    fireEvent.click(screen.getByRole("button", { name: "Send test error" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sign in first.",
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
