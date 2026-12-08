import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { buildTestApp, signIn } from "../helpers/harness.js";

// Flow: a job fails and the user reruns or dismisses it (specs/test-flows.md, flow 3).
// Drives the two routes the topbar's jobs menu calls, over HTTP against a real database.
// Which service a re-run dispatches to is proved in modules/jobs/rerun-job.test.js.

const app = await buildTestApp();
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

/** A workflow with one job on it, left in whatever state the caller asks for. */
async function seedJob({ type = "dataset_item", status = "failed", error = "Worker died" } = {}) {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: `Failure ${randomUUID()}`, trigger_word: "fail", type: "character" },
    })
  ).json();

  const { jobsRepo } = app.container.cradle;
  const job = await jobsRepo.insert({
    type,
    workflowId: workflow.id,
    subjectId: randomUUID(),
    webhookSecret: "s1",
    progressSecret: "s2",
  });
  if (status !== "queued") await jobsRepo.update(job.id, { status, error });
  return { workflow, job };
}

const menuIds = async () =>
  (await authed({ method: "GET", url: "/internal/v1/jobs" })).json().data.map((job) => job.id);

test("A job fails and the user reruns or dismisses it", async (t) => {
  await t.test("a failed job stays on the menu, carrying its reason and whether it can be re-run", async () => {
    const { job } = await seedJob();

    const listed = (await authed({ method: "GET", url: "/internal/v1/jobs" })).json().data;
    const row = listed.find((entry) => entry.id === job.id);

    assert.ok(row, "the failure is listed");
    assert.equal(row.status, "failed");
    assert.equal(row.error, "Worker died");
    assert.equal(row.rerunnable, true);
    // The subject and payload are the provider's business, not the topbar's.
    assert.equal(row.subjectId, undefined);
    assert.equal(row.payload, undefined);
  });

  await t.test("a failure leaves the menu by itself once a newer job or a new LoRA is started", async () => {
    const { workflow, job: earlierFailure } = await seedJob();
    assert.ok((await menuIds()).includes(earlierFailure.id), "a fresh failure is listed");

    const { jobsRepo } = app.container.cradle;
    const retry = await jobsRepo.insert({
      type: "dataset_item",
      workflowId: workflow.id,
      subjectId: randomUUID(),
      webhookSecret: "s1",
      progressSecret: "s2",
    });
    let listed = await menuIds();
    assert.ok(!listed.includes(earlierFailure.id), "a newer job clears the earlier failure");
    assert.ok(listed.includes(retry.id), "the newer job itself is listed");

    const { job: laterFailure } = await seedJob();
    assert.ok((await menuIds()).includes(laterFailure.id));
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: `Next ${randomUUID()}`, trigger_word: "next", type: "character" },
    });
    listed = await menuIds();
    assert.ok(!listed.includes(laterFailure.id), "starting a new LoRA clears it too");
    assert.equal((await jobsRepo.findById(laterFailure.id)).status, "failed", "the job keeps its history");
  });

  await t.test("dismissing takes it off the menu and leaves the job itself alone", async () => {
    const { job } = await seedJob();

    const response = await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/dismiss` });

    assert.equal(response.statusCode, 200);
    assert.ok(!(await menuIds()).includes(job.id));
    const { jobsRepo } = app.container.cradle;
    assert.equal((await jobsRepo.findById(job.id)).status, "failed");
  });

  await t.test("dismissing twice is not an error — the second caller wanted the same outcome", async () => {
    const { job } = await seedJob();

    await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/dismiss` });
    const again = await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/dismiss` });

    assert.equal(again.statusCode, 200);
  });

  await t.test("a job that has not failed cannot be dismissed", async () => {
    const { job } = await seedJob({ status: "queued" });

    const response = await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/dismiss` });

    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error.code, "JOB_NOT_FAILED");
    assert.ok((await menuIds()).includes(job.id));
  });

  await t.test("a job id nobody knows is a 404 from both routes", async () => {
    for (const action of ["dismiss", "rerun"]) {
      const response = await authed({
        method: "POST",
        url: `/internal/v1/jobs/${randomUUID()}/${action}`,
      });

      assert.equal(response.statusCode, 404);
      assert.equal(response.json().error.code, "JOB_NOT_FOUND");
    }
  });

  await t.test("a kind with no path back from the menu is refused, and stays listed", async () => {
    const { job } = await seedJob({ type: "publish" });

    const response = await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/rerun` });

    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error.code, "JOB_NOT_RERUNNABLE");
    // Nothing vanishes without being replaced.
    assert.ok((await menuIds()).includes(job.id));
  });
});
