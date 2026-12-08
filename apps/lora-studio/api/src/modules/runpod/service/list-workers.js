import { uptimeSeconds } from "../domain/runpod-admin-port.js";

/**
 * Settings → Workers for one pool (specs/010-redesign FR-028): every worker RunPod holds
 * for the kind's endpoint, the pool's maximum and queue, and the job each worker is on.
 *
 * RunPod's worker list does not say what a worker is doing, but a job's status does. So
 * a running job whose worker is not yet known is asked about once, and the answer is kept
 * on the job (`worker_id`) — the next poll joins without asking again.
 *
 * @param {{
 *   runpodEndpoints: { forKind: (kind: string) => Promise<string> },
 *   runpodAdminPort: import('../domain/runpod-admin-port.js').RunpodAdminPort,
 *   runpodPort: { health: Function, status: Function },
 *   jobsRepo: { listOpenOnEndpoint: Function, update: Function },
 * }} deps
 */
export function makeListWorkers({ runpodEndpoints, runpodAdminPort, runpodPort, jobsRepo }) {
  async function learnWorkerIds(endpointId, jobs) {
    return Promise.all(
      jobs.map(async (job) => {
        if (job.workerId || job.status !== "running" || !job.runpodRequestId) return job;
        // A failed lookup leaves the job unjoined for this poll; the next one asks again.
        const status = await runpodPort.status(endpointId, job.runpodRequestId).catch(() => null);
        const workerId = typeof status?.workerId === "string" && status.workerId ? status.workerId : null;
        if (workerId) await jobsRepo.update(job.id, { workerId });
        return { ...job, workerId };
      }),
    );
  }

  return async function listWorkers(kind, now = Date.now()) {
    const endpointId = await runpodEndpoints.forKind(kind);
    const [workers, workersMax, health, openJobs] = await Promise.all([
      runpodAdminPort.listWorkers(endpointId),
      runpodAdminPort.getWorkersMax(endpointId),
      runpodPort.health(endpointId).catch(() => null),
      jobsRepo.listOpenOnEndpoint(endpointId),
    ]);
    const jobs = await learnWorkerIds(endpointId, openJobs);
    const jobByWorker = new Map(jobs.filter((job) => job.workerId).map((job) => [job.workerId, job]));

    return {
      kind,
      endpointId,
      workersMax,
      queue: health ? { inQueue: health.jobs?.inQueue || 0, inProgress: health.jobs?.inProgress || 0 } : null,
      canTerminateWorker: runpodAdminPort.canTerminateWorker === true,
      workers: workers.map((worker) => {
        const job = jobByWorker.get(worker.id);
        return {
          id: worker.id,
          status: worker.status,
          gpu: worker.gpu,
          dataCenter: worker.dataCenter,
          uptimeSeconds: uptimeSeconds(worker.startedAt, now),
          isStale: worker.isStale,
          job: job ? { id: job.id, type: job.type, workflowId: job.workflowId, workflowName: job.workflowName } : null,
        };
      }),
    };
  };
}
