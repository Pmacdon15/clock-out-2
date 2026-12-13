/*
 * Cleanup run by the Sentry poll (.github/workflows/sentry-poll.yml): resolves
 * any Sentry issue that is still unresolved although the GitHub issue for it
 * is closed. sentry-resolve.yml and claude.yml normally resolve it when the
 * fix merges or Claude closes the issue; this catches the ones they missed
 * (an issue closed by hand, a fix merged from another branch, a failed run).
 *
 * - Match: the GitHub issue names the Sentry short ID (e.g. CLOCK-OUT-8)
 *   or links the Sentry issue, or has exactly its title. Pull requests are
 *   ignored.
 * - Regressions are left alone: if Sentry marks the issue as regressed (it
 *   was resolved and came back) and saw it after the GitHub issue was closed,
 *   it stays unresolved, so a recurring error isn't resolved over and over.
 *   An issue that was never resolved is resolved even if it fired after the
 *   close (e.g. a second Sentry issue with the same title as the closed one).
 * - Each resolved issue gets a note linking the closed GitHub issue. Sentry
 *   reopens it as a regression if the error comes back.
 */
import type {
  SentryIssue as BaseSentryIssue,
  SentryFetch,
} from "./sentry-issue-context";
import type { GitHubFetch } from "./sentry-issue-status";

/** Sentry's list also says why an issue is unresolved (new, regressed, ...). */
export type SentryIssue = BaseSentryIssue & { substatus?: string | null };

const QUERY = encodeURIComponent("is:unresolved issue.category:error");
/** How far back to look at closed GitHub issues (by last update). */
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

export interface ClosedGitHubIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  closed_at?: string | null;
  pull_request?: unknown;
}

export interface CleanupInput {
  fetchSentry: SentryFetch;
  fetchGitHub: GitHubFetch;
  org: string;
  project: string;
  /** owner/name */
  repo: string;
  now: Date;
  /** The most Sentry issues to resolve in one run. */
  max?: number;
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

/** The closed GitHub issue for this Sentry issue, if any. */
export function findClosedIssue(
  issue: SentryIssue,
  closed: ClosedGitHubIssue[],
): ClosedGitHubIssue | null {
  const short = issue.shortId
    ? new RegExp(`\\b${escapeRegExp(issue.shortId)}\\b`)
    : null;
  const link = new RegExp(`issues/${escapeRegExp(issue.id)}\\b`);
  return (
    closed.find((other) => {
      const body = other.body ?? "";
      return (
        (short?.test(body) ?? false) ||
        link.test(body) ||
        other.title === issue.title
      );
    }) ?? null
  );
}

/** Whether the error came back (regressed) after the GitHub issue closed. */
export function regressedSinceClosed(
  issue: SentryIssue,
  closedAt?: string | null,
): boolean {
  if (issue.substatus !== "regressed") return false;
  if (!issue.lastSeen || !closedAt) return false;
  return new Date(issue.lastSeen).getTime() > new Date(closedAt).getTime();
}

/** Resolves Sentry issues whose GitHub issue is closed; a line per action. */
export async function resolveClosedIssues({
  fetchSentry,
  fetchGitHub,
  org,
  project,
  repo,
  now,
  max = 25,
}: CleanupInput): Promise<string[]> {
  const issues = (await fetchSentry(
    `/projects/${org}/${project}/issues/?query=${QUERY}&limit=100`,
  )) as SentryIssue[];
  if (!issues.length) return [`No unresolved Sentry issues to clean up.`];

  const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
  const closed = (
    (await fetchGitHub(
      `/repos/${repo}/issues?state=closed&since=${since}&per_page=100`,
    )) as ClosedGitHubIssue[]
  ).filter((item) => !item.pull_request);
  if (!closed.length) return [`No closed GitHub issues to match.`];

  const lines: string[] = [];
  let resolved = 0;
  for (const issue of issues) {
    const match = findClosedIssue(issue, closed);
    if (!match) continue;
    const name = issue.shortId ?? issue.id;
    if (regressedSinceClosed(issue, match.closed_at)) {
      lines.push(
        `Left ${name} unresolved: it regressed after #${match.number} was closed.`,
      );
      continue;
    }
    if (resolved >= max) {
      lines.push(`More to resolve; the next run continues.`);
      break;
    }
    const path = `/organizations/${org}/issues/${issue.id}/`;
    await fetchSentry(path, {
      method: "PUT",
      body: { status: "resolved", statusDetails: {} },
    });
    await fetchSentry(`${path}comments/`, {
      method: "POST",
      body: {
        text: `GitHub issue #${match.number} is closed: ${match.html_url}. Resolved by the sentry-poll cleanup; Sentry reopens it if the error comes back.`,
      },
    });
    resolved++;
    lines.push(`Resolved ${name}: GitHub issue #${match.number} is closed.`);
  }
  if (!lines.length) lines.push(`No Sentry issues with a closed GitHub issue.`);
  return lines;
}
