import assert from "node:assert/strict";
import { test } from "node:test";

import { isRerunnable, rerunPlanFor } from "../../../src/modules/jobs/domain/job-rerun.js";

const failed = (overrides = {}) => ({
  id: "job-1",
  type: "dataset_item",
  workflowId: "wf-1",
  subjectId: "item-9",
  status: "failed",
  payload: {},
  ...overrides,
});

test("a failed image job re-runs from the dataset item it was generating", () => {
  assert.deepEqual(rerunPlanFor(failed()), { kind: "dataset_item", itemId: "item-9" });
});

test("a failed training job re-runs from the run it belongs to", () => {
  assert.deepEqual(rerunPlanFor(failed({ type: "train", subjectId: "run-4" })), {
    kind: "train",
    runId: "run-4",
  });
});

test("a failed captions job re-runs with the choices it was started with", () => {
  const job = failed({
    type: "caption",
    subjectId: null,
    payload: { style: "booru", scope: "missing", overwrite_edited: false },
  });

  assert.deepEqual(rerunPlanFor(job), {
    kind: "caption",
    workflowId: "wf-1",
    options: { style: "booru", scope: "missing", overwrite_edited: false },
  });
});

test("a job still running is never re-runnable, whatever its type", () => {
  for (const status of ["queued", "running", "succeeded", "terminated"]) {
    assert.equal(isRerunnable(failed({ status })), false);
  }
});

test("publishing is not re-run from here — sending work outward is a decision", () => {
  assert.equal(rerunPlanFor(failed({ type: "publish", subjectId: "pub-1" })), null);
});

test("a batch is repaired item by item from Review images, not restarted whole", () => {
  assert.equal(rerunPlanFor(failed({ type: "dataset_batch", subjectId: null })), null);
});

test("a job whose subject is missing offers nothing rather than a call with no id", () => {
  assert.equal(rerunPlanFor(failed({ subjectId: null })), null);
  assert.equal(rerunPlanFor(failed({ type: "train", subjectId: null })), null);
  assert.equal(rerunPlanFor(failed({ type: "caption", subjectId: null, payload: {} })), null);
});
