import { conflict, notFound } from "../../../shared/utils/errors.js";

/**
 * POST /jobs/:id/dismiss — take a failure off the topbar's jobs menu.
 *
 * The job row is untouched apart from the timestamp: dismissing says an operator has
 * seen the failure, not that it did not happen, so the workflow's own history still
 * shows it.
 */
export function makeDismissJob({ jobsRepo }) {
  return async function dismissJob(id) {
    const job = await jobsRepo.findById(id);
    if (!job) throw notFound("JOB_NOT_FOUND", "That job was not found.");
    if (job.status !== "failed") {
      throw conflict("JOB_NOT_FAILED", "Only a failed job can be dismissed.");
    }

    // Null means another session dismissed it first, which is the outcome asked for.
    await jobsRepo.markDismissed(id);
    return { data: { id, dismissed: true } };
  };
}
