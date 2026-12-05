// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: m.auth }));
vi.mock("@sentry/nextjs", () => ({
  captureException: m.captureException,
  flush: m.flush,
}));

import { sendPipelineTestErrorAction } from "@/lib/pipeline-test-actions";

describe("sendPipelineTestErrorAction", () => {
  it("refuses signed-out visitors", async () => {
    m.auth.mockResolvedValueOnce({ userId: null });
    await expect(sendPipelineTestErrorAction()).resolves.toEqual({
      success: false,
      error: "Sign in first.",
    });
    expect(m.captureException).not.toHaveBeenCalled();
  });

  it("refuses users who aren't listed, and says their ID", async () => {
    vi.stubEnv("PIPELINE_TEST_USER_IDS", " user_a , ,user_b");
    m.auth.mockResolvedValueOnce({ userId: "user_c" });
    const result = await sendPipelineTestErrorAction();
    expect(result).toEqual({
      success: false,
      error: expect.stringContaining("user_c"),
    });
    expect(m.captureException).not.toHaveBeenCalled();
  });

  it("refuses everyone when the env var isn't set", async () => {
    vi.stubEnv("PIPELINE_TEST_USER_IDS", undefined);
    m.auth.mockResolvedValueOnce({ userId: "user_a" });
    const result = await sendPipelineTestErrorAction();
    expect(result.success).toBe(false);
  });

  it("sends a new Sentry issue each time for a listed user", async () => {
    vi.stubEnv("PIPELINE_TEST_USER_IDS", "user_a, user_b");
    m.auth.mockResolvedValue({ userId: "user_b" });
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
    vi.stubEnv("PIPELINE_TEST_USER_IDS", "user_a");
    m.auth.mockResolvedValueOnce({ userId: "user_a" });
    m.flush.mockResolvedValueOnce(false);
    await expect(sendPipelineTestErrorAction()).resolves.toEqual({
      success: false,
      error: expect.stringContaining("NEXT_PUBLIC_SENTRY_DSN"),
    });
  });
});
