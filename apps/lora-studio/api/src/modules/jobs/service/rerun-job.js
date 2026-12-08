import { conflict, notFound } from "../../../shared/utils/errors.js";
import { rerunPlanFor } from "../domain/job-rerun.js";

/**
 * POST /jobs/:id/rerun — start a failed job's work again from the topbar's jobs menu.
 *
 * Each kind goes back through the service that creates it, so the new job gets its own
 * callbacks, secrets and upload token. The failure is then dismissed: it has been dealt
 * with, and the work it stood for is on the menu again as the new job.
 */
export function makeRerunJob({ jobsRepo, regenerateItem, manageRuns, runCaptionsJob }) {
  return async function rerunJob(id) {
    const job = await jobsRepo.findById(id);
    if (!job) throw notFound("JOB_NOT_FOUND", "That job was not found.");

    const plan = rerunPlanFor(job);
    if (!plan) {
      throw conflict(
        "JOB_NOT_RERUNNABLE",
        job.status === "failed"
          ? "This kind of job is started from its own step, not from here."
          : "Only a failed job can be started again.",
      );
    }

    if (plan.kind === "dataset_item") await regenerateItem(plan.itemId);
    if (plan.kind === "train") await manageRuns.requeueRun(plan.runId);
    if (plan.kind === "caption") await runCaptionsJob(plan.workflowId, plan.options);

    // Only after the new work is accepted: a re-run that throws leaves the failure on
    // the menu, so nothing disappears without being replaced.
    await jobsRepo.markDismissed(job.id);
    return { data: { id: job.id, rerun: true } };
  };
}
