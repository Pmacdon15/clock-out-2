"use server";

import { currentUser } from "@clerk/nextjs/server";
import * as Sentry from "@sentry/nextjs";

/**
 * Emails allowed to send a test error, from the comma-separated
 * PIPELINE_TEST_EMAILS env var. Each test error opens a GitHub issue,
 * so nobody else may send one.
 */
function allowedEmails() {
  return (process.env.PIPELINE_TEST_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Sends a fake error to Sentry to test the auto-fix pipeline
 * (docs/auto-fix-pipeline.md). Every call gets its own ID and Sentry
 * fingerprint, so it is a new Sentry issue and the "new issue" alert fires
 * again: Sentry → GitHub issue → (add the `claude` label) Claude → draft PR.
 */
export async function sendPipelineTestErrorAction() {
  const user = await currentUser();
  if (!user) {
    return { success: false as const, error: "Sign in first." };
  }
  // Only verified addresses count, so nobody can claim an allowed email.
  const allowed = allowedEmails();
  const permitted = user.emailAddresses.some(
    (address) =>
      address.verification?.status === "verified" &&
      allowed.includes(address.emailAddress.toLowerCase()),
  );
  if (!permitted) {
    return {
      success: false as const,
      error:
        "Your verified email isn't in PIPELINE_TEST_EMAILS. Add it in Vercel and redeploy.",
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
