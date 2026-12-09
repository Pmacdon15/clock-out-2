/*
 * Updates the Sentry issue behind a GitHub issue after the auto-fix pipeline
 * acted on it: a note linking Claude's pull request or comment, archived when
 * Claude found no code bug, resolved when the fix is merged. The logic is in
 * src/lib/ci/sentry-issue-status.ts.
 *
 *   bun scripts/sentry-issue-status.ts
 *
 * Reads ISSUE_NUMBER, GITHUB_REPOSITORY and GH_TOKEN (the workflow's token),
 * MERGED_PR_URL when Claude's pull request was merged, and SENTRY_WRITE_TOKEN:
 * a Sentry token with Read & Write on Issue & Event. SENTRY_ORG and
 * SENTRY_PROJECT default to this app's. Without SENTRY_WRITE_TOKEN it says so
 * and exits 0.
 */
import { createSentryFetch } from "../src/lib/ci/sentry-issue-context";
import {
  createGitHubFetch,
  updateSentryStatus,
} from "../src/lib/ci/sentry-issue-status";

const token = process.env.SENTRY_WRITE_TOKEN;
if (!token) {
  console.log("No SENTRY_WRITE_TOKEN secret, so Sentry is not updated.");
  process.exit(0);
}

const issueNumber = Number(process.env.ISSUE_NUMBER);
const repo = process.env.GITHUB_REPOSITORY ?? "";
if (!Number.isInteger(issueNumber) || issueNumber <= 0 || !repo) {
  console.error("Set ISSUE_NUMBER and GITHUB_REPOSITORY.");
  process.exit(1);
}

const org = process.env.SENTRY_ORG || "pat-mac";
console.log(
  await updateSentryStatus({
    fetchSentry: createSentryFetch(token, org),
    fetchGitHub: createGitHubFetch(process.env.GH_TOKEN ?? ""),
    org,
    project: process.env.SENTRY_PROJECT || "clock-out",
    repo,
    issueNumber,
    mergedPullUrl: process.env.MERGED_PR_URL || undefined,
  }),
);
