/*
 * Opens a GitHub issue for each new production error in this repo's Sentry
 * project and starts the Claude Code workflow on it. Run every hour, and 5
 * minutes after each Production deploy, by .github/workflows/sentry-poll.yml
 * through scripts/sentry-poll.ts.
 *
 * Sentry's free plan can't create GitHub issues itself, so GitHub asks
 * Sentry instead. Each repo only reads its own Sentry project, so every error
 * lands in the right repo.
 *
 * - New errors: unresolved, category error, environment production, first
 *   seen in the last 24 hours (so a late or missed run catches up).
 * - No duplicates: an error is skipped when an issue from the last 48 hours
 *   already names its short ID (e.g. CLOCK-OUT-8) or has its title.
 * - The issue gets the Sentry summary as its body, the `claude` and `bug`
 *   labels and an assignee. Issues opened with the workflow's token don't
 *   start other workflows, so this starts claude.yml directly for the issue.
 */
import {
  formatContext,
  type SentryEvent,
  type SentryFetch,
  type SentryIssue,
} from "./sentry-issue-context";
import type { GitHubFetch } from "./sentry-issue-status";

const QUERY = encodeURIComponent(
  "is:unresolved issue.category:error firstSeen:-24h",
);
const LOOKBACK_MS = 48 * 60 * 60 * 1000;
/** GitHub caps an issue title at 256 characters. */
const MAX_TITLE = 256;

export interface PollInput {
  fetchSentry: SentryFetch;
  fetchGitHub: GitHubFetch;
  org: string;
  project: string;
  /** owner/name */
  repo: string;
  /** The branch to run claude.yml from: the default branch. */
  ref: string;
  assignee: string;
  now: Date;
  /** The most issues to open in one run, so a burst of errors can't flood. */
  max?: number;
}

/** Whether an existing issue already covers this Sentry issue. */
export function isKnown(
  issue: SentryIssue,
  existing: { title: string; body?: string | null }[],
): boolean {
  const id = (issue.shortId ?? issue.id).replace(/[-]/g, "\\-");
  const named = new RegExp(`\\b${id}\\b`);
  return existing.some(
    (other) => other.title === issue.title || named.test(other.body ?? ""),
  );
}

const clipTitle = (title: string) =>
  title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;

/** Opens issues for new Sentry errors; returns a line per action. */
export async function pollSentry({
  fetchSentry,
  fetchGitHub,
  org,
  project,
  repo,
  ref,
  assignee,
  now,
  max = 5,
}: PollInput): Promise<string[]> {
  const issues = (await fetchSentry(
    `/projects/${org}/${project}/issues/?query=${QUERY}&environment=production&limit=25`,
  )) as SentryIssue[];
  if (!issues.length) return [`No new Sentry errors in ${org}/${project}.`];

  const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
  const existing = (await fetchGitHub(
    `/repos/${repo}/issues?state=all&since=${since}&per_page=100`,
  )) as { title: string; body?: string | null }[];
  // Sentry lists the newest first; open the oldest first.
  const fresh = issues.filter((issue) => !isKnown(issue, existing)).reverse();

  const lines: string[] = [];
  for (const issue of fresh.slice(0, max)) {
    const event = (await fetchSentry(
      `/organizations/${org}/issues/${issue.id}/events/latest/`,
    )) as SentryEvent;
    const created = (await fetchGitHub(`/repos/${repo}/issues`, {
      method: "POST",
      body: {
        title: clipTitle(issue.title),
        body: `${formatContext(issue, event)}\n---\n_Opened from Sentry by the sentry-poll workflow._\n`,
        labels: ["claude", "bug"],
        assignees: [assignee],
      },
    })) as { number: number };
    await fetchGitHub(
      `/repos/${repo}/actions/workflows/claude.yml/dispatches`,
      {
        method: "POST",
        body: { ref, inputs: { issue_number: String(created.number) } },
      },
    );
    lines.push(
      `Opened #${created.number} for ${issue.shortId ?? issue.id} and started Claude.`,
    );
  }
  const known = issues.length - fresh.length;
  if (known) lines.push(`${known} already had an issue.`);
  if (fresh.length > max) {
    lines.push(`${fresh.length - max} more wait for the next run.`);
  }
  return lines;
}
