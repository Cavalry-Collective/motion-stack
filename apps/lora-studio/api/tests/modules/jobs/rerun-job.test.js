import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRerunJob } from "../../../src/modules/jobs/service/rerun-job.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Service-ring tests (apps/lora-studio/api/CLAUDE.md "Testing the rings" — in-memory fakes of
// the jobsRepo port and of the three services that create work). They prove which service
// a re-run dispatches to; the routes' status codes are checked once, in
// tests/flows/failed-job.flow.test.js.

const failedItemJob = {
  id: "job-1",
  type: "dataset_item",
  workflowId: "wf-1",
  subjectId: "item-9",
  status: "failed",
  payload: {},
};

function fakeJobsRepo(job) {
  const dismissed = [];
  return {
    dismissed,
    async findById(id) {
      return job && job.id === id ? job : null;
    },
    async markDismissed(id) {
      dismissed.push(id);
      return job;
    },
  };
}

function services() {
  const calls = [];
  return {
    calls,
    regenerateItem: async (itemId) => calls.push(["regenerateItem", itemId]),
    manageRuns: { requeueRun: async (runId) => calls.push(["requeueRun", runId]) },
    runCaptionsJob: async (workflowId, options) => calls.push(["runCaptionsJob", workflowId, options]),
  };
}

test("re-running an image job regenerates its item and takes the failure off the menu", async () => {
  const jobsRepo = fakeJobsRepo(failedItemJob);
  const deps = services();

  const result = await makeRerunJob({ jobsRepo, ...deps })("job-1");

  assert.deepEqual(deps.calls, [["regenerateItem", "item-9"]]);
  assert.deepEqual(jobsRepo.dismissed, ["job-1"]);
  assert.equal(result.data.rerun, true);
});

test("a training failure requeues its run", async () => {
  const job = { ...failedItemJob, type: "train", subjectId: "run-4" };
  const jobsRepo = fakeJobsRepo(job);
  const deps = services();

  await makeRerunJob({ jobsRepo, ...deps })("job-1");

  assert.deepEqual(deps.calls, [["requeueRun", "run-4"]]);
});

test("a captions failure runs again with the choices it was started with", async () => {
  const job = {
    ...failedItemJob,
    type: "caption",
    subjectId: null,
    payload: { style: "booru", scope: "all", overwrite_edited: true },
  };
  const jobsRepo = fakeJobsRepo(job);
  const deps = services();

  await makeRerunJob({ jobsRepo, ...deps })("job-1");

  assert.deepEqual(deps.calls, [
    ["runCaptionsJob", "wf-1", { style: "booru", scope: "all", overwrite_edited: true }],
  ]);
});

test("a failure that could not be started again stays on the menu", async () => {
  // Nothing must vanish without being replaced: the dismiss only follows accepted work.
  const jobsRepo = fakeJobsRepo(failedItemJob);
  const deps = services();
  deps.regenerateItem = async () => {
    throw new AppError("ITEM_NOT_FOUND", "gone", { statusCode: 404 });
  };

  await assert.rejects(() => makeRerunJob({ jobsRepo, ...deps })("job-1"), /gone/);
  assert.deepEqual(jobsRepo.dismissed, []);
});

test("a job that has not failed cannot be started again", async () => {
  const jobsRepo = fakeJobsRepo({ ...failedItemJob, status: "running" });

  await assert.rejects(
    () => makeRerunJob({ jobsRepo, ...services() })("job-1"),
    (error) => error.code === "JOB_NOT_RERUNNABLE",
  );
});
