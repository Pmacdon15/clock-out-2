import { describe, expect, it, vi } from "vitest";
import type { SentryFetch } from "@/lib/ci/sentry-issue-context";
import {
  createGitHubFetch,
  type GitHubFetch,
  type GitHubIssue,
  outcomeAfterClaude,
  sentryUpdate,
  updateSentryStatus,
} from "@/lib/ci/sentry-issue-status";

const ORG = "pat-mac";
const PROJECT = "clock-out";
const REPO = "Pmacdon15/clock-out";
const ISSUES = `/projects/${ORG}/${PROJECT}/issues/?query=lastSeen:-90d&limit=100`;
const PULLS = `/repos/${REPO}/pulls?state=all&head=Pmacdon15:claude/issue-7`;

const issue = (over: Partial<GitHubIssue> = {}): GitHubIssue => ({
  number: 7,
  title: "Error: boom",
  body: null,
  state: "open",
  state_reason: null,
  html_url: "https://github.com/Pmacdon15/clock-out/issues/7",
  ...over,
});

describe("outcomeAfterClaude", () => {
  it("sees a pull request first", () => {
    expect(
      outcomeAfterClaude(issue({ state: "closed" }), [{ html_url: "pr" }]),
    ).toEqual({ kind: "pull-request", url: "pr" });
  });

  it('reads "closed as not planned" as not a bug', () => {
    expect(
      outcomeAfterClaude(
        issue({ state: "closed", state_reason: "not_planned" }),
        [],
      ),
    ).toEqual({ kind: "not-a-bug" });
  });

  it("reads anything else as no fix", () => {
    expect(outcomeAfterClaude(issue(), [])).toEqual({ kind: "no-fix" });
    expect(
      outcomeAfterClaude(
        issue({ state: "closed", state_reason: "completed" }),
        [],
      ),
    ).toEqual({ kind: "no-fix" });
  });
});

describe("sentryUpdate", () => {
  const link =
    "GitHub issue #7: https://github.com/Pmacdon15/clock-out/issues/7";

  it("only adds a note for a pull request or no fix", () => {
    expect(sentryUpdate({ kind: "pull-request", url: "pr" }, issue())).toEqual({
      note: `Claude opened a pull request for this: pr (${link}).`,
    });
    expect(sentryUpdate({ kind: "no-fix" }, issue())).toEqual({
      note: `Claude looked into this but didn't open a pull request. Its notes are on ${link}.`,
    });
  });

  it("resolves when not a bug and when merged", () => {
    expect(sentryUpdate({ kind: "not-a-bug" }, issue()).status).toEqual({
      status: "resolved",
      statusDetails: {},
    });
    expect(sentryUpdate({ kind: "merged", url: "pr" }, issue())).toEqual({
      status: { status: "resolved", statusDetails: {} },
      note: "Fixed by pr, now merged. Resolved; Sentry reopens it if the error comes back.",
    });
  });
});

describe("updateSentryStatus", () => {
  const github = (routes: Record<string, unknown>): GitHubFetch =>
    vi.fn(async (path: string) => {
      if (path in routes) return routes[path];
      throw new Error(`unexpected GitHub path ${path}`);
    });
  const sentry = (issues: unknown[]) => {
    const writes: unknown[] = [];
    const fetchSentry: SentryFetch = vi.fn(async (path, write) => {
      if (write) {
        writes.push([path, write]);
        return {};
      }
      if (path === ISSUES) return issues;
      throw new Error(`unexpected Sentry path ${path}`);
    });
    return { fetchSentry, writes };
  };
  const base = { org: ORG, project: PROJECT, repo: REPO, issueNumber: 7 };

  it("notes a pull request on the matching Sentry issue", async () => {
    const { fetchSentry, writes } = sentry([
      { id: "42", shortId: "CLOCK-OUT-5", title: "Error: boom" },
    ]);
    const result = await updateSentryStatus({
      ...base,
      fetchSentry,
      fetchGitHub: github({
        [`/repos/${REPO}/issues/7`]: issue(),
        [PULLS]: [{ html_url: "pr" }],
      }),
    });
    expect(result).toBe("Sentry CLOCK-OUT-5: pull-request, note added.");
    expect(writes).toEqual([
      [
        `/organizations/${ORG}/issues/42/comments/`,
        {
          method: "POST",
          body: {
            text: expect.stringContaining("opened a pull request"),
          },
        },
      ],
    ]);
  });

  it("resolves on merge without looking up pull requests", async () => {
    const { fetchSentry, writes } = sentry([
      { id: "42", title: "Error: boom" },
    ]);
    const result = await updateSentryStatus({
      ...base,
      fetchSentry,
      fetchGitHub: github({
        [`/repos/${REPO}/issues/7`]: issue({ body: "details" }),
      }),
      mergedPullUrl: "pr",
    });
    expect(result).toBe("Sentry 42: merged, status resolved, note added.");
    expect(writes[0]).toEqual([
      `/organizations/${ORG}/issues/42/`,
      { method: "PUT", body: { status: "resolved", statusDetails: {} } },
    ]);
    expect(writes).toHaveLength(2);
  });

  it("changes nothing when no Sentry issue matches", async () => {
    const { fetchSentry, writes } = sentry([]);
    const result = await updateSentryStatus({
      ...base,
      fetchSentry,
      fetchGitHub: github({
        [`/repos/${REPO}/issues/7`]: issue(),
        [PULLS]: [],
      }),
    });
    expect(result).toBe(
      `No Sentry issue in ${ORG}/${PROJECT} matches GitHub issue #7; nothing updated.`,
    );
    expect(writes).toEqual([]);
  });
});

describe("createGitHubFetch", () => {
  it("GETs the GitHub API with the token", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"a":1}'));
    expect(await createGitHubFetch("tok", fetchImpl)("/x")).toEqual({
      a: 1,
    });
    expect(fetchImpl).toHaveBeenCalledWith("https://api.github.com/x", {
      headers: {
        Authorization: "Bearer tok",
        Accept: "application/vnd.github+json",
      },
    });
  });

  it("sends a write as JSON and reads an empty reply as null", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    expect(
      await createGitHubFetch("tok", fetchImpl)("/x", {
        method: "POST",
        body: { a: 1 },
      }),
    ).toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith("https://api.github.com/x", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok",
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: '{"a":1}',
    });
  });

  it("throws on an error status", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 404 }));
    await expect(createGitHubFetch("tok", fetchImpl)("/x")).rejects.toThrow(
      "HTTP 404 from GitHub for /x",
    );
  });

  it("uses the global fetch by default", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[]")),
    );
    try {
      expect(await createGitHubFetch("tok")("/y")).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
