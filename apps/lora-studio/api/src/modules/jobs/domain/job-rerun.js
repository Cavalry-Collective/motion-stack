/**
 * Which failed jobs can be started again, and from what.
 *
 * Re-running is never a replay of the provider request: the callback URLs, per-job
 * secrets and upload tokens in a stored payload all belong to the dead job, and a worker
 * handed them writes its result nowhere (apps/lora-studio/workers/README.md, on requeueing dead URLs). So
 * a re-run goes back through the service that creates that kind of job, and this rule
 * says which of them can be reached from a job row alone.
 */
const RERUNNABLE = {
  /** The dataset item is the subject; regenerating it is the same act as the tile's own retry. */
  dataset_item: (job) => (job.subjectId ? { kind: "dataset_item", itemId: job.subjectId } : null),
  /** The run is the subject, and requeueing a finished run is an action training already has. */
  train: (job) => (job.subjectId ? { kind: "train", runId: job.subjectId } : null),
  /** Captions are workflow-wide, and the payload keeps the three choices the run was made with. */
  caption: (job) =>
    job.payload?.style
      ? {
          kind: "caption",
          workflowId: job.workflowId,
          options: {
            style: job.payload.style,
            scope: job.payload.scope,
            overwrite_edited: job.payload.overwrite_edited,
          },
        }
      : null,
};

/**
 * The re-run plan for a failed job, or null when this kind cannot be started from here.
 *
 * Deliberately absent: `dataset_batch` (its items are re-run individually from Review
 * images, which is also how a partial batch is repaired), `preview` and `publish`
 * (publishing sends work outward — starting that again is a decision, not a retry).
 */
export function rerunPlanFor(job) {
  if (job.status !== "failed") return null;
  return RERUNNABLE[job.type]?.(job) ?? null;
}

export function isRerunnable(job) {
  return rerunPlanFor(job) !== null;
}
