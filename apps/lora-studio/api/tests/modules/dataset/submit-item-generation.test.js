import assert from "node:assert/strict";
import test from "node:test";

import { makeSubmitItemGeneration } from "../../../src/modules/dataset/service/submit-item-generation.js";
import {
  RUNPOD_JOB_POLICIES,
  RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE,
} from "../../../src/modules/runpod/domain/runpod-port.js";

test("an unclear RunPod submit stays queued for a late webhook and is not resubmitted", async () => {
  const patches = [];
  const itemUpdates = [];
  const submissions = [];
  const jobsRepo = {
    insert: async () => ({
      id: "00000000-0000-4000-8000-000000000001",
      webhookSecret: "webhook-secret",
      progressSecret: "progress-secret",
    }),
    update: async (id, patch) => {
      patches.push({ id, patch });
      return { id, ...patch };
    },
  };
  const submit = makeSubmitItemGeneration({
    env: { APP_BASE_URL: "https://studio.test" },
    jobsRepo,
    datasetItemsRepo: {
      update: async (...args) => itemUpdates.push(args),
    },
    settingsRepo: { find: async () => ({ defaults: {} }) },
    referencesRepo: { listByWorkflow: async () => [] },
    workflowsRepo: { findById: async () => ({ id: "wf-1", family: "sdxl" }) },
    storagePort: { url: (pathname) => `https://blob.test/${pathname}` },
    runpodPort: {
      submit: async (...args) => {
        submissions.push(args);
        const error = new Error("submission response was lost");
        error.code = RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE;
        throw error;
      },
    },
    runpodEndpoints: { forKind: async () => "ep-qwen" },
    uploadTokenPort: {},
  });

  const result = await submit({
    workflowId: "wf-1",
    item: { id: "item-1", slotId: "S01" },
    sourceLocator: "source.png",
    instruction: "Change the viewpoint.",
    versionNumber: 1,
  });

  assert.equal(result.status, "queued");
  assert.equal(result.payload.submissionOutcome, "unknown");
  assert.deepEqual(result.payload.policy, RUNPOD_JOB_POLICIES.qwen_edit);
  assert.deepEqual(submissions[0][3], { policy: RUNPOD_JOB_POLICIES.qwen_edit });
  assert.equal(patches.length, 1);
  assert.deepEqual(itemUpdates, []);
});
