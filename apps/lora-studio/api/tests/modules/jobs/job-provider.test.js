import assert from "node:assert/strict";
import { test } from "node:test";

import { providerForJob } from "../../../src/modules/jobs/domain/job-provider.js";

test("every GPU job type reports RunPod, whatever the planner is set to", () => {
  for (const type of ["dataset_item", "dataset_batch", "train", "preview", "reference_edit"]) {
    assert.equal(providerForJob({ type }, { plannerProvider: "gemini" }), "runpod");
  }
});

test("a model-backed job reports the provider the planner is pointed at", () => {
  assert.equal(providerForJob({ type: "caption" }, { plannerProvider: "grok" }), "grok");
  assert.equal(providerForJob({ type: "plan" }, { plannerProvider: "gemini" }), "gemini");
});

test("a publish job reports the destination it is publishing to", () => {
  assert.equal(
    providerForJob({ type: "publish", payload: { destination: "huggingface" } }, { plannerProvider: "grok" }),
    "huggingface",
  );
});

test("a job nothing can be said about reports no provider rather than a guess", () => {
  assert.equal(providerForJob({ type: "publish", payload: null }, { plannerProvider: "grok" }), null);
  assert.equal(providerForJob({ type: "something_new" }, { plannerProvider: "grok" }), null);
});
