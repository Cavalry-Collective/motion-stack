import { conflict } from "../../../shared/utils/errors.js";
import { decidePool, intendedLimit } from "../domain/pool.js";
import { ENDPOINT_KINDS } from "../domain/runpod-port.js";

/**
 * Makes sure a pool can take a job before one is sent (specs/011-reliable-generation
 * Story 1). RunPod lowers an idle endpoint's worker limit to 0, and then refuses every
 * job with a bare 409. This restores the limit the owner intended, or refuses with a
 * reason when the owner stopped the pool on purpose.
 *
 * A limit that cannot be read does not block the job: the check exists to rescue a
 * submission, never to add a new way for one to fail.
 *
 * @param {{
 *   runpodEndpoints: { forKind: (kind: string) => Promise<string> },
 *   runpodAdminPort: import('../domain/runpod-admin-port.js').RunpodAdminPort,
 *   settingsRepo: { find: () => Promise<{ workerLimits?: Record<string, number> } | null> },
 * }} deps
 */
export function makeEnsurePool({ runpodEndpoints, runpodAdminPort, settingsRepo }) {
  async function ensure(kind, endpointId) {
    let current;
    try {
      current = await runpodAdminPort.getWorkersMax(endpointId);
    } catch {
      return;
    }

    const settings = await settingsRepo.find();
    const intended = intendedLimit(settings?.workerLimits, kind);
    const decision = decidePool({ current, intended });

    if (decision === "restore") await runpodAdminPort.setWorkersMax(endpointId, intended);
    if (decision === "disabled") {
      throw conflict(
        "RUNPOD_POOL_DISABLED",
        "The worker limit for this pool is 0. Raise it in Settings → Workers.",
      );
    }
  }

  return {
    /** @param {keyof typeof ENDPOINT_KINDS} kind */
    async forKind(kind) {
      await ensure(kind, await runpodEndpoints.forKind(kind));
    },

    /** For a caller that only holds the endpoint id, such as a job submission. */
    async forEndpoint(endpointId) {
      for (const kind of Object.keys(ENDPOINT_KINDS)) {
        const kindEndpointId = await runpodEndpoints.forKind(kind).catch(() => null);
        if (kindEndpointId === endpointId) return ensure(kind, endpointId);
      }
    },
  };
}
