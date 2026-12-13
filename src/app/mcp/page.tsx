import { Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { MailIcon } from "@/components/ui/Icons";

export const metadata: Metadata = {
  title: "AI Connector",
  description:
    "Connect Clock Out to Claude or any AI assistant that supports MCP. Clock in and out, check timecards and manage your team's hours by chatting.",
  alternates: { canonical: "/mcp" },
};

const SERVER_URL = "https://clockout.patmac.ca/api/mcp";

// The titles of the tools in src/mcp/server.ts, split by their readOnlyHint.
const READ_TOOLS = [
  "List organizations",
  "List organization members",
  "See who is currently working",
  "Check clock-in status",
  "Get organization location settings and sites",
  "List time entries",
  "Get weekly timecard",
  "Export timesheet as PDF and Excel spreadsheet",
  "Get timesheet tables for Google Sheets",
  "Audit timesheets for problems",
  "Get scheduled shifts for a calendar sync",
  "List shifts up for grabs and your shift requests",
  "List shift changes waiting for approval",
];

const CHANGE_TOOLS = [
  "Clock in",
  "Clock out",
  "Add time entry or import timecard shifts",
  "Start, end, or toggle a live break",
  "Add, edit, delete, or list breaks on a shift",
  "Change hours on an existing time entry",
  "Delete a time entry",
  "Run an hours report for a date range",
  "View, schedule, change, or cancel shifts",
  "Request, approve, deny, or cancel time off",
  "Offer up one of your shifts",
  "Ask a coworker to swap shifts",
  "Ask to take a coworker's shift",
  "Claim an offered shift or accept a swap",
  "Cancel or decline a shift request",
  "Approve a shift swap or pickup",
  "Deny a shift swap or pickup",
  "Invite users to the organization or manage pending invitations",
  "Change a member's role or remove them",
  "View or update organization reporting settings",
  "View or update lunch/break deduction settings",
  "View or update overtime rules",
  "View or update pay periods",
  "View or update shift alert rules",
  "View or update location capture, geofencing and work sites",
  "View or update your own notification settings",
];

export default function McpPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 md:py-24">
      <div className="mb-12">
        <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400">
          <Sparkles className="h-6 w-6" />
        </div>
        <h1 className="font-black text-4xl text-zinc-900 tracking-tight md:text-5xl dark:text-zinc-50">
          Connect Clock Out to your AI assistant
        </h1>
        <p className="mt-4 text-lg text-zinc-500 dark:text-zinc-400">
          Use Clock Out by chatting with Claude or any AI assistant that
          supports MCP.
        </p>
      </div>

      <div className="prose prose-zinc dark:prose-invert max-w-none">
        <section className="mb-12">
          <h2 className="font-bold text-2xl text-zinc-900 dark:text-zinc-50">
            What it does
          </h2>
          <p className="mt-4 text-zinc-600 dark:text-zinc-400">
            The Clock Out connector links your AI assistant to your
            organization&apos;s time clock and timecards. Members can clock in
            and out, take breaks, see their hours and schedule, request time off
            and swap shifts with coworkers. Admins can also fix or add shifts
            (even from a photo of a paper timecard), run hours reports, audit
            timesheets for missed punches and overlaps, approve time off and
            shift swaps, and change the organization&apos;s settings.
          </p>
        </section>

        <section className="mb-12">
          <h2 className="font-bold text-2xl text-zinc-900 dark:text-zinc-50">
            Server URL
          </h2>
          <p className="mt-4 text-zinc-600 dark:text-zinc-400">
            Add this remote MCP server URL to your AI assistant:
          </p>
          <code className="mt-4 block rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 font-mono text-sm text-zinc-800 select-all dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
            {SERVER_URL}
          </code>
        </section>

        <section className="mb-12">
          <h2 className="font-bold text-2xl text-zinc-900 dark:text-zinc-50">
            Connect in Claude
          </h2>
          <ol className="mt-4 list-decimal pl-6 text-zinc-600 dark:text-zinc-400">
            <li>
              In Claude, open <strong>Settings</strong> &gt;{" "}
              <strong>Connectors</strong> and select{" "}
              <strong>Add custom connector</strong>.
            </li>
            <li>Paste the server URL above.</li>
            <li>
              Select <strong>Connect</strong>, sign in to Clock Out, and approve
              the access request.
            </li>
          </ol>
          <p className="mt-4 text-zinc-600 dark:text-zinc-400">
            Any MCP client that supports remote servers with OAuth sign-in (for
            example Google Antigravity or ChatGPT developer mode) can use the
            same URL.
          </p>
        </section>

        <section className="mb-12">
          <h2 className="font-bold text-2xl text-zinc-900 dark:text-zinc-50">
            What your assistant can do
          </h2>
          <p className="mt-4 text-zinc-600 dark:text-zinc-400">
            Changes your assistant makes act as your Clock Out account and
            follow your role&apos;s permissions: members work with their own
            time, and only organization admins can manage other people&apos;s
            hours, the schedule and settings.
          </p>
          <h3 className="mt-8 font-semibold text-lg text-zinc-900 dark:text-zinc-50">
            Reads your data
          </h3>
          <ul className="mt-4 list-disc pl-6 text-zinc-600 dark:text-zinc-400">
            {READ_TOOLS.map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
          <h3 className="mt-8 font-semibold text-lg text-zinc-900 dark:text-zinc-50">
            Makes changes
          </h3>
          <ul className="mt-4 list-disc pl-6 text-zinc-600 dark:text-zinc-400">
            {CHANGE_TOOLS.map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
        </section>

        <section className="mb-12">
          <h2 className="font-bold text-2xl text-zinc-900 dark:text-zinc-50">
            Your data
          </h2>
          <p className="mt-4 text-zinc-600 dark:text-zinc-400">
            The connector only reaches your Clock Out data after you sign in,
            and you can disconnect it at any time in your AI app. See our{" "}
            <Link className="underline underline-offset-4" href="/privacy">
              Privacy Policy
            </Link>{" "}
            for how your data is handled.
          </p>
        </section>

        <section className="mb-12">
          <h2 className="font-bold text-2xl text-zinc-900 dark:text-zinc-50">
            Support
          </h2>
          <p className="mt-4 text-zinc-600 dark:text-zinc-400">
            Questions or problems with the connector? Contact Patrick MacDonald
            at:
          </p>
          <div className="mt-4 flex items-center gap-2 text-zinc-900 dark:text-zinc-50">
            <MailIcon className="h-5 w-5 text-zinc-400" />
            <a
              className="font-medium underline underline-offset-4"
              href="mailto:patrick@patmac.ca"
            >
              patrick@patmac.ca
            </a>
          </div>
        </section>
      </div>

      <div className="mt-20 border-zinc-200 border-t pt-8 dark:border-zinc-800">
        <Link
          className="font-medium text-sm text-zinc-900 transition-colors hover:text-blue-600 dark:text-zinc-50 dark:hover:text-blue-400"
          href="/"
        >
          &larr; Back to Dashboard
        </Link>
      </div>
    </main>
  );
}
