/**
 * Adapts a job row onto the RunPod cancel operation, so terminate/delete flows
 * (../../workflows/service/terminate-jobs.js) never have to know which endpoint a job was
 * submitted to — the endpoint id is recorded on the job payload at submit time.
 *
 * Cancelling is best effort by design: our own ledger is what the wizard reads, and a
 * RunPod request that has already finished cannot be un-run.
 *
 * @param {{ runpodPort: import('../domain/runpod-port.js').RunpodPort }} deps
 */
export function makeCancelRunpodJob({ runpodPort }) {
  return {
    async cancel(job) {
      if (!job.runpodRequestId) return { cancelled: false, reason: "no-request-id" };

      const endpointId = job.payload?.endpointId;
      if (!endpointId) return { cancelled: false, reason: "no-endpoint-id" };

      const result = await runpodPort.cancel(endpointId, job.runpodRequestId);
      return { cancelled: true, reason: result?.status ?? "CANCELLED" };
    },
  };
}
