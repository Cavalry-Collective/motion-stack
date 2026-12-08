import { DEFAULT_PLANNER_PROVIDER } from "../../gemini/domain/gemini-port.js";
import { providerForJob } from "../domain/job-provider.js";
import { queueEvidence } from "../domain/queue-diagnostics.js";
import { isRerunnable } from "../domain/job-rerun.js";

/**
 * What the topbar's jobs menu lists: every job still running or queued across every
 * workflow, plus every failure nobody has dealt with. One row per job, not per workflow:
 * the menu offers to act on each on its own, and a per-workflow count cannot say which
 * of two jobs to stop.
 */
export function makeListJobsInFlight({ jobsRepo, reconcileInFlightJobs, settingsRepo }) {
  return async function listJobsInFlight() {
    // The one place a job from *any* workflow is on screen, so the one place a job
    // nobody will open a wizard for again can be put right. Reconciling per workflow
    // left the rest counted here for as long as they sat there — the sweep throttles
    // itself, so most polls pass straight through.
    await reconcileInFlightJobs();
    const [jobs, settings] = await Promise.all([jobsRepo.listForMenu(), settingsRepo.find()]);
    const plannerProvider = settings?.defaults?.planner_provider ?? DEFAULT_PLANNER_PROVIDER;

    return {
      data: jobs.map(({ payload, subjectId, ...job }) => {
        const queue = queueEvidence({ status: job.status, createdAt: job.createdAt, diagnostics: job.queueDiagnostics });
        return {
          ...job,
          // `payload` and `subjectId` stay behind: the payload is what the provider is
          // read from and carries per-job detail the topbar has no use for, and the
          // subject is an id of a row this menu never addresses directly.
          provider: providerForJob({ type: job.type, payload }, { plannerProvider }),
          // Whether the menu may offer to start this one again, decided by the same rule
          // the re-run use case enforces rather than by the client guessing from `type`.
          rerunnable: isRerunnable({ ...job, subjectId, payload }),
          queueAgeMs: queue.ageMs,
          queueState: queue.state,
          queueObservations: queue.observations,
        };
      }),
    };
  };
}
