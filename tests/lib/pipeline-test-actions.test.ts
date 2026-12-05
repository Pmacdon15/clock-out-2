// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  currentUser: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({ currentUser: m.currentUser }));

const user = (...emails: [string, string?][]) => ({
  emailAddresses: emails.map(([emailAddress, status = "verified"]) => ({
    emailAddress,
    verification: status === "none" ? null : { status },
  })),
});
vi.mock("@sentry/nextjs", () => ({
  captureException: m.captureException,
  flush: m.flush,
}));

import { sendPipelineTestErrorAction } from "@/lib/pipeline-test-actions";

describe("sendPipelineTestErrorAction", () => {
  it("refuses signed-out visitors", async () => {
    m.currentUser.mockResolvedValueOnce(null);
    await expect(sendPipelineTestErrorAction()).resolves.toEqual({
      success: false,
      error: "Sign in first.",
    });
    expect(m.captureException).not.toHaveBeenCalled();
  });

  it("refuses users whose email isn't listed", async () => {
    vi.stubEnv("PIPELINE_TEST_EMAILS", " a@example.com , ,b@example.com");
    m.currentUser.mockResolvedValueOnce(user(["c@example.com"]));
    await expect(sendPipelineTestErrorAction()).resolves.toEqual({
      success: false,
      error: expect.stringContaining("PIPELINE_TEST_EMAILS"),
    });
    expect(m.captureException).not.toHaveBeenCalled();
  });

  it("ignores a listed email that isn't verified", async () => {
    vi.stubEnv("PIPELINE_TEST_EMAILS", "a@example.com");
    m.currentUser.mockResolvedValueOnce(
      user(["a@example.com", "unverified"], ["A@example.com", "none"]),
    );
    const result = await sendPipelineTestErrorAction();
    expect(result.success).toBe(false);
  });

  it("refuses everyone when the env var isn't set", async () => {
    vi.stubEnv("PIPELINE_TEST_EMAILS", undefined);
    m.currentUser.mockResolvedValueOnce(user(["a@example.com"]));
    const result = await sendPipelineTestErrorAction();
    expect(result.success).toBe(false);
  });

  it("sends a new Sentry issue each time for a listed user", async () => {
    vi.stubEnv("PIPELINE_TEST_EMAILS", "a@example.com, b@example.com");
    m.currentUser.mockResolvedValue(
      user(["other@example.com"], ["B@Example.com"]),
    );
    m.flush.mockResolvedValue(true);

    const first = await sendPipelineTestErrorAction();
    const second = await sendPipelineTestErrorAction();
    if (!first.success || !second.success) throw new Error("expected success");
    expect(first.data.id).toMatch(/^[0-9a-f]{8}$/);
    expect(second.data.id).not.toBe(first.data.id);

    const [error, hint] = m.captureException.mock.calls[0] ?? [];
    expect((error as Error).message).toContain(
      `Pipeline test ${first.data.id}`,
    );
    expect((error as Error).message).toContain("docs/pipeline-test-log.md");
    expect(hint).toEqual({
      fingerprint: ["pipeline-test", first.data.id],
      tags: { pipeline_test: first.data.id },
    });
    expect(m.flush).toHaveBeenCalledWith(5000);
  });

  it("reports when Sentry doesn't confirm the send", async () => {
    vi.stubEnv("PIPELINE_TEST_EMAILS", "a@example.com");
    m.currentUser.mockResolvedValueOnce(user(["a@example.com"]));
    m.flush.mockResolvedValueOnce(false);
    await expect(sendPipelineTestErrorAction()).resolves.toEqual({
      success: false,
      error: expect.stringContaining("NEXT_PUBLIC_SENTRY_DSN"),
    });
  });
});
