import { describe, expect, it, vi } from "vitest";
import {
  type ClosedGitHubIssue,
  findClosedIssue,
  regressedSinceClosed,
  resolveClosedIssues,
  type SentryIssue,
} from "@/lib/ci/sentry-cleanup";
import type { SentryFetch } from "@/lib/ci/sentry-issue-context";
import type { GitHubFetch } from "@/lib/ci/sentry-issue-status";

const ORG = "pat-mac";
const PROJECT = "clock-out";
const REPO = "Pmacdon15/clock-out-2";
const NOW = new Date("2026-12-13T23:00:00Z");
const LIST = `/projects/${ORG}/${PROJECT}/issues/?query=is%3Aunresolved%20issue.category%3Aerror&limit=100`;
const CLOSED = `/repos/${REPO}/issues?state=closed&since=2026-11-13T23:00:00.000Z&per_page=100`;

const issue = (id: string, over: Partial<SentryIssue> = {}): SentryIssue => ({
  id,
  shortId: `CLOCK-OUT-${id}`,
  title: `Error ${id}`,
  substatus: "new",
  lastSeen: "2026-12-13T20:00:00Z",
  ...over,
});

const gh = (
  number: number,
  over: Partial<ClosedGitHubIssue> = {},
): ClosedGitHubIssue => ({
  number,
  title: `Issue ${number}`,
  body: "",
  html_url: `https://github.com/${REPO}/issues/${number}`,
  closed_at: "2026-12-13T21:00:00Z",
  ...over,
});

describe("findClosedIssue", () => {
  it("matches the short ID as a whole word, a Sentry link, or the title", () => {
    const one = issue("1");
    expect(findClosedIssue(one, [gh(5, { body: "CLOCK-OUT-1" })])).toEqual(
      gh(5, { body: "CLOCK-OUT-1" }),
    );
    expect(findClosedIssue(one, [gh(5, { body: "CLOCK-OUT-12" })])).toBe(null);
    expect(
      findClosedIssue(one, [
        gh(6, { body: "https://pat-mac.sentry.io/issues/1/" }),
      ])?.number,
    ).toBe(6);
    expect(findClosedIssue(one, [gh(7, { title: "Error 1" })])?.number).toBe(7);
    expect(findClosedIssue(one, [gh(8)])).toBe(null);
  });
});

describe("findClosedIssue without a short ID", () => {
  it("matches a Sentry link and skips issues with no body", () => {
    const bare = issue("42", { shortId: undefined });
    expect(
      findClosedIssue(bare, [
        gh(3, { body: null }),
        gh(4, { body: "https://pat-mac.sentry.io/issues/42/" }),
      ])?.number,
    ).toBe(4);
  });
});

describe("regressedSinceClosed", () => {
  it("is true only for a regression seen after the close", () => {
    const late = { lastSeen: "2026-12-13T22:00:00Z" };
    expect(
      regressedSinceClosed(
        issue("1", { ...late, substatus: "regressed" }),
        "2026-12-13T21:00:00Z",
      ),
    ).toBe(true);
    expect(regressedSinceClosed(issue("1", late), "2026-12-13T21:00:00Z")).toBe(
      false,
    );
    expect(
      regressedSinceClosed(
        issue("1", { substatus: "regressed" }),
        "2026-12-13T21:00:00Z",
      ),
    ).toBe(false);
  });
});

describe("regressedSinceClosed without times", () => {
  it("is false when either time is missing", () => {
    const regressed = issue("1", { substatus: "regressed" });
    expect(regressedSinceClosed(regressed, null)).toBe(false);
    expect(
      regressedSinceClosed(
        { ...regressed, lastSeen: undefined },
        "2026-12-13T21:00:00Z",
      ),
    ).toBe(false);
  });
});

describe("resolveClosedIssues", () => {
  const setup = (issues: SentryIssue[], closed: ClosedGitHubIssue[]) => {
    const writes: [string, unknown][] = [];
    const fetchSentry: SentryFetch = vi.fn(async (path, write) => {
      if (write) {
        writes.push([path, write]);
        return {};
      }
      if (path === LIST) return issues;
      throw new Error(`unexpected Sentry path ${path}`);
    });
    const fetchGitHub: GitHubFetch = vi.fn(async (path) => {
      if (path === CLOSED) return closed;
      throw new Error(`unexpected GitHub path ${path}`);
    });
    const run = (max?: number) =>
      resolveClosedIssues({
        fetchSentry,
        fetchGitHub,
        org: ORG,
        project: PROJECT,
        repo: REPO,
        now: NOW,
        max,
      });
    return { run, writes, fetchGitHub };
  };

  it("stops early when Sentry has nothing unresolved", async () => {
    const { run, fetchGitHub } = setup([], []);
    expect(await run()).toEqual(["No unresolved Sentry issues to clean up."]);
    expect(fetchGitHub).not.toHaveBeenCalled();
  });

  it("resolves an issue whose GitHub issue is closed, with a note", async () => {
    const { run, writes } = setup(
      [issue("1"), issue("2")],
      [gh(9, { body: "Sentry CLOCK-OUT-1" })],
    );
    expect(await run()).toEqual([
      "Resolved CLOCK-OUT-1: GitHub issue #9 is closed.",
    ]);
    expect(writes).toEqual([
      [
        `/organizations/${ORG}/issues/1/`,
        {
          method: "PUT",
          body: { status: "resolved", statusDetails: {} },
        },
      ],
      [
        `/organizations/${ORG}/issues/1/comments/`,
        {
          method: "POST",
          body: {
            text: expect.stringContaining(
              `#9 is closed: https://github.com/${REPO}/issues/9`,
            ),
          },
        },
      ],
    ]);
  });

  it("resolves a same-title twin that fired after the close but never regressed", async () => {
    const { run, writes } = setup(
      [
        issue("1", {
          title: "TypeError: x",
          lastSeen: "2026-12-13T22:41:47Z",
        }),
      ],
      [gh(69, { title: "TypeError: x", body: "CLOCK-OUT-2" })],
    );
    expect(await run()).toEqual([
      "Resolved CLOCK-OUT-1: GitHub issue #69 is closed.",
    ]);
    expect(writes).toHaveLength(2);
  });

  it("leaves a regression seen after the close alone", async () => {
    const { run, writes } = setup(
      [
        issue("1", {
          substatus: "regressed",
          lastSeen: "2026-12-13T22:00:00Z",
        }),
      ],
      [gh(9, { body: "CLOCK-OUT-1" })],
    );
    expect(await run()).toEqual([
      "Left CLOCK-OUT-1 unresolved: it regressed after #9 was closed.",
    ]);
    expect(writes).toEqual([]);
  });

  it("ignores pull requests and says when nothing matches", async () => {
    const { run, writes } = setup(
      [issue("1")],
      [gh(9, { body: "CLOCK-OUT-1", pull_request: {} }), gh(10)],
    );
    expect(await run()).toEqual([
      "No Sentry issues with a closed GitHub issue.",
    ]);
    expect(writes).toEqual([]);
  });

  it("stops when there are no closed GitHub issues", async () => {
    const { run, writes } = setup([issue("1")], [gh(9, { pull_request: {} })]);
    expect(await run()).toEqual(["No closed GitHub issues to match."]);
    expect(writes).toEqual([]);
  });

  it("names an issue by its numeric ID when it has no short ID", async () => {
    const { run } = setup(
      [issue("42", { shortId: undefined })],
      [gh(9, { body: "https://pat-mac.sentry.io/issues/42/" })],
    );
    expect(await run()).toEqual(["Resolved 42: GitHub issue #9 is closed."]);
  });

  it("resolves at most max a run", async () => {
    const { run, writes } = setup(
      [issue("1"), issue("2")],
      [gh(9, { body: "CLOCK-OUT-1 CLOCK-OUT-2" })],
    );
    expect(await run(1)).toEqual([
      "Resolved CLOCK-OUT-1: GitHub issue #9 is closed.",
      "More to resolve; the next run continues.",
    ]);
    expect(writes).toHaveLength(2);
  });
});
