import { conflict } from "../../../shared/utils/errors.js";

/**
 * The per-pool controls in Settings → Workers (specs/010-redesign FR-028) other than
 * listing: purge the queue, set the maximum, and terminate one worker where RunPod allows
 * it. Terminate all is ./cycle-endpoint-workers.js.
 *
 * Purging leaves this app's own job rows alone: a purged job reads as gone on RunPod, and
 * the reconcile sweep closes it from that answer like any other lost job.
 */
export function makeManagePool({ runpodEndpoints, runpodAdminPort, settingsRepo }) {
  return {
    async purgeQueue(kind) {
      return runpodAdminPort.purgeQueue(await runpodEndpoints.forKind(kind));
    },

    /** The owner's own choice, 0 included, so it becomes the limit the pool check restores. */
    async setWorkersMax(kind, workersMax) {
      await runpodAdminPort.setWorkersMax(await runpodEndpoints.forKind(kind), workersMax);
      await settingsRepo.setWorkerLimit(kind, workersMax);
      return { workersMax };
    },

    async terminateWorker(kind, workerId) {
      if (runpodAdminPort.canTerminateWorker !== true) {
        throw conflict(
          "WORKER_TERMINATE_UNSUPPORTED",
          "RunPod does not let this app stop a single worker. Use Terminate all for the pool.",
        );
      }
      await runpodAdminPort.terminateWorker(await runpodEndpoints.forKind(kind), workerId);
    },
  };
}
