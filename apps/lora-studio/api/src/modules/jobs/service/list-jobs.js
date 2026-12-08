import { notFound } from "../../../shared/utils/errors.js";
import { paginate } from "../../../shared/utils/pagination.js";
import { queueEvidence } from "../domain/queue-diagnostics.js";

/**
 * A job row carries the two secrets that are the *only* authentication on the three
 * unauthenticated callback routes (../controller/routes.js), plus a `payload` that
 * repeats the progress secret and splices the Civitai token into `base_checkpoint.url`.
 * None of it is anything a screen renders, and the wizard polls this endpoint every few
 * seconds — so the view names what a client may see rather than subtracting what it may
 * not, which is what keeps a column added later from leaking by default
 * (apps/lora-studio/api/CLAUDE.md "Security baseline": secrets are write-only).
 *
 * @param {object} job
 */
function toJobView(job) {
  const queue = queueEvidence({ status: job.status, createdAt: job.createdAt, diagnostics: job.payload?.diagnostics });
  return {
    id: job.id,
    type: job.type,
    workflowId: job.workflowId,
    subjectId: job.subjectId,
    runpodRequestId: job.runpodRequestId,
    status: job.status,
    progress: job.progress,
    result: job.result,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    queueAgeMs: queue.ageMs,
    queueState: queue.state,
    queueObservations: queue.observations,
  };
}

export function makeListJobs({ workflowsRepo, jobsRepo, reconcileWorkflowJobs }) {
  return async function listJobs(workflowId, query) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    // Heal jobs whose RunPod webhook never landed before we answer the poll.
    await reconcileWorkflowJobs(workflowId);

    const jobs = await jobsRepo.listByWorkflow(workflowId, { status: query.status ?? null });
    return paginate(jobs.map(toJobView), query, { created_at: "createdAt", updated_at: "updatedAt" });
  };
}
