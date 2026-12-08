import assert from "node:assert/strict";
import { test } from "node:test";

import { decidePool, intendedLimit, DEFAULT_WORKER_LIMITS } from "../../../src/modules/runpod/domain/pool.js";

test("a pool with any worker limit above 0 is ready, whatever the owner intended", () => {
  assert.equal(decidePool({ current: 4, intended: 4 }), "ready");
  assert.equal(decidePool({ current: 1, intended: 0 }), "ready");
});

test("a pool at 0 that the owner meant to run is restored — RunPod's idle rule lowered it", () => {
  assert.equal(decidePool({ current: 0, intended: 4 }), "restore");
});

test("a pool at 0 that the owner stopped on purpose stays stopped", () => {
  assert.equal(decidePool({ current: 0, intended: 0 }), "disabled");
});

test("the intended limit falls back to the deployed default until the owner sets one", () => {
  assert.equal(intendedLimit({}, "qwen_edit"), DEFAULT_WORKER_LIMITS.qwen_edit);
  assert.equal(intendedLimit(null, "lora_train"), 2);
  assert.equal(intendedLimit({ preview: 0 }, "preview"), 0);
  assert.equal(intendedLimit({ preview: "3" }, "preview"), 2);
});
