/*
 * Opens a GitHub issue for each new production error in this repo's Sentry
 * project and starts Claude on it, then cleans up: resolves Sentry issues
 * whose GitHub issue is already closed. Run every hour, and 5 minutes after
 * each Production deploy, by .github/workflows/sentry-poll.yml. The logic is in src/lib/ci/sentry-poll.ts
 * and src/lib/ci/sentry-cleanup.ts.
 *
 *   bun scripts/sentry-poll.ts
 *
 * Reads SENTRY_READ_TOKEN (polling), SENTRY_WRITE_TOKEN (cleanup), GH_TOKEN
 * (the workflow's token), GITHUB_REPOSITORY and GITHUB_REF_NAME (the branch to
 * run claude.yml from). SENTRY_ORG and SENTRY_PROJECT default to this app's.
 * Each step without its token says so and is skipped.
 */
import { resolveClosedIssues } from "../src/lib/ci/sentry-cleanup";
import { createSentryFetch } from "../src/lib/ci/sentry-issue-context";
import { createGitHubFetch } from "../src/lib/ci/sentry-issue-status";
import { pollSentry } from "../src/lib/ci/sentry-poll";

const repo = process.env.GITHUB_REPOSITORY;
const ref = process.env.GITHUB_REF_NAME;
if (!repo || !ref) {
  console.error("Set GITHUB_REPOSITORY and GITHUB_REF_NAME.");
  process.exit(1);
}

const org = process.env.SENTRY_ORG || "pat-mac";
const project = process.env.SENTRY_PROJECT || "clock-out";
const fetchGitHub = createGitHubFetch(process.env.GH_TOKEN ?? "");
const now = new Date();

const readToken = process.env.SENTRY_READ_TOKEN;
if (readToken) {
  const lines = await pollSentry({
    fetchSentry: createSentryFetch(readToken, org),
    fetchGitHub,
    org,
    project,
    repo,
    ref,
    assignee: "Pmacdon15",
    now,
  });
  for (const line of lines) console.log(line);
} else {
  console.log("No SENTRY_READ_TOKEN secret, so Sentry is not checked.");
}

const writeToken = process.env.SENTRY_WRITE_TOKEN;
if (writeToken) {
  const lines = await resolveClosedIssues({
    fetchSentry: createSentryFetch(writeToken, org),
    fetchGitHub,
    org,
    project,
    repo,
    now,
  });
  for (const line of lines) console.log(`Cleanup: ${line}`);
} else {
  console.log("No SENTRY_WRITE_TOKEN secret, so the cleanup is skipped.");
}
