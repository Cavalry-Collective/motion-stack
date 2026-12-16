import { conflict, notFound } from "../../../shared/utils/errors.js";
import { paginate } from "../../../shared/utils/pagination.js";
import { isTerminal } from "../../jobs/domain/job.js";

/**
 * The Runs sub-step's three use cases:
 * list, terminate, requeue. Grouped like ./manage-targets.js — they share one lookup and
 * none is big enough to earn its own file.
 */
export function makeManageRuns({
  workflowsRepo,
  trainingTargetsRepo,
  runsRepo,
  jobsRepo,
  runpodCancelPort,
  trainingSubmitter,
}) {
  async function requireRun(runId) {
    const run = await runsRepo.findById(runId);
    if (!run) throw notFound("RUN_NOT_FOUND", "That training run was not found.");
    return run;
  }

  return {
    async listRuns(workflowId, { target_id: targetId, ...query }) {
      const workflow = await workflowsRepo.findById(workflowId);
      if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

      const runs = await runsRepo.listByWorkflow(workflowId);
      const filtered = targetId ? runs.filter((run) => run.targetId === targetId) : runs;
      const page = paginate(filtered, query, { createdAt: "createdAt", runNumber: "runNumber" });
      // What each run was sent, so Train shows a retrain's own parameters rather than
      // today's Settings. Null for a run whose job never recorded its input.
      const data = [];
      for (const run of page.data) {
        const job = run.jobId ? await jobsRepo.findById(run.jobId) : null;
        const params = job?.payload?.input?.params ?? null;
        data.push({
          ...run,
          trainedWith: params
            ? { params, photoRepeats: job.payload.training?.photoRepeats ?? 0, reason: job.payload.training?.reason ?? null }
            : null,
        });
      }
      return { ...page, data };
    },

    /**
     * Asking RunPod to cancel is best effort and never blocks our own ledger from moving
     * — a request that already finished cannot be un-run, and the ledger is what the
     * wizard reads (same rule as ../../workflows/service/terminate-jobs.js).
     */
    async terminateRun(runId) {
      const run = await requireRun(runId);
      if (isTerminal(run.status)) {
        throw conflict("RUN_ALREADY_FINISHED", `This run is already ${run.status}.`);
      }

      const job = run.jobId ? await jobsRepo.findById(run.jobId) : null;
      if (job) {
        await runpodCancelPort.cancel(job).catch(() => null);
        await jobsRepo.update(job.id, { status: "terminated" });
      }

      return runsRepo.update(run.id, { status: "terminated" });
    },

    /**
     * A fresh run on the same target, replaying the exact input the previous attempt was
     * submitted with — same dataset zip, same params, new callbacks. The old run row is
     * left untouched: the Runs list is a history, not a status field.
     */
    async requeueRun(runId) {
      const run = await requireRun(runId);
      if (!isTerminal(run.status)) {
        throw conflict("RUN_STILL_RUNNING", "This run has not finished yet — terminate it first.");
      }

      const target = await trainingTargetsRepo.findById(run.targetId);
      if (!target) throw notFound("TARGET_NOT_FOUND", "That training target was not found.");

      const job = run.jobId ? await jobsRepo.findById(run.jobId) : null;
      const previousInput = job?.payload?.input;
      if (!previousInput) {
        throw conflict(
          "RUN_NOT_REQUEUEABLE",
          "This run has no recorded job input to replay — queue the training again from Targets.",
        );
      }

      return trainingSubmitter.resubmit({
        workflowId: target.workflowId,
        target,
        previousInput,
        // The replay trains what the run did, so it keeps that run's record too.
        previousRecord: job.payload.training ?? null,
      });
    },
  };
}
