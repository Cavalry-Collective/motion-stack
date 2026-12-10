// The test-mode RunpodAdminPort adapter (../domain/runpod-admin-port.js): no network,
// no real RunPod endpoint. workersMax lives in memory per endpoint id so a reset
// round-trips through something a test can assert against
// (add-ons/test-mode/README.md "Stub the side effect, don't skip the flow").

// The image edit pool's deployed limit (../domain/pool.js DEFAULT_WORKER_LIMITS).
const DEFAULT_WORKERS_MAX = 4;

/** One busy and one idle worker, so Settings → Workers has both states to draw locally. */
const STUB_WORKERS = [
  { id: "stub-worker-running", status: "running", gpu: "NVIDIA GeForce RTX 4090", dataCenter: "US-TX-3" },
  { id: "stub-worker-idle", status: "idle", gpu: "NVIDIA GeForce RTX 4090", dataCenter: "EU-RO-1" },
];

export function makeStubRunpodAdmin() {
  const workersMaxByEndpoint = new Map();
  const startedAt = new Date().toISOString();

  return {
    async getWorkersMax(endpointId) {
      return workersMaxByEndpoint.get(endpointId) ?? DEFAULT_WORKERS_MAX;
    },

    async setWorkersMax(endpointId, workersMax) {
      workersMaxByEndpoint.set(endpointId, workersMax);
    },

    async listWorkers() {
      return STUB_WORKERS.map((worker) => ({ ...worker, startedAt, isStale: false }));
    },

    async purgeQueue() {
      return { removed: 0 };
    },

    async getBalance() {
      return { balance: 25, spendPerHour: 0 };
    },

    canTerminateWorker: false,
  };
}
