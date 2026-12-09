/*
 * Writes the Sentry error behind a GitHub issue to a Markdown file, for the
 * Claude Code workflow (.github/workflows/claude.yml) to read before it fixes
 * the issue. The logic is in src/lib/ci/sentry-issue-context.ts.
 *
 *   bun scripts/sentry-issue-context.ts <output.md>
 *
 * Reads ISSUE_TITLE and ISSUE_BODY, and SENTRY_READ_TOKEN: a Sentry token
 * that can read issues and events. SENTRY_ORG and SENTRY_PROJECT default to
 * this app's. Without a token it writes a note and still exits 0, so a
 * missing secret never stops Claude from working on the issue.
 */
import { writeFileSync } from "node:fs";
import {
  buildSentryContext,
  createSentryFetch,
} from "../src/lib/ci/sentry-issue-context";

const out = process.argv[2];
if (!out) {
  console.error("Usage: bun scripts/sentry-issue-context.ts <output.md>");
  process.exit(1);
}

const token = process.env.SENTRY_READ_TOKEN;
const org = process.env.SENTRY_ORG || "pat-mac";
const project = process.env.SENTRY_PROJECT || "clock-out";

const markdown = token
  ? await buildSentryContext({
      fetchSentry: createSentryFetch(token, org),
      org,
      project,
      title: process.env.ISSUE_TITLE ?? "",
      body: process.env.ISSUE_BODY ?? "",
    })
  : "Sentry is not set up for this workflow (no SENTRY_READ_TOKEN secret), so there is no Sentry data.\n";

writeFileSync(out, markdown);
// The first line says which Sentry issue was found, or why none was.
console.log(markdown.split("\n")[0]);
