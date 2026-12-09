/*
 * Opens a GitHub issue for each new production error in this repo's Sentry
 * project and starts Claude on it. Run every ~10 minutes by
 * .github/workflows/sentry-poll.yml. The logic is in src/lib/ci/sentry-poll.ts.
 *
 *   bun scripts/sentry-poll.ts
 *
 * Reads SENTRY_READ_TOKEN, GH_TOKEN (the workflow's token), GITHUB_REPOSITORY
 * and GITHUB_REF_NAME (the branch to run claude.yml from). SENTRY_ORG and
 * SENTRY_PROJECT default to this app's. Without SENTRY_READ_TOKEN it says so
 * and exits 0.
 */
import { createSentryFetch } from "../src/lib/ci/sentry-issue-context";
import { createGitHubFetch } from "../src/lib/ci/sentry-issue-status";
import { pollSentry } from "../src/lib/ci/sentry-poll";

const token = process.env.SENTRY_READ_TOKEN;
if (!token) {
  console.log("No SENTRY_READ_TOKEN secret, so Sentry is not checked.");
  process.exit(0);
}
const repo = process.env.GITHUB_REPOSITORY;
const ref = process.env.GITHUB_REF_NAME;
if (!repo || !ref) {
  console.error("Set GITHUB_REPOSITORY and GITHUB_REF_NAME.");
  process.exit(1);
}

const org = process.env.SENTRY_ORG || "pat-mac";
const lines = await pollSentry({
  fetchSentry: createSentryFetch(token, org),
  fetchGitHub: createGitHubFetch(process.env.GH_TOKEN ?? ""),
  org,
  project: process.env.SENTRY_PROJECT || "clock-out",
  repo,
  ref,
  assignee: "Pmacdon15",
  now: new Date(),
});
for (const line of lines) console.log(line);
