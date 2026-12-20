import { describe, expect, it, vi } from "vitest";
import type { SentryFetch, SentryIssue } from "@/lib/ci/sentry-issue-context";
import type { GitHubFetch } from "@/lib/ci/sentry-issue-status";
import { isKnown, pollSentry } from "@/lib/ci/sentry-poll";

const ORG = "pat-mac";
const PROJECT = "clock-out";
const REPO = "Pmacdon15/clock-out";
const NOW = new Date("2026-12-09T12:00:00Z");
const LIST = `/projects/${ORG}/${PROJECT}/issues/?query=is%3Aunresolved%20issue.category%3Aerror%20firstSeen%3A-24h&environment=production&limit=25`;
const EXISTING = `/repos/${REPO}/issues?state=all&since=2026-12-07T12:00:00.000Z&per_page=100`;

const issue = (id: string, over: Partial<SentryIssue> = {}): SentryIssue => ({
  id,
  shortId: `CLOCK-OUT-${id}`,
  title: `Error ${id}`,
  ...over,
});

describe("isKnown", () => {
  it("matches the short ID in a body as a whole word, or the title", () => {
    const one = issue("1");
    expect(
      isKnown(one, [{ title: "x", body: "# Sentry CLOCK-OUT-1: y" }]),
    ).toBe(true);
    expect(isKnown(one, [{ title: "x", body: "CLOCK-OUT-12" }])).toBe(false);
    expect(isKnown(one, [{ title: "Error 1", body: null }])).toBe(true);
    expect(isKnown(one, [{ title: "x" }])).toBe(false);
  });

  it("uses the numeric ID when there is no short ID", () => {
    expect(
      isKnown(issue("77", { shortId: undefined }), [
        { title: "x", body: "issues/77/" },
      ]),
    ).toBe(true);
  });
});

describe("pollSentry", () => {
  const setup = (
    issues: SentryIssue[],
    existing: { title: string; body?: string | null }[] = [],
  ) => {
    const writes: [string, unknown][] = [];
    let next = 100;
    const fetchSentry: SentryFetch = vi.fn(async (path: string) => {
      if (path === LIST) return issues;
      if (path.endsWith("/events/latest/")) return {};
      throw new Error(`unexpected Sentry path ${path}`);
    });
    const fetchGitHub: GitHubFetch = vi.fn(async (path, write) => {
      if (write) {
        writes.push([path, write]);
        return path.endsWith("/issues") ? { number: next++ } : null;
      }
      if (path === EXISTING) return existing;
      throw new Error(`unexpected GitHub path ${path}`);
    });
    const run = (max?: number) =>
      pollSentry({
        fetchSentry,
        fetchGitHub,
        org: ORG,
        project: PROJECT,
        repo: REPO,
        assignee: "Pmacdon15",
        now: NOW,
        max,
      });
    return { run, writes, fetchGitHub };
  };

  it("says so when there are no new errors", async () => {
    const { run, fetchGitHub } = setup([]);
    expect(await run()).toEqual([`No new Sentry errors in ${ORG}/${PROJECT}.`]);
    expect(fetchGitHub).not.toHaveBeenCalled();
  });

  it("opens an issue for each new error, oldest first, without starting Claude", async () => {
    const { run, writes } = setup(
      [issue("3"), issue("2"), issue("1")],
      [{ title: "Error 2", body: null }],
    );
    expect(await run()).toEqual([
      "Opened #100 for CLOCK-OUT-1. Add the claude label to start Claude.",
      "Opened #101 for CLOCK-OUT-3. Add the claude label to start Claude.",
      "1 already had an issue.",
    ]);
    expect(writes[0]).toEqual([
      `/repos/${REPO}/issues`,
      {
        method: "POST",
        body: {
          title: "Error 1",
          body: "# Sentry CLOCK-OUT-1: Error 1\n\n\n---\n_Opened from Sentry by the sentry-poll workflow._\n\nCheck that this is a real error from the app, then add the `claude` label to start Claude on it.\n",
          labels: ["bug"],
          assignees: ["Pmacdon15"],
        },
      },
    ]);
    // Only the two issues are written: no claude.yml dispatch.
    expect(writes.map(([path]) => path)).toEqual([
      `/repos/${REPO}/issues`,
      `/repos/${REPO}/issues`,
    ]);
  });

  it("caps a run, shortens long titles and falls back to the numeric ID", async () => {
    const long = issue("9", { shortId: undefined, title: "x".repeat(300) });
    const { run, writes } = setup([issue("8"), long]);
    expect(await run(1)).toEqual([
      "Opened #100 for 9. Add the claude label to start Claude.",
      "1 more wait for the next run.",
    ]);
    const body = writes[0][1] as { body: { title: string } };
    expect(body.body.title).toBe(`${"x".repeat(255)}…`);
  });
});
