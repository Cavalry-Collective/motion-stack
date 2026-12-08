import assert from "node:assert/strict";
import { test } from "node:test";

import {
  makeReconcileInFlightJobs,
  makeReconcileWorkflowJobs,
} from "../../../src/modules/jobs/service/reconcile-runpod-jobs.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Service-ring test (apps/lora-studio/api/CLAUDE.md "Testing the rings" — in-memory fakes of
// the jobsRepo/runpodPort/handleRunpodWebhook ports).

const NOW = Date.parse("2026-08-09T12:00:00Z");
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString();

const job = (overrides = {}) => ({
  id: "job-1",
  workflowId: "wf-1",
  runpodRequestId: "req-1",
  payload: { endpointId: "ep-9" },
  webhookSecret: "secret-1",
  status: "queued",
  // Old enough that the sweep considers it; the per-workflow reconcile ignores this.
  updatedAt: minutesAgo(30),
  ...overrides,
});

function fakeJobsRepo(jobs) {
  const updates = [];
  return {
    updates,
    async listNonTerminalByWorkflow() {
      return jobs;
    },
    async update(id, patch) {
      updates.push({ id, patch });
    },
  };
}

test("a job RunPod has forgotten (404) is resolved as failed, not left queued forever", async () => {
  const jobsRepo = fakeJobsRepo([job()]);
  const runpodPort = {
    async status() {
      throw new AppError("RUNPOD_REQUEST_NOT_FOUND", "gone", { statusCode: 404 });
    },
  };
  const webhookCalls = [];
  const handleRunpodWebhook = async (args) => {
    webhookCalls.push(args);
    return { applied: true };
  };

  const reconcile = makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook });
  const result = await reconcile("wf-1");

  assert.deepEqual(result, { checked: 1, applied: 1 });
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].jobId, "job-1");
  assert.equal(webhookCalls[0].secret, "secret-1");
  assert.equal(webhookCalls[0].body.status, "FAILED");
});

test("a transient status error (unreachable, misconfigured) leaves the job open for the next poll", async () => {
  const jobsRepo = fakeJobsRepo([job()]);
  const runpodPort = {
    async status() {
      throw new Error("ECONNRESET");
    },
  };
  const handleRunpodWebhook = async () => {
    throw new Error("should not be called");
  };

  const reconcile = makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook });
  const result = await reconcile("wf-1");

  assert.deepEqual(result, { checked: 1, applied: 0 });
  assert.deepEqual(jobsRepo.updates, []);
});

test("a non-terminal status change (queued -> running) is mirrored without touching the webhook path", async () => {
  const jobsRepo = fakeJobsRepo([job({ status: "queued" })]);
  const runpodPort = { async status() { return { id: "req-1", status: "IN_PROGRESS" }; } };
  const handleRunpodWebhook = async () => {
    throw new Error("should not be called for a non-terminal status");
  };

  const reconcile = makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook });
  const result = await reconcile("wf-1");

  assert.deepEqual(result, { checked: 1, applied: 1 });
  assert.equal(jobsRepo.updates.length, 2);
  assert.equal(jobsRepo.updates[0].patch.payload.diagnostics[0].runpodState, "IN_PROGRESS");
  assert.deepEqual(jobsRepo.updates[1], { id: "job-1", patch: { status: "running" } });
});

test("a terminal status is applied through the webhook path, reusing its idempotency", async () => {
  const jobsRepo = fakeJobsRepo([job({ status: "running" })]);
  const runpodPort = {
    async status() {
      return { id: "req-1", status: "COMPLETED", output: { pathname: "p.png" } };
    },
  };
  const webhookCalls = [];
  const handleRunpodWebhook = async (args) => {
    webhookCalls.push(args);
    return { applied: true };
  };

  const reconcile = makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook });
  const result = await reconcile("wf-1");

  assert.deepEqual(result, { checked: 1, applied: 1 });
  assert.equal(webhookCalls[0].body.status, "COMPLETED");
  assert.deepEqual(webhookCalls[0].body.output, { pathname: "p.png" });
});

test("jobs with no RunPod request id or endpoint on the payload are not candidates", async () => {
  const jobsRepo = fakeJobsRepo([
    job({ id: "no-request", runpodRequestId: null }),
    job({ id: "no-endpoint", payload: {} }),
  ]);
  const runpodPort = {
    async status() {
      throw new Error("should not be called");
    },
  };

  const reconcile = makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook: async () => ({}) });
  const result = await reconcile("wf-1");

  assert.deepEqual(result, { checked: 0, applied: 0 });
});

test("concurrent reconciles for the same workflow coalesce into one in-flight run", async () => {
  const jobsRepo = fakeJobsRepo([job()]);
  let calls = 0;
  const runpodPort = {
    async status() {
      calls += 1;
      return { id: "req-1", status: "IN_PROGRESS" };
    },
  };

  const reconcile = makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook: async () => ({}) });
  const [first, second] = await Promise.all([reconcile("wf-1"), reconcile("wf-1")]);

  assert.deepEqual(first, second);
  assert.equal(calls, 1);
});

// --- The whole-system sweep behind the topbar's jobs light ---

function fakeSweepRepo(jobs) {
  const transitions = [];
  const updates = [];
  return {
    transitions,
    updates,
    async listNonTerminalAll() {
      return jobs;
    },
    async update(id, patch) {
      updates.push({ id, patch });
    },
    async transitionIfPending(id, patch) {
      transitions.push({ id, patch });
      return { id, ...patch };
    },
  };
}

const sweeper = (jobsRepo, { runpodPort = {}, handleRunpodWebhook = async () => ({}) } = {}) =>
  makeReconcileInFlightJobs({ jobsRepo, runpodPort, handleRunpodWebhook }, { now: () => NOW });

test("a job nothing can report on is failed once it has been silent far too long", async () => {
  // The caption job that sat "running" for five days: it ran inside a request that died,
  // and with no RunPod request id no reconcile could ever reach it.
  const jobsRepo = fakeSweepRepo([
    job({
      id: "caption-ghost",
      type: "caption",
      status: "running",
      runpodRequestId: null,
      payload: {},
      updatedAt: minutesAgo(60 * 24 * 5),
    }),
  ]);

  const result = await sweeper(jobsRepo, {
    runpodPort: {
      async status() {
        throw new Error("nothing to ask — this job never reached RunPod");
      },
    },
  })();

  assert.deepEqual(result, { checked: 1, applied: 1 });
  assert.equal(jobsRepo.transitions.length, 1);
  assert.equal(jobsRepo.transitions[0].id, "caption-ghost");
  assert.equal(jobsRepo.transitions[0].patch.status, "failed");
});

test("a job nothing can report on is left alone while it is still writing progress", async () => {
  const jobsRepo = fakeSweepRepo([
    job({ id: "caption-live", status: "running", runpodRequestId: null, payload: {}, updatedAt: minutesAgo(2) }),
  ]);

  const result = await sweeper(jobsRepo)();

  assert.deepEqual(result, { checked: 0, applied: 0 });
  assert.deepEqual(jobsRepo.transitions, []);
});

test("an orphan another writer closed first is not overwritten", async () => {
  const jobsRepo = fakeSweepRepo([
    job({ id: "raced", status: "running", runpodRequestId: null, payload: {}, updatedAt: minutesAgo(60) }),
  ]);
  // A late webhook or a terminate got there between the read and the write.
  jobsRepo.transitionIfPending = async () => null;

  const result = await sweeper(jobsRepo)();

  assert.deepEqual(result, { checked: 1, applied: 0 });
});

test("only jobs that have gone quiet are asked about, so an active expand is not re-polled", async () => {
  const asked = [];
  const jobsRepo = fakeSweepRepo([
    job({ id: "quiet", runpodRequestId: "req-quiet", updatedAt: minutesAgo(30) }),
    job({ id: "lively", runpodRequestId: "req-lively", updatedAt: minutesAgo(1) }),
  ]);

  const result = await sweeper(jobsRepo, {
    runpodPort: {
      async status(_endpointId, requestId) {
        asked.push(requestId);
        return { id: requestId, status: "IN_PROGRESS" };
      },
    },
  })();

  assert.deepEqual(asked, ["req-quiet"]);
  assert.deepEqual(result, { checked: 1, applied: 1 });
});

test("the sweep throttles itself, so a fast-polling topbar does not rescan on every poll", async () => {
  let scans = 0;
  const jobsRepo = {
    async listNonTerminalAll() {
      scans += 1;
      return [];
    },
  };
  let clock = NOW;
  const sweep = makeReconcileInFlightJobs(
    { jobsRepo, runpodPort: {}, handleRunpodWebhook: async () => ({}) },
    { now: () => clock },
  );

  await sweep();
  clock += 15_000;
  await sweep();
  assert.equal(scans, 1, "a second poll inside the interval rides on the first sweep");

  clock += 20_000;
  await sweep();
  assert.equal(scans, 2, "once the interval has passed the next poll sweeps again");
});
