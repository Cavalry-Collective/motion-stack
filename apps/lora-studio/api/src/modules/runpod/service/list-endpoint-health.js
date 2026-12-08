import { ENDPOINT_KINDS } from "../domain/runpod-port.js";
import { classifyEndpointHealth } from "../domain/endpoint-health.js";

const WORKER_STATES = ["ready", "running", "idle", "initializing", "throttled", "unhealthy"];

/**
 * A read-only picture of every RunPod endpoint this install submits to: how many
 * workers are in each state and how deep the queue is, so "is anything picking my job
 * up?" is answerable without opening the RunPod console.
 *
 * Never throws for one bad endpoint. A kind with no id configured, or one whose health
 * call fails, comes back as its own row saying so — an operator looking at three
 * endpoints because one is broken must still see the other two.
 */
export function makeListEndpointHealth({ runpodEndpoints, runpodPort, runpodAdminPort }) {
  return async function listEndpointHealth() {
    return Promise.all(
      Object.keys(ENDPOINT_KINDS).map(async (kind) => {
        let endpointId;
        try {
          endpointId = await runpodEndpoints.forKind(kind);
        } catch {
          return { kind, endpointId: null, state: "not_configured", workersMax: null, workers: null, queue: null };
        }

        const [health, workersMax] = await Promise.all([
          runpodPort.health(endpointId).catch(() => null),
          runpodAdminPort.getWorkersMax(endpointId).catch(() => null),
        ]);
        const state = classifyEndpointHealth(health, { workersMax });

        return {
          kind,
          endpointId,
          state,
          workersMax,
          workers: health?.workers ? countByState(health.workers) : null,
          queue: health?.workers ? queueCounts(health.jobs) : null,
        };
      }),
    );
  };
}

/** Every state named, zeros included — a missing key would read as "no data" on screen. */
function countByState(workers) {
  return Object.fromEntries(WORKER_STATES.map((state) => [state, workers[state] || 0]));
}

function queueCounts(jobs) {
  return { inQueue: jobs?.inQueue || 0, inProgress: jobs?.inProgress || 0 };
}
