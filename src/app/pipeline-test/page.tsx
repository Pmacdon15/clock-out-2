import type { Metadata } from "next";
import PipelineTestButton from "@/components/PipelineTestButton";

export const metadata: Metadata = {
  title: "Pipeline test",
  robots: { index: false, follow: false },
};

/**
 * Sends a fake production error to test the Sentry → Linear → GitHub →
 * Claude auto-fix pipeline (docs/auto-fix-pipeline.md). Only users whose verified
 * email is in PIPELINE_TEST_EMAILS can send one; the server action checks.
 */
export default function PipelineTestPage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-16">
      <h1 className="font-black text-3xl text-zinc-900 dark:text-zinc-50">
        Auto-fix pipeline test
      </h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        Each click sends a new error to Sentry. On production it should become a
        Linear issue, then a GitHub issue with the <code>claude</code> label,
        then a draft PR that adds the error&apos;s ID to{" "}
        <code>docs/pipeline-test-log.md</code>. Close or merge that PR, then
        resolve the issue in Sentry.
      </p>
      <PipelineTestButton />
    </main>
  );
}
