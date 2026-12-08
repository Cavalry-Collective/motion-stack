import assert from "node:assert/strict";
import { test } from "node:test";

import { countLiveWorkers } from "../../../src/modules/runpod/domain/runpod-port.js";

test("countLiveWorkers sums every live state and excludes unhealthy", () => {
  assert.equal(countLiveWorkers({ workers: { idle: 1, running: 2, unhealthy: 5 } }), 3);
  assert.equal(countLiveWorkers({ workers: { idle: 0, running: 0 } }), 0);
});

test("countLiveWorkers is null, not zero, when there is nothing to count", () => {
  assert.equal(countLiveWorkers(null), null);
  assert.equal(countLiveWorkers({}), null);
});

// Domain-ring pure-function test (apps/lora-studio/api/CLAUDE.md "Testing the rings" — no
// mocks, no I/O). The shape asserted here is https://docs.runpod.io/serverless
// GET /health: {jobs: {inQueue, ...}, workers: {idle, initializing, ready, running,
// throttled, unhealthy}}.






test("an idle worker is not counted twice — RunPod reports it in `ready` as well", () => {
  // Observed live: four rented workers reported as idle 4 / ready 4, which the topbar
  // was showing as "8 workers up" (vstack review comment ctxrmg8).
  assert.equal(countLiveWorkers({ workers: { idle: 4, ready: 4, running: 0 } }), 4);
  assert.equal(
    countLiveWorkers({ workers: { idle: 1, ready: 1, running: 0, throttled: 1 } }),
    2,
  );
});

test("a busy endpoint still counts every worker it has", () => {
  // Whichever of the two is larger is the honest figure; taking the larger never reports
  // fewer workers than either count alone claims.
  assert.equal(countLiveWorkers({ workers: { idle: 0, ready: 3, running: 2 } }), 5);
  assert.equal(countLiveWorkers({ workers: { idle: 3, ready: 0, running: 1 } }), 4);
});
