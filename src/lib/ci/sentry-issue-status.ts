/*
 * Updates the Sentry issue behind a GitHub issue once the auto-fix pipeline
 * has acted on it (.github/workflows/claude.yml and sentry-resolve.yml):
 *
 * - Claude opened a pull request: a note on the Sentry issue links it.
 * - Claude closed the GitHub issue as "not planned" (not a code bug): the
 *   Sentry issue is resolved, with a note.
 * - Claude left the issue open without a pull request: a note links it.
 * - The pull request was merged: the Sentry issue is resolved, with a note.
 *   Sentry reopens it as a regression if the error comes back.
 *
 * This runs in its own job on a fresh checkout, never where Claude ran, so
 * Claude can't change the code that holds the Sentry write token. Run by
 * scripts/sentry-issue-status.ts.
 */
import {
  findSentryIssue,
  type SentryFetch,
  type SentryWrite,
} from "./sentry-issue-context";

/**
 * Calls a GitHub REST API path and returns the parsed JSON (null for an empty
 * reply): a GET, or the write given.
 */
export type GitHubFetch = (
  path: string,
  write?: SentryWrite,
) => Promise<unknown>;

export interface GitHubIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  state_reason?: string | null;
  html_url: string;
}

export type Outcome =
  | { kind: "pull-request"; url: string }
  | { kind: "not-a-bug" }
  | { kind: "no-fix" }
  | { kind: "merged"; url: string };

/** What Claude did, from the issue's state and the PRs from its branch. */
export function outcomeAfterClaude(
  issue: GitHubIssue,
  pulls: { html_url: string }[],
): Outcome {
  if (pulls.length) return { kind: "pull-request", url: pulls[0].html_url };
  if (issue.state === "closed" && issue.state_reason === "not_planned") {
    return { kind: "not-a-bug" };
  }
  return { kind: "no-fix" };
}

export interface SentryUpdate {
  /** The body for PUT /organizations/<org>/issues/<id>/, if the status changes. */
  status?: Record<string, unknown>;
  note: string;
}

/** The status change and note for an outcome. */
export function sentryUpdate(
  outcome: Outcome,
  issue: GitHubIssue,
): SentryUpdate {
  const link = `GitHub issue #${issue.number}: ${issue.html_url}`;
  switch (outcome.kind) {
    case "pull-request":
      return {
        note: `Claude opened a pull request for this: ${outcome.url} (${link}).`,
      };
    case "not-a-bug":
      return {
        status: { status: "resolved", statusDetails: {} },
        note: `Claude found nothing to fix in the code and closed ${link}. Resolved; Sentry reopens it if the error comes back.`,
      };
    case "no-fix":
      return {
        note: `Claude looked into this but didn't open a pull request. Its notes are on ${link}.`,
      };
    case "merged":
      return {
        status: { status: "resolved", statusDetails: {} },
        note: `Fixed by ${outcome.url}, now merged. Resolved; Sentry reopens it if the error comes back.`,
      };
  }
}

export interface StatusInput {
  fetchSentry: SentryFetch;
  fetchGitHub: GitHubFetch;
  org: string;
  project: string;
  /** owner/name */
  repo: string;
  issueNumber: number;
  /** Set when Claude's pull request was merged. */
  mergedPullUrl?: string;
}

/** Updates the Sentry issue and returns a line saying what changed. */
export async function updateSentryStatus({
  fetchSentry,
  fetchGitHub,
  org,
  project,
  repo,
  issueNumber,
  mergedPullUrl,
}: StatusInput): Promise<string> {
  const issue = (await fetchGitHub(
    `/repos/${repo}/issues/${issueNumber}`,
  )) as GitHubIssue;
  const outcome: Outcome = mergedPullUrl
    ? { kind: "merged", url: mergedPullUrl }
    : outcomeAfterClaude(
        issue,
        (await fetchGitHub(
          `/repos/${repo}/pulls?state=all&head=${repo.split("/")[0]}:claude/issue-${issueNumber}`,
        )) as { html_url: string }[],
      );
  const sentryIssue = await findSentryIssue(
    fetchSentry,
    org,
    project,
    issue.title,
    issue.body ?? "",
  );
  if (!sentryIssue) {
    return `No Sentry issue in ${org}/${project} matches GitHub issue #${issueNumber}; nothing updated.`;
  }
  const update = sentryUpdate(outcome, issue);
  const path = `/organizations/${org}/issues/${sentryIssue.id}/`;
  if (update.status) {
    await fetchSentry(path, { method: "PUT", body: update.status });
  }
  await fetchSentry(`${path}comments/`, {
    method: "POST",
    body: { text: update.note },
  });
  const status = update.status ? `, status ${update.status.status}` : "";
  return `Sentry ${sentryIssue.shortId ?? sentryIssue.id}: ${outcome.kind}${status}, note added.`;
}

/** A GitHubFetch for api.github.com with a token. */
export function createGitHubFetch(
  token: string,
  fetchImpl: typeof fetch = fetch,
): GitHubFetch {
  return async (path, write) => {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
    };
    const response = await fetchImpl(
      `https://api.github.com${path}`,
      write
        ? {
            method: write.method,
            headers: {
              ...headers,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(write.body),
          }
        : { headers },
    );
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from GitHub for ${path}`);
    }
    // Starting a workflow answers 204 with no body.
    return response.status === 204 ? null : response.json();
  };
}
