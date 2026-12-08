import assert from "node:assert/strict";
import { test } from "node:test";

import { makeCycleEndpointWorkers } from "../../../src/modules/runpod/service/cycle-endpoint-workers.js";

// Service-ring test (apps/lora-studio/api/CLAUDE.md "Testing the rings" — in-memory fakes of
// the ports). Poll timing is squeezed to 1ms/1 attempt via the deps so the suite
// stays fast; the polling *behaviour* is what is under test, not real elapsed time.

const fakeEndpointIds = (endpointId) => ({ forKind: async () => endpointId });

/** @param {number} initialWorkersMax @param {{ failingRestores?: number }} [options] */
function fakeAdminPort(initialWorkersMax, { failingRestores = 0 } = {}) {
  const setCalls = [];
  let workersMax = initialWorkersMax;
  let restoresToFail = failingRestores;
  return {
    setCalls,
    async getWorkersMax() {
      return workersMax;
    },
    async setWorkersMax(endpointId, next) {
      setCalls.push(next);
      if (next > 0 && restoresToFail > 0) {
        restoresToFail -= 1;
        throw new Error("RunPod responded with 500.");
      }
      workersMax = next;
    },
  };
}

/** @param {Array<object | Error>} healthSequence one entry per health() call, in order */
function fakeRunpodPort(healthSequence) {
  let index = 0;
  return {
    async health() {
      const next = healthSequence[Math.min(index, healthSequence.length - 1)];
      index += 1;
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

test("drains to 0, confirms empty on the first poll, then restores the original workersMax", async () => {
  const adminPort = fakeAdminPort(3);
  const runpodPort = fakeRunpodPort([
    { jobs: { inQueue: 10 }, workers: { running: 2 } }, // healthBefore
    { jobs: { inQueue: 10 }, workers: { running: 0 } }, // first poll: drained
    { jobs: { inQueue: 10 }, workers: { running: 1 } }, // healthAfter — a fresh worker rented
  ]);
  const cycle = makeCycleEndpointWorkers({
    endpointIds: fakeEndpointIds("ep-9"),
    runpodAdminPort: adminPort,
    runpodPort,
    drainPollIntervalMs: 1,
    drainPollAttempts: 5,
  });

  const result = await cycle("qwen_edit");

  assert.equal(result.endpointId, "ep-9");
  assert.equal(result.workersMaxRestored, 3);
  assert.equal(result.drainConfirmed, true);
  assert.deepEqual(adminPort.setCalls, [0, 3], "drains to 0, then restores to the original 3");
  assert.equal(result.healthBefore.workers.running, 2);
  assert.equal(result.healthAfter.workers.running, 1);
});

test("still restores workersMax when the drain is never confirmed within the poll budget", async () => {
  const adminPort = fakeAdminPort(4);
  const runpodPort = fakeRunpodPort([
    { jobs: { inQueue: 5 }, workers: { running: 1 } },
    { jobs: { inQueue: 5 }, workers: { running: 1 } },
    { jobs: { inQueue: 5 }, workers: { running: 1 } },
  ]);
  const cycle = makeCycleEndpointWorkers({
    endpointIds: fakeEndpointIds("ep-9"),
    runpodAdminPort: adminPort,
    runpodPort,
    drainPollIntervalMs: 1,
    drainPollAttempts: 2,
  });

  const result = await cycle("qwen_edit");

  assert.equal(result.drainConfirmed, false);
  assert.deepEqual(adminPort.setCalls, [0, 4], "still restored — never left parked at 0");
});

test("a health probe that throws is reported as null, not a thrown error", async () => {
  const adminPort = fakeAdminPort(2);
  const runpodPort = fakeRunpodPort([
    new Error("ECONNRESET"),
    { jobs: { inQueue: 1 }, workers: { running: 0 } },
    new Error("ECONNRESET"),
  ]);
  const cycle = makeCycleEndpointWorkers({
    endpointIds: fakeEndpointIds("ep-9"),
    runpodAdminPort: adminPort,
    runpodPort,
    drainPollIntervalMs: 1,
    drainPollAttempts: 3,
  });

  const result = await cycle("qwen_edit");

  assert.equal(result.healthBefore, null);
  assert.equal(result.drainConfirmed, true, "the second poll's real reading still confirms the drain");
  assert.equal(result.healthAfter, null);
});

test("targets the primary endpoint id for the kind, not whatever forKind's failover routing would pick", async () => {
  let requestedKind;
  const endpointIds = {
    async forKind(kind) {
      requestedKind = kind;
      return "ep-primary-only";
    },
  };
  const adminPort = fakeAdminPort(1);
  const runpodPort = fakeRunpodPort([{ jobs: { inQueue: 0 }, workers: {} }]);
  const cycle = makeCycleEndpointWorkers({
    endpointIds,
    runpodAdminPort: adminPort,
    runpodPort,
    drainPollIntervalMs: 1,
    drainPollAttempts: 1,
  });

  const result = await cycle("qwen_edit");

  assert.equal(requestedKind, "qwen_edit");
  assert.equal(result.endpointId, "ep-primary-only");
});

test("a pool already at 0 is refused — draining it would restore it to 0", async () => {
  const adminPort = fakeAdminPort(0);
  const cycle = makeCycleEndpointWorkers({
    endpointIds: fakeEndpointIds("ep-9"),
    runpodAdminPort: adminPort,
    runpodPort: fakeRunpodPort([{ jobs: {}, workers: {} }]),
    drainPollIntervalMs: 1,
    drainPollAttempts: 1,
  });

  await assert.rejects(cycle("qwen_edit"), (error) => {
    assert.equal(error.code, "POOL_ALREADY_STOPPED");
    return true;
  });
  assert.deepEqual(adminPort.setCalls, [], "the limit was never touched");
});

test("a failed restore is retried, and one that keeps failing names the limit to set by hand", async () => {
  const healthy = { jobs: {}, workers: { running: 0 } };
  const cycleWith = (adminPort) =>
    makeCycleEndpointWorkers({
      endpointIds: fakeEndpointIds("ep-9"),
      runpodAdminPort: adminPort,
      runpodPort: fakeRunpodPort([healthy]),
      drainPollIntervalMs: 1,
      drainPollAttempts: 1,
      restoreRetryDelayMs: 1,
    });

  const recovers = fakeAdminPort(4, { failingRestores: 2 });
  const result = await cycleWith(recovers)("qwen_edit");
  assert.equal(result.workersMaxRestored, 4);
  assert.deepEqual(recovers.setCalls, [0, 4, 4, 4], "the third attempt restored it");

  const stuck = fakeAdminPort(4, { failingRestores: 3 });
  await assert.rejects(cycleWith(stuck)("qwen_edit"), (error) => {
    assert.equal(error.code, "POOL_RESTORE_FAILED");
    assert.match(error.message, /Set it to 4/);
    return true;
  });
});
