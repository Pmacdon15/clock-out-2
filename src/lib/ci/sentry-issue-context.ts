/*
 * Builds the Sentry context that the Claude Code workflow
 * (.github/workflows/claude.yml) gives Claude before it fixes an issue.
 * Linear syncs Sentry's issues to GitHub with a title and no body, so this
 * finds the Sentry issue (from a Sentry link or short ID in the issue, else by
 * its title) and writes its latest event as Markdown.
 *
 * The repo is public and Claude may quote this in a pull request, so only
 * debugging fields are kept: no user, IP, cookies, headers or request bodies,
 * and URLs lose their query strings. Run by scripts/sentry-issue-context.ts.
 */

/** A write to the Sentry API: a JSON body sent with PUT or POST. */
export interface SentryWrite {
  method: "PUT" | "POST";
  body: unknown;
}

/**
 * Calls a Sentry API path (from `/api/0`) and returns the parsed JSON: a GET,
 * or the write given.
 */
export type SentryFetch = (
  path: string,
  write?: SentryWrite,
) => Promise<unknown>;

export interface SentryIssue {
  id: string;
  shortId?: string;
  title: string;
  culprit?: string;
  permalink?: string;
  level?: string;
  count?: string | number;
  userCount?: number;
  firstSeen?: string;
  lastSeen?: string;
}

interface Frame {
  filename?: string | null;
  function?: string | null;
  lineNo?: number | null;
  colNo?: number | null;
  inApp?: boolean | null;
  context?: [number, string][] | null;
}

interface ExceptionValue {
  type?: string | null;
  value?: string | null;
  mechanism?: { type?: string; handled?: boolean } | null;
  stacktrace?: { frames?: Frame[] | null } | null;
}

interface Breadcrumb {
  timestamp?: string | null;
  category?: string | null;
  level?: string | null;
  message?: string | null;
  data?: Record<string, unknown> | null;
}

interface Entry {
  type: string;
  data?: { values?: unknown[] | null; url?: string; method?: string } | null;
}

export interface SentryEvent {
  dateCreated?: string;
  entries?: Entry[];
  tags?: { key: string; value: string }[];
}

export type IssueRef = { id: string } | { shortId: string };

/** Tags worth showing; everything else (user, IP, ...) is left out. */
const TAGS = [
  "environment",
  "release",
  "transaction",
  "url",
  "browser",
  "os",
  "runtime",
  "handled",
  "mechanism",
];
const MAX_FRAMES = 25;
const MAX_BREADCRUMBS = 20;
const MAX_TEXT = 300;

/** A Sentry issue link, or the project's short ID (e.g. CLOCK-OUT-1A). */
export function findIssueRef(text: string, project: string): IssueRef | null {
  const link = /sentry\.io\/(?:organizations\/[^/\s]+\/)?issues\/(\d+)/.exec(
    text,
  );
  if (link) return { id: link[1] };
  const prefix = project.toUpperCase().replace(/[^A-Z0-9]+/g, "-");
  const short = new RegExp(`\\b${prefix}-[0-9A-Z]+\\b`).exec(text);
  return short ? { shortId: short[0] } : null;
}

/** Linear may shorten a long title and end it with an ellipsis. */
const normalize = (title: string) =>
  title
    .trim()
    .replace(/(…|\.\.\.)$/, "")
    .trim();

/** The issue whose title matches; `issues` is newest first. */
export function matchByTitle(
  issues: SentryIssue[],
  title: string,
): SentryIssue | null {
  const wanted = normalize(title);
  if (!wanted) return null;
  return (
    issues.find((issue) => issue.title === wanted) ??
    issues.find((issue) => issue.title.startsWith(wanted)) ??
    null
  );
}

/** Drops a URL's query string and hash, which can carry tokens. */
export function stripQuery(url: string): string {
  return url.replace(/[?#].*$/, "");
}

const clip = (text: string) =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;

function formatFrame(frame: Frame): string {
  const where = [frame.filename ?? "?", frame.lineNo, frame.colNo]
    .filter((part) => part != null)
    .join(":");
  const line = frame.context?.find(([no]) => no === frame.lineNo)?.[1];
  const code = line?.trim() ? `\n      ${clip(line.trim())}` : "";
  return `- \`${where}\` in \`${frame.function ?? "?"}\`${code}`;
}

function formatException(value: ExceptionValue): string[] {
  const mechanism = value.mechanism
    ? ` (${value.mechanism.type ?? "unknown"}, ${
        value.mechanism.handled === false ? "unhandled" : "handled"
      })`
    : "";
  const lines = [
    `### ${value.type ?? "Error"}: ${clip(value.value ?? "")}${mechanism}`,
  ];
  const frames = value.stacktrace?.frames ?? [];
  const inApp = frames.filter((frame) => frame.inApp);
  // Sentry lists frames oldest call first; show the innermost first.
  const shown = (inApp.length ? inApp : frames).slice(-MAX_FRAMES).reverse();
  if (shown.length) {
    lines.push(
      "",
      inApp.length
        ? "Stack trace, app frames only, innermost first:"
        : "Stack trace, innermost first:",
      ...shown.map(formatFrame),
    );
  }
  return lines;
}

function formatBreadcrumb(crumb: Breadcrumb): string {
  const url = crumb.data?.url;
  const text = [
    crumb.message,
    typeof crumb.data?.method === "string" ? crumb.data.method : null,
    typeof url === "string" ? stripQuery(url) : null,
    crumb.data?.status_code != null ? String(crumb.data.status_code) : null,
  ]
    .filter(Boolean)
    .join(" ");
  return `- ${crumb.timestamp ?? "?"} [${crumb.category ?? "default"}/${
    crumb.level ?? "info"
  }] ${clip(text)}`;
}

/** The issue and its latest event as Markdown for Claude to read. */
export function formatContext(issue: SentryIssue, event: SentryEvent): string {
  const entries = event.entries ?? [];
  const values = (type: string) =>
    entries.find((entry) => entry.type === type)?.data?.values ?? [];
  const tags = (event.tags ?? []).filter((tag) => TAGS.includes(tag.key));
  const request = entries.find((entry) => entry.type === "request")?.data;

  const lines = [
    `# Sentry ${issue.shortId ?? issue.id}: ${issue.title}`,
    "",
    ...[
      ["Link", issue.permalink],
      ["Culprit", issue.culprit],
      ["Level", issue.level],
      ["Events", issue.count],
      ["Users", issue.userCount],
      ["First seen", issue.firstSeen],
      ["Last seen", issue.lastSeen],
      ["Latest event", event.dateCreated],
      [
        "Request",
        request?.url
          ? `${request.method ?? "GET"} ${stripQuery(request.url)}`
          : undefined,
      ],
    ]
      .filter(([, value]) => value != null)
      .map(([label, value]) => `- ${label}: ${value}`),
  ];
  if (tags.length) {
    lines.push(
      "",
      "## Tags",
      ...tags.map((tag) => {
        const value = tag.key === "url" ? stripQuery(tag.value) : tag.value;
        return `- ${tag.key}: ${value}`;
      }),
    );
  }
  const exceptions = values("exception") as ExceptionValue[];
  if (exceptions.length) {
    lines.push("", "## Exception");
    // Sentry lists chained exceptions cause first; show the thrown one first.
    for (const value of [...exceptions].reverse()) {
      lines.push("", ...formatException(value));
    }
  }
  const crumbs = (values("breadcrumbs") as Breadcrumb[]).slice(
    -MAX_BREADCRUMBS,
  );
  if (crumbs.length) {
    lines.push(
      "",
      `## Breadcrumbs (oldest first, last ${MAX_BREADCRUMBS} at most)`,
      ...crumbs.map(formatBreadcrumb),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** The Sentry issue behind a GitHub issue, from a link, short ID or title. */
export async function findSentryIssue(
  fetchSentry: SentryFetch,
  org: string,
  project: string,
  title: string,
  body: string,
): Promise<SentryIssue | null> {
  const ref = findIssueRef(`${title}\n${body}`, project);
  if (ref && "id" in ref) {
    return (await fetchSentry(
      `/organizations/${org}/issues/${ref.id}/`,
    )) as SentryIssue;
  }
  if (ref) {
    const found = (await fetchSentry(
      `/organizations/${org}/shortids/${ref.shortId}/`,
    )) as { group: SentryIssue };
    return found.group;
  }
  // No link: match the title against the project's issues from the last 90
  // days, resolved ones included (an issue can be resolved before Claude runs).
  const issues = (await fetchSentry(
    `/projects/${org}/${project}/issues/?query=lastSeen:-90d&limit=100`,
  )) as SentryIssue[];
  return matchByTitle(issues, title);
}

export interface ContextInput {
  fetchSentry: SentryFetch;
  org: string;
  project: string;
  title: string;
  body: string;
}

/** Markdown for the GitHub issue's Sentry error, or a note saying why not. */
export async function buildSentryContext({
  fetchSentry,
  org,
  project,
  title,
  body,
}: ContextInput): Promise<string> {
  try {
    const issue = await findSentryIssue(fetchSentry, org, project, title, body);
    if (!issue) {
      return `No Sentry issue in ${org}/${project} matches this GitHub issue's title, so there is no Sentry data for it.\n`;
    }
    const event = (await fetchSentry(
      `/organizations/${org}/issues/${issue.id}/events/latest/`,
    )) as SentryEvent;
    return formatContext(issue, event);
  } catch (error) {
    return `Could not read Sentry: ${
      error instanceof Error ? error.message : String(error)
    }\n`;
  }
}

/** A SentryFetch for `https://<org>.sentry.io/api/0` with a bearer token. */
export function createSentryFetch(
  token: string,
  org: string,
  fetchImpl: typeof fetch = fetch,
): SentryFetch {
  return async (path, write) => {
    const authorization = `Bearer ${token}`;
    const response = await fetchImpl(
      `https://${org}.sentry.io/api/0${path}`,
      write
        ? {
            method: write.method,
            headers: {
              Authorization: authorization,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(write.body),
          }
        : { headers: { Authorization: authorization } },
    );
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from Sentry for ${path}`);
    }
    return response.json();
  };
}
