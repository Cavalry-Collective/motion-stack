import assert from "node:assert/strict";
import { test } from "node:test";

import { makeListWorkers } from "../../../src/modules/runpod/service/list-workers.js";

// Service-ring use-case test with in-memory fakes of the ports
// (apps/lora-studio/api/CLAUDE.md "Testing the rings").

const NOW = Date.parse("2026-10-25T06:00:00Z");

function build({ jobs, statusByRequest = {}, health = { jobs: { inQueue: 2, inProgress: 1 } } }) {
  const updates = [];
  const statusCalls = [];
  const listWorkers = makeListWorkers({
    runpodEndpoints: { forKind: async () => "ep-train" },
    runpodAdminPort: {
      canTerminateWorker: false,
      getWorkersMax: async () => 2,
      listWorkers: async () => [
        { id: "w-known", status: "running", gpu: "A100", dataCenter: "US-TX-3", startedAt: "2026-10-25T05:30:00Z", isStale: false },
        { id: "w-asked", status: "running", gpu: "A100", dataCenter: "US-TX-3", startedAt: null, isStale: false },
        { id: "w-idle", status: "idle", gpu: "A100", dataCenter: "EU-RO-1", startedAt: "2026-10-25T05:59:30Z", isStale: true },
      ],
    },
    runpodPort: {
      health: async () => health,
      status: async (endpointId, requestId) => {
        statusCalls.push(requestId);
        if (statusByRequest[requestId] instanceof Error) throw statusByRequest[requestId];
        return statusByRequest[requestId] ?? {};
      },
    },
    jobsRepo: {
      listOpenOnEndpoint: async () => jobs,
      update: async (id, fields) => updates.push({ id, ...fields }),
    },
  });
  return { listWorkers, updates, statusCalls };
}

const job = (fields) => ({ type: "train", workflowId: "wf-1", workflowName: "Juno", status: "running", workerId: null, ...fields });

test("each worker is joined to the job it holds, asking RunPod only about running jobs it cannot place", async () => {
  const { listWorkers, updates, statusCalls } = build({
    jobs: [
      job({ id: "job-known", workerId: "w-known", runpodRequestId: "req-1" }),
      job({ id: "job-asked", runpodRequestId: "req-2", type: "preview", workflowName: "Ava" }),
      job({ id: "job-queued", status: "queued", runpodRequestId: "req-3" }),
    ],
    statusByRequest: { "req-2": { workerId: "w-asked" } },
  });

  const pool = await listWorkers("lora_train", NOW);

  assert.deepEqual(statusCalls, ["req-2"], "a known worker and a queued job are never asked about");
  assert.deepEqual(updates, [{ id: "job-asked", workerId: "w-asked" }], "the answer is kept for the next poll");
  assert.deepEqual(
    pool.workers.map((worker) => [worker.id, worker.job?.id ?? null, worker.uptimeSeconds, worker.isStale]),
    [
      ["w-known", "job-known", 1800, false],
      ["w-asked", "job-asked", null, false],
      ["w-idle", null, 30, true],
    ],
  );
  assert.deepEqual(pool.workers[1].job, { id: "job-asked", type: "preview", workflowId: "wf-1", workflowName: "Ava" });
  assert.equal(pool.workersMax, 2);
  assert.deepEqual(pool.queue, { inQueue: 2, inProgress: 1 });
  assert.equal(pool.canTerminateWorker, false);
});

test("a status RunPod cannot answer leaves that job unjoined rather than failing the list", async () => {
  const { listWorkers, updates } = build({
    jobs: [job({ id: "job-asked", runpodRequestId: "req-2" })],
    statusByRequest: { "req-2": new Error("timeout") },
    health: null,
  });

  const pool = await listWorkers("lora_train", NOW);

  assert.equal(pool.workers.every((worker) => worker.job === null), true);
  assert.deepEqual(updates, []);
  assert.equal(pool.queue, null, "an unreadable health reads as unknown, not as an empty queue");
});
