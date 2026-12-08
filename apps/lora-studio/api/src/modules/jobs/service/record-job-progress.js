import { unauthorized } from "../../../shared/utils/errors.js";
import { secretsMatch } from "../../../shared/utils/secrets.js";
import { toRunProgress } from "../../training/domain/train-job.js";
import { isTerminal } from "../domain/job.js";

/**
 * POST /internal/v1/jobs/:id/progress with X-Job-Secret — the worker's own callback
 * (apps/lora-studio/workers/common/lorastudio_common/progress.py). Best effort by contract: the worker
 * ignores whatever we answer, so this only has to be cheap and safe.
 *
 * A progress update never changes a job's status. A finished job stops accepting them, so
 * a late POST from a worker that was already webhooked cannot resurrect a stale bar.
 */
export function makeRecordJobProgress({ jobsRepo, runsRepo }) {
  return async function recordJobProgress(jobId, secret, progress) {
    const job = await jobsRepo.findById(jobId);
    if (!job || !secretsMatch(secret, job.progressSecret)) {
      throw unauthorized("JOB_CALLBACK_NOT_AUTHORISED", "This callback is not authorised.");
    }

    if (isTerminal(job.status)) return { recorded: false };

    // A progress POST proves a worker picked the job up. RunPod's webhook only fires on a
    // terminal status, so this is the only signal that moves queued → running.
    const started = job.status === "queued" ? "running" : null;
    const batchProgress = job.type === "dataset_batch" && progress.metrics?.total
      ? { completed: progress.metrics.completed ?? 0, total: progress.metrics.total, phase: progress.phase }
      : progress;
    await jobsRepo.update(job.id, { progress: batchProgress, status: started });

    // The Runs screen reads the run, not the job, so a train job's progress is projected
    // onto its run in the four fields that screen renders
    // (../../training/domain/train-job.js).
    if (job.type === "train" && job.subjectId) {
      await runsRepo.update(job.subjectId, { status: started, progress: toRunProgress(progress) });
    }

    return { recorded: true };
  };
}
