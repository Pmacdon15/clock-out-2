"use server";

import { auth } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";

/**
 * Clerk user IDs allowed to send a test error, from the comma-separated
 * PIPELINE_TEST_USER_IDS env var. Each test error starts a Claude Code run,
 * so nobody else may send one.
 */
function allowedUserIds() {
  return (process.env.PIPELINE_TEST_USER_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * Sends a fake error to Sentry to test the auto-fix pipeline
 * (docs/auto-fix-pipeline.md). Every call gets its own ID and Sentry
 * fingerprint, so it is a new Sentry issue and the "new issue" alert fires
 * again: Sentry → Linear → GitHub → Claude → draft PR.
 */
export async function sendPipelineTestErrorAction() {
  const { userId } = await auth();
  if (!userId) {
    return { success: false as const, error: "Sign in first." };
  }
  if (!allowedUserIds().includes(userId)) {
    return {
      success: false as const,
      error: `Your user ID (${userId}) isn't in PIPELINE_TEST_USER_IDS. Add it in Vercel and redeploy.`,
    };
  }

  const id = crypto.randomUUID().slice(0, 8);
  Sentry.captureException(
    new Error(
      `Pipeline test ${id}: sent on purpose from /pipeline-test. To finish the test, add the line "- ${id}" to docs/pipeline-test-log.md.`,
    ),
    { fingerprint: ["pipeline-test", id], tags: { pipeline_test: id } },
  );
  // Serverless functions can stop once the response is sent; send it now.
  const sent = await Sentry.flush(5000);
  if (!sent) {
    return {
      success: false as const,
      error: "Sentry didn't confirm the error. Is NEXT_PUBLIC_SENTRY_DSN set?",
    };
  }
  return { success: true as const, data: { id } };
}
