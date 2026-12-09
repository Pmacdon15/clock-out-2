import { describe, expect, it, vi } from "vitest";
import {
  buildSentryContext,
  createSentryFetch,
  findIssueRef,
  formatContext,
  matchByTitle,
  type SentryEvent,
  type SentryFetch,
  type SentryIssue,
  stripQuery,
} from "@/lib/ci/sentry-issue-context";

const ORG = "pat-mac";
const PROJECT = "clock-out";

const issue = (over: Partial<SentryIssue> = {}): SentryIssue => ({
  id: "42",
  title: "TypeError: x is undefined",
  ...over,
});

/** A SentryFetch answering from a path → JSON map; unknown paths throw. */
const fakeSentry = (routes: Record<string, unknown>): SentryFetch =>
  vi.fn(async (path: string) => {
    if (path in routes) return routes[path];
    throw new Error(`unexpected path ${path}`);
  });

describe("findIssueRef", () => {
  it("finds an issue link, with or without the organizations path", () => {
    expect(
      findIssueRef(
        "see https://pat-mac.sentry.io/issues/123/?project=1",
        PROJECT,
      ),
    ).toEqual({ id: "123" });
    expect(
      findIssueRef("https://sentry.io/organizations/x/issues/77/", PROJECT),
    ).toEqual({ id: "77" });
  });

  it("finds the project's short ID but not other IDs", () => {
    expect(findIssueRef("From CLOCK-OUT-1A in Sentry", PROJECT)).toEqual({
      shortId: "CLOCK-OUT-1A",
    });
    expect(findIssueRef("Linear PAT-12", PROJECT)).toBeNull();
  });
});

describe("matchByTitle", () => {
  const issues = [
    issue({ id: "1", title: "Error: a long title that goes on" }),
    issue({ id: "2", title: "Error: exact" }),
  ];

  it("prefers an exact title", () => {
    expect(matchByTitle(issues, " Error: exact ")?.id).toBe("2");
  });

  it("matches a title Linear shortened", () => {
    expect(matchByTitle(issues, "Error: a long title…")?.id).toBe("1");
    expect(matchByTitle(issues, "Error: a long...")?.id).toBe("1");
  });

  it("returns null for no match or an empty title", () => {
    expect(matchByTitle(issues, "Something else")).toBeNull();
    expect(matchByTitle(issues, " … ")).toBeNull();
  });
});

it("stripQuery drops the query string and hash", () => {
  expect(stripQuery("https://x.ca/a?token=1#h")).toBe("https://x.ca/a");
  expect(stripQuery("https://x.ca/a#h")).toBe("https://x.ca/a");
  expect(stripQuery("/plain")).toBe("/plain");
});

describe("formatContext", () => {
  it("shows a minimal issue and event", () => {
    expect(formatContext(issue(), {})).toBe(
      "# Sentry 42: TypeError: x is undefined\n\n",
    );
  });

  it("shows the details, tags, exceptions and breadcrumbs", () => {
    const event: SentryEvent = {
      dateCreated: "2026-12-01T00:00:00Z",
      tags: [
        { key: "environment", value: "production" },
        { key: "url", value: "https://patspretrips.ca/trips?id=9" },
        { key: "user", value: "id:secret" },
      ],
      entries: [
        { type: "request", data: { url: "https://x.ca/api?k=1" } },
        {
          type: "exception",
          data: {
            values: [
              {
                type: "CauseError",
                value: null,
                mechanism: null,
              },
              {
                type: "TypeError",
                value: "x".repeat(301),
                mechanism: { type: "onerror", handled: false },
                stacktrace: {
                  frames: [
                    {
                      filename: "node_modules/lib.js",
                      function: "lib",
                      inApp: false,
                    },
                    {
                      filename: "src/app/a.tsx",
                      function: "outer",
                      lineNo: 3,
                      colNo: 7,
                      inApp: true,
                      context: [
                        [2, "before"],
                        [3, "  const y = x.z  "],
                      ],
                    },
                    {
                      filename: null,
                      function: null,
                      lineNo: 9,
                      inApp: true,
                      context: [[9, "   "]],
                    },
                    {
                      filename: "src/b.ts",
                      lineNo: 1,
                      inApp: true,
                      context: null,
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          type: "breadcrumbs",
          data: {
            values: [
              {
                timestamp: "2026-12-01T00:00:00Z",
                category: "fetch",
                level: "error",
                data: {
                  method: "POST",
                  url: "/api/trips?secret=1",
                  status_code: 500,
                },
              },
              { message: "clicked", data: { method: 1, url: 2 } },
              { message: "plain", data: null },
            ],
          },
        },
      ],
    };
    const markdown = formatContext(
      issue({
        shortId: "CLOCK-OUT-3",
        permalink: "https://pat-mac.sentry.io/issues/42/",
        culprit: "outer(src/app/a.tsx)",
        level: "error",
        count: "5",
        userCount: 2,
        firstSeen: "f",
        lastSeen: "l",
      }),
      event,
    );
    expect(markdown).toBe(
      [
        "# Sentry CLOCK-OUT-3: TypeError: x is undefined",
        "",
        "- Link: https://pat-mac.sentry.io/issues/42/",
        "- Culprit: outer(src/app/a.tsx)",
        "- Level: error",
        "- Events: 5",
        "- Users: 2",
        "- First seen: f",
        "- Last seen: l",
        "- Latest event: 2026-12-01T00:00:00Z",
        "- Request: GET https://x.ca/api",
        "",
        "## Tags",
        "- environment: production",
        "- url: https://patspretrips.ca/trips",
        "",
        "## Exception",
        "",
        `### TypeError: ${"x".repeat(300)}… (onerror, unhandled)`,
        "",
        "Stack trace, app frames only, innermost first:",
        "- `src/b.ts:1` in `?`",
        "- `?:9` in `?`",
        "- `src/app/a.tsx:3:7` in `outer`",
        "      const y = x.z",
        "",
        "### CauseError: ",
        "",
        "## Breadcrumbs (oldest first, last 20 at most)",
        "- 2026-12-01T00:00:00Z [fetch/error] POST /api/trips 500",
        "- ? [default/info] clicked",
        "- ? [default/info] plain",
        "",
      ].join("\n"),
    );
  });

  it("shows all frames when none are in the app, and fills in defaults", () => {
    const markdown = formatContext(issue(), {
      entries: [
        { type: "request", data: { url: "/p", method: "POST" } },
        {
          type: "exception",
          data: {
            values: [
              {
                mechanism: { handled: true },
                stacktrace: {
                  frames: [{ filename: "lib.js", function: "f" }],
                },
              },
              {
                type: "E",
                value: "v",
                stacktrace: { frames: null },
              },
              { type: "F", value: "w", stacktrace: null },
            ],
          },
        },
        { type: "breadcrumbs", data: null },
      ],
    });
    expect(markdown).toContain("- Request: POST /p");
    expect(markdown).toContain("### Error:  (unknown, handled)");
    expect(markdown).toContain(
      "Stack trace, innermost first:\n- `lib.js` in `f`",
    );
    expect(markdown).not.toContain("Breadcrumbs");
  });

  it("leaves out a request without a URL and empty value lists", () => {
    const markdown = formatContext(issue(), {
      entries: [
        { type: "request", data: {} },
        { type: "exception", data: { values: null } },
      ],
    });
    expect(markdown).not.toContain("Request");
    expect(markdown).not.toContain("Exception");
  });
});

describe("buildSentryContext", () => {
  const base = { org: ORG, project: PROJECT, body: "" };
  const latest = (id: string) =>
    `/organizations/${ORG}/issues/${id}/events/latest/`;

  it("uses a Sentry link in the issue", async () => {
    const fetchSentry = fakeSentry({
      [`/organizations/${ORG}/issues/7/`]: issue({ id: "7" }),
      [latest("7")]: {},
    });
    const markdown = await buildSentryContext({
      ...base,
      fetchSentry,
      title: "t",
      body: "https://pat-mac.sentry.io/issues/7/",
    });
    expect(markdown).toBe("# Sentry 7: TypeError: x is undefined\n\n");
  });

  it("uses a short ID in the issue", async () => {
    const fetchSentry = fakeSentry({
      [`/organizations/${ORG}/shortids/CLOCK-OUT-2/`]: {
        group: issue({ id: "8", shortId: "CLOCK-OUT-2" }),
      },
      [latest("8")]: {},
    });
    const markdown = await buildSentryContext({
      ...base,
      fetchSentry,
      title: "CLOCK-OUT-2 broke",
    });
    expect(markdown).toContain("# Sentry CLOCK-OUT-2:");
  });

  it("matches by title, or says when nothing matches", async () => {
    const fetchSentry = fakeSentry({
      [`/projects/${ORG}/${PROJECT}/issues/?query=lastSeen:-90d&limit=100`]: [
        issue({ id: "9", title: "Error: boom" }),
      ],
      [latest("9")]: {},
    });
    expect(
      await buildSentryContext({
        ...base,
        fetchSentry,
        title: "Error: boom",
      }),
    ).toContain("# Sentry 9: Error: boom");
    expect(
      await buildSentryContext({ ...base, fetchSentry, title: "Other" }),
    ).toBe(
      `No Sentry issue in ${ORG}/${PROJECT} matches this GitHub issue's title, so there is no Sentry data for it.\n`,
    );
  });

  it("turns a failure into a note", async () => {
    const failing = (reason: unknown): SentryFetch =>
      vi.fn(async () => {
        throw reason;
      });
    expect(
      await buildSentryContext({
        ...base,
        fetchSentry: failing(new Error("HTTP 401")),
        title: "t",
      }),
    ).toBe("Could not read Sentry: HTTP 401\n");
    expect(
      await buildSentryContext({
        ...base,
        fetchSentry: failing("down"),
        title: "t",
      }),
    ).toBe("Could not read Sentry: down\n");
  });
});

describe("createSentryFetch", () => {
  it("GETs the org's API with the token", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }),
    );
    const fetchSentry = createSentryFetch("tok", ORG, fetchImpl);
    expect(await fetchSentry("/x/")).toEqual({ ok: 1 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://pat-mac.sentry.io/api/0/x/",
      { headers: { Authorization: "Bearer tok" } },
    );
  });

  it("sends a write as JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 201 }));
    await createSentryFetch(
      "tok",
      ORG,
      fetchImpl,
    )("/x/", {
      method: "POST",
      body: { text: "hi" },
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://pat-mac.sentry.io/api/0/x/",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
        },
        body: '{"text":"hi"}',
      },
    );
  });

  it("throws on an error status", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 403 }));
    await expect(
      createSentryFetch("tok", ORG, fetchImpl)("/x/"),
    ).rejects.toThrow("HTTP 403 from Sentry for /x/");
  });

  it("uses the global fetch by default", async () => {
    const fetchImpl = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchImpl);
    try {
      expect(await createSentryFetch("tok", ORG)("/y/")).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
