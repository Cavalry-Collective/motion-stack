import { notFound } from "../../../shared/utils/errors.js";
import { entryOutputPathname } from "../../dataset/domain/qwen-edit-job.js";

// The reason a terminated job leaves on its subject row. `dataset_items` has no
// "terminated" status (apps/lora-studio/db/migrations/*_create_workflow_core.cjs), so a terminated item
// lands on "failed" or "generated" (whichever it actually has evidence for — see
// datasetItemsRepo.recordGenerationFailure) with this as its error, the same shape the
// webhook's failure path writes.
const TERMINATED_REASON = "terminated: This job was terminated before it finished.";

// What a batch item the creator stopped before the worker reached it says (specs/010-redesign
// FR-013): it is retryable, not broken.
const STOPPED_REASON = "stopped";

// How the worker reaches back, not how the image was made, so a version does not keep them.
const CALLBACK_FIELDS = ["upload", "progress_url", "progress_secret"];

/**
 * Marks every non-terminal job on a workflow as terminated. Asking RunPod to cancel the
 * work (../../runpod/service/cancel-runpod-job.js) is best effort and never blocks the
 * job from being marked terminated in our own ledger: a request that has already finished
 * cannot be un-run, and the ledger is what the wizard reads.
 * Reused by ../service/delete-workflow.js as the "cancel pending jobs" hook.
 *
 * Closing the job is not enough on its own: the subject row a job writes is only ever
 * moved off "generating"/"running" by that job's webhook, and a terminated job's webhook
 * can no longer claim it (../../jobs/repo/jobs.repo.js `transitionIfPending`). Left alone,
 * a terminated dataset item would sit at "generating" for good — and regenerate refuses an
 * item that is already generating, so the slot could never be recovered. So each subject
 * is closed out here too, exactly as the webhook's failure path would have.
 */
/**
 * Terminating one job, on its own. The topbar lists jobs individually so a user can stop
 * the one that is stuck without killing its siblings (review round 19).
 */
export function makeTerminateJob(deps) {
  const { jobsRepo } = deps;
  const terminateOne = makeTerminateOne(deps);

  return async function terminateJob(jobId) {
    const job = await jobsRepo.findById(jobId);
    if (!job) throw notFound("JOB_NOT_FOUND", "That job was not found.");
    if (TERMINAL_STATUSES.includes(job.status)) return job;
    return terminateOne(job);
  };
}

const TERMINAL_STATUSES = ["succeeded", "failed", "terminated"];

function makeTerminateOne({
  jobsRepo,
  runpodCancelPort,
  datasetItemsRepo,
  itemVersionsRepo,
  storagePort,
  runsRepo,
  previewBatchesRepo,
}) {
  /**
   * A batch has no subject of its own; the rows it was writing are named on its payload.
   * The worker only reports a batch when the whole run ends, so an image it finished
   * before Stop is known only by being in storage at the path the batch named. Those
   * items keep their image; the rest are stopped and retryable.
   */
  async function closeBatch(job) {
    const entries = new Map((job.payload?.input?.items ?? []).map((entry) => [entry.item_id, entry]));
    for (const itemId of job.payload?.itemIds ?? []) {
      const entry = entries.get(itemId);
      const pathname = entry ? entryOutputPathname(entry) : null;
      if (pathname && (await storagePort.exists(pathname))) {
        const params = Object.fromEntries(
          Object.entries(entry).filter(([key]) => !CALLBACK_FIELDS.includes(key)),
        );
        const version = await itemVersionsRepo.insert({ itemId, pathname, seed: null, params });
        await datasetItemsRepo.update(itemId, { status: "generated", currentVersionId: version.id, clearError: true, clearAutoCaption: true });
      } else {
        await datasetItemsRepo.recordGenerationFailure(itemId, STOPPED_REASON);
      }
    }
  }

  async function closeSubject(job) {
    if (job.type === "dataset_batch") {
      await closeBatch(job);
      return;
    }

    if (!job.subjectId) return;

    if (job.type === "dataset_item") {
      await datasetItemsRepo.recordGenerationFailure(job.subjectId, TERMINATED_REASON);
    } else if (job.type === "train") {
      await runsRepo.update(job.subjectId, { status: "terminated", error: TERMINATED_REASON });
    } else if (job.type === "preview") {
      await previewBatchesRepo.update(job.subjectId, {
        status: "terminated",
        results: { error: TERMINATED_REASON },
      });
    }
  }

  /** Cancel upstream, close the ledger, and release the row the job was writing. */
  return async function terminateOne(job) {
    await runpodCancelPort.cancel(job).catch(() => null);
    const terminated = await jobsRepo.update(job.id, { status: "terminated" });
    await closeSubject(job);
    return terminated;
  };
}

export function makeTerminateJobs(deps) {
  const { workflowsRepo, jobsRepo } = deps;
  const terminateOne = makeTerminateOne(deps);

  return async function terminateJobs(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const pending = await jobsRepo.listNonTerminalByWorkflow(workflowId);

    const terminated = [];
    for (const job of pending) {
      terminated.push(await terminateOne(job));
    }
    return terminated;
  };
}
