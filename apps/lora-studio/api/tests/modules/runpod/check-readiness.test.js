import assert from "node:assert/strict";
import test from "node:test";

import { RUNPOD_JOB_POLICIES } from "../../../src/modules/runpod/domain/runpod-port.js";
import { makeCheckReadiness } from "../../../src/modules/runpod/service/check-readiness.js";

test("polls an invalid probe to completion and recognises a dispatchable worker", async () => {
  const calls = [];
  let clock = 0;
  const check = makeCheckReadiness({
    runpodEndpoints: { forKind: async () => "ep-1" },
    runpodPort: {
      health: async () => ({ jobs: { inQueue: 0 } }),
      submit: async (...args) => {
        calls.push(["submit", ...args]);
        return { id: "probe-1", status: "IN_QUEUE" };
      },
      status: async () => ({
        id: "probe-1",
        status: "COMPLETED",
        output: { error: { code: "invalid_input", message: "missing source" } },
      }),
      cancel: async () => calls.push(["cancel"]),
    },
  }, {
    wait: async (milliseconds) => {
      clock += milliseconds;
    },
    now: () => clock,
  });

  const result = await check("qwen_edit");

  assert.equal(result.state, "ready");
  assert.deepEqual(calls[0], [
    "submit",
    "ep-1",
    { readiness_probe: true },
    null,
    { policy: RUNPOD_JOB_POLICIES.readiness },
  ]);
  assert.equal(calls.some(([name]) => name === "cancel"), false);
});

test("cancels a probe that remains queued through its deadline", async () => {
  const calls = [];
  let clock = 0;
  const check = makeCheckReadiness({
    runpodEndpoints: { forKind: async () => "ep-2" },
    runpodPort: {
      health: async () => ({ jobs: { inQueue: 1 } }),
      submit: async () => ({ id: "probe-2", status: "IN_QUEUE" }),
      status: async () => ({ id: "probe-2", status: "IN_QUEUE" }),
      cancel: async (...args) => calls.push(args),
    },
  }, {
    now: () => clock,
    wait: async (milliseconds) => {
      clock += milliseconds;
    },
    pollIntervalMs: 15_000,
  });

  const result = await check("preview");

  assert.equal(result.state, "waiting_for_capacity");
  assert.deepEqual(calls, [["ep-2", "probe-2"]]);
});
