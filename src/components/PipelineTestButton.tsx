"use client";

import { useState, useTransition } from "react";
import { sendPipelineTestErrorAction } from "@/lib/pipeline-test-actions";

type Outcome = Awaited<ReturnType<typeof sendPipelineTestErrorAction>>;

/** Sends one test error to Sentry per click. See /pipeline-test. */
export default function PipelineTestButton() {
  const [isPending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <button
        className="w-fit rounded-xl bg-red-600 px-5 py-3 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            setOutcome(await sendPipelineTestErrorAction());
          })
        }
        type="button"
      >
        {isPending ? "Sending…" : "Send test error"}
      </button>
      {outcome?.success && (
        <p className="text-green-700 dark:text-green-400" role="status">
          Sent test error <strong>{outcome.data.id}</strong>. Watch Sentry, then
          Linear, then GitHub issues and Actions for it.
        </p>
      )}
      {outcome && !outcome.success && (
        <p className="text-red-700 dark:text-red-400" role="alert">
          {outcome.error}
        </p>
      )}
    </div>
  );
}
