import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { buildApp } from "../../../src/app.js";
import { TERMINAL_JOB_STATUSES } from "../../../src/modules/jobs/domain/job.js";
import { buildTestApp, testEnv, uploadFile, signIn } from "../../helpers/harness.js";

// The out-of-process seam onto the RunPod stub (src/modules/runpod/controller/routes.js):
// what the frontend's Playwright run uses to play the worker, since it holds no cradle.
// The gate is the point — the add-on's "unreachable in production" is asserted here, not
// hoped for (add-ons/test-mode/README.md "Verify it fails closed").

const app = await buildTestApp({ envOverrides: { RUNPOD_ENDPOINT_QWEN_EDIT: "ep-qwen-test" } });
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });
const cradle = () => app.container.cradle;
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One expanded slot, so exactly one image-edit job is in flight. */
async function seedInFlightJob() {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: `Worker seam ${randomUUID()}`, trigger_word: "seam", type: "character" },
    })
  ).json();

  await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "ref.png",
    contentType: "image/png",
    data: png,
  });
  await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: { image_count: 1, axes: [{ name: "variation", values: ["v1"] }] },
  });
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });

  // One worker, so the set is one batch job.
  await cradle().settingsRepo.setWorkerLimit("qwen_edit", 1);
  const [item] = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` })
  ).json().data;
  const jobs = await cradle().jobsRepo.listByWorkflow(workflow.id);
  // Matched on the workflow, not on a subject: expand submits one dataset_batch job for
  // every slot at once, and a batch belongs to no single item.
  return {
    workflow,
    item,
    job: jobs.find((job) => !TERMINAL_JOB_STATUSES.includes(job.status)),
  };
}

test("in test mode it plays the worker and returns the body RunPod would POST", async () => {
  const { item, job } = await seedInFlightJob();

  const response = await authed({
    method: "POST",
    url: `/internal/v1/test/jobs/${job.id}/worker-output`,
    payload: {},
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.status, "COMPLETED");
  const [result] = body.output.items;
  assert.ok(result.pathname, "the worker's output file was written and named");
  assert.equal(result.item_id, item.id, "a batch result names the row it belongs to");

  // The route only *produces* the body — the job is untouched until the webhook is
  // delivered, so the caller still exercises the real asynchronous path.
  assert.ok(!TERMINAL_JOB_STATUSES.includes((await cradle().jobsRepo.findById(job.id)).status));

  const delivered = await app.inject({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });
  assert.equal(delivered.statusCode, 200);
  assert.equal((await cradle().jobsRepo.findById(job.id)).status, "succeeded");

  const [current] = (await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` })).json().data;
  assert.equal(current.pathname, result.pathname);
});

test("outcome: failed hands back the error envelope instead", async () => {
  const { job } = await seedInFlightJob();

  const response = await authed({
    method: "POST",
    url: `/internal/v1/test/jobs/${job.id}/worker-output`,
    payload: { outcome: "failed" },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().output.error.code, "inference_failed");
});

test("an unknown job is a 404, not a stub crash", async () => {
  const response = await authed({
    method: "POST",
    url: `/internal/v1/test/jobs/${randomUUID()}/worker-output`,
    payload: {},
  });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error.code, "JOB_NOT_FOUND");
});

test("outside test mode the route does not exist at all", async () => {
  const production = await buildApp({
    env: testEnv({ NODE_ENV: "production", TEST_MODE_SIGNAL: "" }),
  });
  await production.ready();
  try {
    const response = await production.inject({
      method: "POST",
      url: `/internal/v1/test/jobs/${randomUUID()}/worker-output`,
      payload: {},
    });
    // Unauthenticated *and* unrouted: the session guard answers first, and even with a
    // session there is no handler behind it — nothing here can reach the stub.
    assert.ok([401, 404].includes(response.statusCode), `unexpected ${response.statusCode}`);
    assert.notEqual(response.json().error?.code, "JOB_NOT_FOUND");

    const signedIn = await signIn(production);
    const routed = await production.inject({
      method: "POST",
      url: `/internal/v1/test/jobs/${randomUUID()}/worker-output`,
      headers: { cookie: signedIn },
      payload: {},
    });
    assert.equal(routed.statusCode, 404);
    assert.notEqual(routed.json().error?.code, "JOB_NOT_FOUND");

    // The callback-secrets seam is gated by the same switch — it hands out the only
    // credential the webhook and progress routes accept, so it must fail closed too.
    const secrets = await production.inject({
      method: "GET",
      url: `/internal/v1/test/jobs/${randomUUID()}/callback-secrets`,
      headers: { cookie: signedIn },
    });
    assert.equal(secrets.statusCode, 404);
    assert.notEqual(secrets.json().error?.code, "JOB_NOT_FOUND");
  } finally {
    await production.close();
  }
});
