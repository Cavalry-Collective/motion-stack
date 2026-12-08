// Pure rules for reading a RunPod webhook body — no I/O (apps/lora-studio/api/CLAUDE.md "Domain").
//
// Two very different failures arrive on the same route. A worker that could not do its
// job returns an error *object* as its output, so RunPod records the job as COMPLETED
// (apps/lora-studio/workers/CONTRACTS.md "Errors"); a worker that crashed, timed out, or was OOM-killed
// shows up as RunPod's own FAILED/TIMED_OUT status. Both must end as a failed job with a
// readable reason, and neither may be mistaken for success.

/**
 * @param {{ status?: string, output?: unknown, error?: unknown }} body
 * @returns {{ code: string, message: string } | null}
 */
export function extractWorkerError(body) {
  const workerError = body?.output?.error;
  if (workerError && typeof workerError === "object") {
    return {
      code: workerError.code ?? "worker_error",
      message: workerError.message ?? "The worker reported an error.",
    };
  }

  if (body?.error) {
    return {
      code: "runpod_failed",
      message: typeof body.error === "string" ? body.error : JSON.stringify(body.error),
    };
  }

  return null;
}

/** One line, safe to show a user and to store in `jobs.error` / `dataset_items.error`. */
export function formatWorkerError({ code, message }) {
  return `${code}: ${message}`;
}
