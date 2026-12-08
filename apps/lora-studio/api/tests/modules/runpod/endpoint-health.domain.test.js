import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyEndpointHealth } from "../../../src/modules/runpod/domain/endpoint-health.js";

const health = (workers, inQueue = 0) => ({ jobs: { inQueue }, workers });

test("work waiting and no worker rented at all says so — restarting cannot fix it", () => {
  assert.equal(classifyEndpointHealth(health({ ready: 0, running: 0 }, 4)), "no_workers");
});

test("workers available, none running, and a queue waiting is the wedge", () => {
  // The case that used to read as "warm": four slots reporting ready while a job sat
  // queued behind them, which is what left "why is nothing starting?" unanswerable.
  assert.equal(classifyEndpointHealth(health({ ready: 4, idle: 4, running: 0 }, 1)), "stalled");
});

test("no live workers and an empty queue is cold, not stalled", () => {
  assert.equal(classifyEndpointHealth(health({ ready: 0, running: 0 }, 0)), "cold");
});

test("an unhealthy worker counts as no worker at all", () => {
  // A worker in that state cannot pick the queue up, so counting it would hide the fault.
  assert.equal(classifyEndpointHealth(health({ unhealthy: 2 }, 1)), "no_workers");
});

test("a running worker outranks the idle ones beside it", () => {
  assert.equal(classifyEndpointHealth(health({ running: 1, idle: 3 }, 2)), "working");
});

test("workers standing by with no work are warm", () => {
  assert.equal(classifyEndpointHealth(health({ ready: 2, running: 0 })), "warm");
});

test("an endpoint still bringing workers up is starting", () => {
  assert.equal(classifyEndpointHealth(health({ initializing: 1 })), "starting");
});

test("live but entirely throttled is its own state, not cold and not the wedge", () => {
  // Slots exist and no GPU capacity backs them — a bare worker total cannot tell the two
  // apart, and a throttled worker is not refusing work, so restarting would not help.
  assert.equal(classifyEndpointHealth(health({ throttled: 3 }, 1)), "throttled");
});

test("health that could not be read is never guessed at", () => {
  for (const unreadable of [null, undefined, {}, { jobs: { inQueue: 1 } }]) {
    assert.equal(classifyEndpointHealth(unreadable), "unreadable");
  }
});

test("a pool whose worker limit is 0 is disabled, not cold — it can never rent a worker", () => {
  assert.equal(classifyEndpointHealth(health({ ready: 0, running: 0 }, 0), { workersMax: 0 }), "disabled");
  assert.equal(classifyEndpointHealth(null, { workersMax: 0 }), "disabled");
  assert.equal(classifyEndpointHealth(health({ ready: 0, running: 0 }, 0), { workersMax: 4 }), "cold");
});
