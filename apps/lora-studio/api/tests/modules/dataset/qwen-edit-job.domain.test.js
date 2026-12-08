import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildItemOutputName,
  buildItemUploadPrefix,
  buildQwenEditInput,
  dealAcrossWorkers,
  DEFAULT_EDIT_MODEL,
  DEFAULT_EDIT_NEGATIVE,
  EDIT_MODELS,
  resolveEditModel,
} from "../../../src/modules/dataset/domain/qwen-edit-job.js";

// Pure domain units — no mocks, no I/O (apps/lora-studio/api/CLAUDE.md "Testing the rings").

const callbacks = {
  tokenUrl: "https://studio.test/internal/v1/blob/token",
  tokenHeaders: { "x-job-id": "job-1", "x-job-secret": "s3cret" },
  progressUrl: "https://studio.test/internal/v1/jobs/job-1/progress",
  progressSecret: "s3cret",
};

const build = (overrides = {}) =>
  buildQwenEditInput({
    sourceImageUrl: "https://cdn.test/ref.png",
    instruction: "three-quarter view",
    prefix: "workflows/w1/items/S01",
    outputName: "v1.png",
    callbacks,
    ...overrides,
  });

test("the negative prompt defaults to the anti-drift list, Settings overrides it, and an explicit empty string disables it", () => {
  // No override anywhere: the recommended anti-plastic negative rides along (and with
  // it, Qwen's true CFG — a bare "" would disable guidance entirely).
  assert.equal(build().negative, DEFAULT_EDIT_NEGATIVE);
  assert.ok(DEFAULT_EDIT_NEGATIVE.includes("plastic skin"));

  // Settings owns the studio-wide value; the per-item advanced drawer beats Settings.
  assert.equal(build({ defaults: { edit_negative: "studio negative" } }).negative, "studio negative");
  assert.equal(
    build({ defaults: { edit_negative: "studio negative" }, advanced: { negative: "item negative" } })
      .negative,
    "item negative",
  );

  // An operator who explicitly cleared the field has chosen no CFG — respect it.
  assert.equal(build({ defaults: { edit_negative: "" } }).negative, "");
  assert.equal(build({ advanced: { negative: "" } }).negative, "");
});

test("a slot's versions all land in one folder, numbered in order", () => {
  assert.equal(
    buildItemUploadPrefix({ workflowId: "w1", slotSegment: "S07" }),
    "workflows/w1/items/S07",
  );
  assert.equal(buildItemOutputName(1), "v1.png");
  assert.equal(buildItemOutputName(12), "v12.png");
});

test("images are a square of the family's training resolution, so the worker keeps the source's aspect", () => {
  const square = build({ resolution: 768 });
  assert.equal(square.width, 768);
  assert.equal(square.height, 768);

  // The old Settings size is no longer a setting: a stored row that still carries one
  // changes nothing.
  const stored = build({ resolution: 1024, defaults: { image_size: "1536x1024" } });
  assert.equal(stored.width, 1024);
  assert.equal(stored.height, 1024);
});

test("settings defaults fill in the model, and advanced options override model and size", () => {
  const fromSettings = build({ resolution: 1024, defaults: { edit_model: "qwen-image-edit-2511" } });
  assert.equal(fromSettings.model, "qwen-image-edit-2511");

  const overridden = build({
    resolution: 1024,
    defaults: { edit_model: "qwen-image-edit-2511" },
    advanced: { model: "qwen-image-edit-2511-fp8", width: 512, height: 512 },
  });
  assert.equal(overridden.model, "qwen-image-edit-2511-fp8");
  assert.equal(overridden.width, 512);

  // An edit_model that is no longer in the contract must not be sent on to the worker.
  assert.equal(build({ defaults: { edit_model: "qwen-image-edit-2411" } }).model, "qwen-image-edit-2511-fp8");

  // Pre-2511 Settings aliases still resolve to the current official models.
  assert.equal(
    build({ defaults: { edit_model: "qwen-image-edit-2509-fp8" } }).model,
    "qwen-image-edit-2511-fp8",
  );
  assert.equal(
    build({ defaults: { edit_model: "qwen-image-edit-2509" } }).model,
    "qwen-image-edit-2511",
  );
});

test("seed is sent only when it was pinned, so the worker draws and echoes one otherwise", () => {
  assert.equal("seed" in build(), false);
  assert.equal(build({ advanced: { seed: 0 } }).seed, 0, "seed 0 is a real seed, not an absent one");
  assert.equal(build({ advanced: { seed: 7 } }).seed, 7);
});

test("multi-reference edits carry at most two additional identity references", () => {
  const input = build({
    referenceImageUrls: [
      "https://cdn.test/face.png",
      "https://cdn.test/torso.png",
      "https://cdn.test/extra.png",
    ],
  });
  assert.deepEqual(input.reference_image_urls, [
    "https://cdn.test/face.png",
    "https://cdn.test/torso.png",
  ]);
});

// --- quantisation aliases (specs/007-dataset-start-latency) -----------------------
//
// The alias picks the quantisation scheme, and the scheme decides which GPUs the
// endpoint can rent. The footprints these names imply are asserted worker-side
// (apps/lora-studio/workers/qwen-image-edit/tests/test_handler.py); what matters here is that a stored
// or requested value resolves to something the worker knows.

test("every quantisation alias the worker offers resolves to itself", () => {
  for (const alias of EDIT_MODELS) {
    assert.equal(resolveEditModel(alias), alias);
  }
});

test("the int8 and nf4 aliases are offered, so the endpoint can leave the 48 GB class", () => {
  assert.ok(EDIT_MODELS.includes("qwen-image-edit-2511-int8"));
  assert.ok(EDIT_MODELS.includes("qwen-image-edit-2511-nf4"));
});

test("fp8 stays the default, so widening the list changes nothing until asked", () => {
  assert.equal(DEFAULT_EDIT_MODEL, "qwen-image-edit-2511-fp8");
  assert.equal(build().model, "qwen-image-edit-2511-fp8");
});

test("an advanced per-item model overrides the settings default", () => {
  const input = build({
    defaults: { edit_model: "qwen-image-edit-2511-fp8" },
    advanced: { model: "qwen-image-edit-2511-nf4" },
  });
  assert.equal(input.model, "qwen-image-edit-2511-nf4");
});

test("an alias this backend does not know falls back rather than reaching the worker", () => {
  // A typo or a rolled-back worker must not produce a job that dies on the GPU.
  assert.equal(resolveEditModel("qwen-image-edit-2511-int4"), DEFAULT_EDIT_MODEL);
  assert.equal(resolveEditModel(undefined), DEFAULT_EDIT_MODEL);
});

test("legacy 2509 rows still resolve after the cutover", () => {
  assert.equal(resolveEditModel("qwen-image-edit-2509-fp8"), "qwen-image-edit-2511-fp8");
  assert.equal(resolveEditModel("qwen-image-edit-2509"), "qwen-image-edit-2511");
});

test("a set is dealt across the pool's workers in turn, one batch each", () => {
  const entries = Array.from({ length: 11 }, (_, index) => index);
  assert.deepEqual(dealAcrossWorkers(entries, 4), [[0, 4, 8], [1, 5, 9], [2, 6, 10], [3, 7]]);
  assert.deepEqual(dealAcrossWorkers([0, 1], 4), [[0], [1]], "never an empty batch");
  assert.deepEqual(dealAcrossWorkers(entries, 0), [entries], "a pool with no limit still gets one batch");
  assert.deepEqual(dealAcrossWorkers([], 4), []);
});

test("a Lightning model runs the steps it was distilled for, with no guidance and no negative", () => {
  const eight = build({ defaults: { edit_model: "qwen-image-edit-2511-int8-lightning-8step", edit_negative: "blurry" } });
  assert.deepEqual([eight.steps, eight.cfg, eight.negative], [8, 1, ""]);
  const four = build({ defaults: { edit_model: "qwen-image-edit-2511-int8-lightning-4step" } });
  assert.deepEqual([four.steps, four.cfg, four.negative], [4, 1, ""]);
  // An item's advanced options still win, so one slot can be retried differently.
  const tuned = build({
    defaults: { edit_model: "qwen-image-edit-2511-int8-lightning-8step" },
    advanced: { steps: 12, cfg: 2, negative: "blurry" },
  });
  assert.deepEqual([tuned.steps, tuned.cfg, tuned.negative], [12, 2, "blurry"]);
  // Undistilled models keep the guided defaults.
  const plain = build({ defaults: { edit_model: "qwen-image-edit-2511-int8" } });
  assert.deepEqual([plain.steps, plain.cfg, plain.negative], [20, 4, DEFAULT_EDIT_NEGATIVE]);
});
