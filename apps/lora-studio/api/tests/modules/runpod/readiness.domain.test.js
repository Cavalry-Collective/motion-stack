import assert from "node:assert/strict";
import test from "node:test";

import { classifyReadiness, READINESS_PROBES } from "../../../src/modules/runpod/domain/readiness.js";

test("every submit-capable RunPod kind declares a cheap probe", () => {
  assert.deepEqual(Object.keys(READINESS_PROBES).sort(), ["lora_train", "preview", "qwen_edit"]);
  for (const probe of Object.values(READINESS_PROBES)) assert.equal(probe.input.readiness_probe, true);
});

test("readiness separates ordinary queueing from non-dispatch", () => {
  assert.equal(classifyReadiness({ health: { jobs: { inQueue: 3 } }, status: "IN_QUEUE" }).state, "waiting_for_capacity");
  assert.equal(classifyReadiness({ health: { jobs: { inQueue: 0 } }, status: "IN_QUEUE" }).state, "recovery_needed");
  assert.equal(classifyReadiness({ health: {}, status: "FAILED" }).state, "unavailable");
  assert.equal(
    classifyReadiness({
      health: {},
      status: "COMPLETED",
      output: { error: { code: "invalid_input" } },
    }).state,
    "ready",
  );
  assert.equal(classifyReadiness({ health: {}, status: "COMPLETED", output: {} }).state, "unavailable");
  assert.equal(classifyReadiness({ health: {}, status: "BOGUS" }).state, "unavailable");
});
