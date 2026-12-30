import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRefineReference, referencesLocked } from "../../../src/modules/workflows/service/refine-reference.js";

const reference = {
  id: "ref-1",
  workflowId: "wf-1",
  pathname: "workflows/wf-1/references/photo.png",
  thumbnailPathname: null,
};

function workflow(currentStep) {
  return { id: "wf-1", sourceMode: "dataset_expand", currentStep, family: "sdxl" };
}

test("a photo is locked once the LoRA has moved on from its references", () => {
  assert.equal(referencesLocked(workflow("references")), false);
  assert.equal(referencesLocked(workflow("start")), false);
  assert.equal(referencesLocked(workflow("plan")), true);
  assert.equal(referencesLocked({ currentStep: "upload", sourceMode: "upload_dataset" }), true);
});

test("refine sends the photo and the change to Qwen, and keeps the job when submit is accepted", async () => {
  const updates = [];
  const refine = makeRefineReference({
    env: { APP_BASE_URL: "https://app.test" },
    referencesRepo: { findById: async () => reference },
    workflowsRepo: { findById: async () => workflow("references") },
    jobsRepo: {
      listByWorkflow: async () => [],
      insert: async (row) => ({ id: "job-1", ...row, status: "queued", progressSecret: "progress" }),
      update: async (id, patch) => {
        updates.push({ id, patch });
        return { id, ...patch };
      },
    },
    settingsRepo: { find: async () => ({ defaults: {} }) },
    storagePort: { url: (locator) => `https://files.test/${locator}` },
    runpodEndpoints: { forKind: async () => "endpoint-1" },
    runpodPort: { submit: async (_endpoint, input) => {
      assert.equal(input.source_image_url, "https://files.test/workflows/wf-1/references/photo.png");
      assert.equal(input.instruction, "Soften the light");
      assert.equal(input.upload.prefix, "workflows/wf-1/references");
      return { id: "runpod-1", status: "IN_QUEUE" };
    } },
    uploadTokenPort: {},
  });

  const job = await refine("ref-1", { instruction: "  Soften the light  " });
  assert.equal(job.status, "queued");
  assert.equal(updates[0].patch.runpodRequestId, "runpod-1");
});

test("an empty change and a photo already in the dataset are refused before a job exists", async () => {
  let inserted = 0;
  const refine = makeRefineReference({
    env: { APP_BASE_URL: "https://app.test" },
    referencesRepo: { findById: async () => reference },
    workflowsRepo: { findById: async () => workflow("plan") },
    jobsRepo: { listByWorkflow: async () => [], insert: async () => { inserted += 1; } },
    settingsRepo: { find: async () => ({}) },
    storagePort: { url: () => "" },
    runpodEndpoints: { forKind: async () => "endpoint-1" },
    runpodPort: { submit: async () => ({ id: "runpod-1", status: "IN_QUEUE" }) },
    uploadTokenPort: {},
  });

  await assert.rejects(refine("ref-1", { instruction: "   " }), (error) => error.code === "REFERENCE_EDIT_EMPTY");
  await assert.rejects(refine("ref-1", { instruction: "Soften the light" }), (error) => error.code === "REFERENCE_LOCKED");
  assert.equal(inserted, 0);
});

test("a second edit waits until the one already running finishes", async () => {
  const refine = makeRefineReference({
    env: { APP_BASE_URL: "https://app.test" },
    referencesRepo: { findById: async () => reference },
    workflowsRepo: { findById: async () => workflow("references") },
    jobsRepo: {
      listByWorkflow: async () => [{ type: "reference_edit", subjectId: "ref-1", status: "running" }],
      insert: async () => { throw new Error("should not insert"); },
    },
    settingsRepo: { find: async () => ({}) },
    storagePort: { url: () => "" },
    runpodEndpoints: { forKind: async () => "endpoint-1" },
    runpodPort: { submit: async () => ({}) },
    uploadTokenPort: {},
  });

  await assert.rejects(refine("ref-1", { instruction: "Soften the light" }), (error) => error.code === "REFERENCE_EDIT_IN_PROGRESS");
});
