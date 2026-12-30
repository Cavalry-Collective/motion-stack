import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { asValue } from "awilix";
import { getPayloadFromClientToken } from "@vercel/blob/client";

import { buildApp } from "../../../src/app.js";
import { TERMINAL_JOB_STATUSES } from "../../../src/modules/jobs/domain/job.js";
import { makeVercelBlobUploadTokens } from "../../../src/modules/storage/repo/vercel-blob.upload-tokens.js";
import { GENERATE_CLIENT_TOKEN_EVENT } from "../../../src/modules/storage/domain/upload-token-port.js";
import { buildTestApp, testEnv, uploadFile, signIn } from "../../helpers/harness.js";

// The three callback routes RunPod and the GPU workers use. None of them is reached with
// a session cookie in this file — that is the point: they are gated by the owning job's
// own secret (shared/aspects/auth.js allowlist).

const APP_BASE_URL = "https://studio.test";

const app = await buildTestApp({
  envOverrides: { APP_BASE_URL, RUNPOD_ENDPOINT_QWEN_EDIT: "ep-qwen-test" },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });
const cradle = () => app.container.cradle;
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An expanded single-slot workflow: one dataset item with one job in flight. */
async function seedInFlightItem() {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: `Callback subject ${randomUUID()}`, trigger_word: "cb", type: "character" },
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
  const job = await openJobFor(workflow.id, item.id);
  return { workflow, item, job };
}

/**
 * The open job covering this item. Expand submits one `dataset_batch` job naming its rows
 * in `payload.itemIds`; a Review refine submits a `dataset_item` job that is the item's
 * own subject. Both are "the job this item is waiting on", so both are matched here.
 */
async function openJobFor(workflowId, itemId) {
  const jobs = await cradle().jobsRepo.listByWorkflow(workflowId);
  return jobs.find(
    (job) =>
      !TERMINAL_JOB_STATUSES.includes(job.status) &&
      (job.subjectId === itemId || (job.payload?.itemIds ?? []).includes(itemId)),
  );
}

/** The part of a worker body that belongs to one item, whichever job shape produced it. */
const resultFor = (body, itemId) =>
  body.output.items ? body.output.items.find((entry) => entry.item_id === itemId) : body.output;

const deliverWebhook = (job, body, secret = job.webhookSecret) =>
  app.inject({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(secret)}`,
    payload: body,
  });

test("a successful webhook appends a version, points the item at it, and closes the job", async () => {
  const { workflow, item, job } = await seedInFlightItem();
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);

  const response = await deliverWebhook(job, body);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "succeeded", applied: true });

  const result = resultFor(body, item.id);
  const stored = await cradle().jobsRepo.findById(job.id);
  assert.equal(stored.status, "succeeded");
  assert.equal(stored.error, null);
  assert.deepEqual(stored.result, body.output, "the whole worker body is kept on the job");

  const [current] = (
    await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` })
  ).json().data;
  assert.equal(current.pathname, result.pathname);
  assert.equal(Number(current.seed), result.seed, "the worker's effective seed is what is recorded");
  assert.equal(current.params.instruction, job.payload.input.items[0].instruction);

  const [listed] = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })
  ).json().data;
  assert.equal(listed.status, "generated");
  assert.equal(listed.error, null);

  const file = await authed({ method: "GET", url: listed.url });
  assert.equal(file.statusCode, 200, "the bytes the stub worker uploaded are really there");
});

test("a redelivered webhook is acknowledged without applying anything twice", async () => {
  const { item, job } = await seedInFlightItem();
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);

  await deliverWebhook(job, body);
  const replay = await deliverWebhook(job, body);

  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.json(), { status: "succeeded", applied: false });

  const versions = (
    await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` })
  ).json();
  assert.equal(versions.totalRecords, 1, "the retry did not append a second version");
});

test("a finished reference edit replaces that photo, and a redelivery leaves the new photo in place", async () => {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: `Reference edit ${randomUUID()}`, trigger_word: "re", type: "character" },
    })
  ).json();
  const uploaded = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "ref.png",
    contentType: "image/png",
    data: png,
  });
  assert.equal(uploaded.statusCode, 201);
  const reference = uploaded.json();

  const submitted = await authed({
    method: "POST",
    url: `/internal/v1/references/${reference.id}/refine`,
    payload: { instruction: "Soften the light" },
  });
  assert.equal(submitted.statusCode, 200);
  assert.equal(submitted.json().webhookSecret, undefined);
  assert.equal(submitted.json().payload, undefined);
  const job = await cradle().jobsRepo.findById(submitted.json().id);
  assert.equal(job.type, "reference_edit");
  assert.equal(job.subjectId, reference.id);

  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
  const response = await deliverWebhook(job, body);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "succeeded", applied: true });

  const replaced = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })
  ).json().references.find((each) => each.id === reference.id);
  assert.notEqual(replaced.url, reference.url);
  assert.equal((await authed({ method: "GET", url: replaced.url })).statusCode, 200);
  assert.equal((await authed({ method: "GET", url: reference.url })).statusCode, 404);

  const replay = await deliverWebhook(job, body);
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.json(), { status: "succeeded", applied: false });
  const kept = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })
  ).json().references.find((each) => each.id === reference.id);
  assert.equal(kept.url, replaced.url);
  assert.equal((await authed({ method: "GET", url: kept.url })).statusCode, 200);
});

test("the webhook records the worker RunPod names, and a body without one is still applied", async () => {
  const named = await seedInFlightItem();
  const namedBody = await cradle().runpodPort.completeAsWorker(named.job.runpodRequestId);
  const response = await deliverWebhook(named.job, { ...namedBody, workerId: "zt2uwdg1wg8rka" });
  assert.equal(response.statusCode, 200);
  assert.equal((await cradle().jobsRepo.findById(named.job.id)).workerId, "zt2uwdg1wg8rka");

  const unnamed = await seedInFlightItem();
  const unnamedBody = await cradle().runpodPort.completeAsWorker(unnamed.job.runpodRequestId);
  assert.equal("workerId" in unnamedBody, false, "the stub worker's body names no worker");
  const plain = await deliverWebhook(unnamed.job, unnamedBody);
  assert.deepEqual(plain.json(), { status: "succeeded", applied: true });
  assert.equal((await cradle().jobsRepo.findById(unnamed.job.id)).workerId, null);
});

test("listing jobs reconciles a completed RunPod request when the webhook never arrived", async () => {
  const { workflow, item, job } = await seedInFlightItem();
  // Worker finished and RunPod would answer COMPLETED on /status, but nothing POSTed
  // the webhook — the state the UI sees as forever-"generating".
  await cradle().runpodPort.completeAsWorker(job.runpodRequestId);

  const listed = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/jobs` });
  assert.equal(listed.statusCode, 200);
  const row = listed.json().data.find((entry) => entry.id === job.id);
  assert.equal(row.status, "succeeded");

  const [datasetItem] = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })
  ).json().data;
  assert.equal(datasetItem.id, item.id);
  assert.equal(datasetItem.status, "generated");
  assert.ok(datasetItem.url, "the reconciled success should point at the uploaded file");
});

test("a webhook with the wrong secret, or for a job that does not exist, is 401 either way", async () => {
  const { job } = await seedInFlightItem();
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);

  const wrongSecret = await deliverWebhook(job, body, "not-the-secret");
  assert.equal(wrongSecret.statusCode, 401);
  assert.equal(wrongSecret.json().error.code, "WEBHOOK_NOT_AUTHORISED");

  const unknownJob = await deliverWebhook({ id: randomUUID(), webhookSecret: job.webhookSecret }, body);
  assert.equal(unknownJob.statusCode, 401);
  assert.equal(unknownJob.json().error.code, "WEBHOOK_NOT_AUTHORISED");

  assert.equal((await cradle().jobsRepo.findById(job.id)).status, "queued", "nothing was applied");
});

test("a worker error object fails the job and the item with the worker's own reason", async () => {
  const { item, job } = await seedInFlightItem();
  const body = await cradle().runpodPort.failAsWorker(job.runpodRequestId, {
    code: "inference_failed",
    message: "CUDA out of memory",
  });

  const response = await deliverWebhook(job, body);
  assert.deepEqual(response.json(), { status: "failed", applied: true });

  assert.equal(
    (await cradle().jobsRepo.findById(job.id)).error,
    "inference_failed: CUDA out of memory",
  );

  const failed = await cradle().datasetItemsRepo.findById(item.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "inference_failed: CUDA out of memory");
  assert.equal(failed.currentVersionId, null, "a failed job never becomes a version");
});

test("RunPod's own failure, a completion with no output, and an unknown status are each handled", async () => {
  const crashed = await seedInFlightItem();
  await deliverWebhook(crashed.job, {
    id: crashed.job.runpodRequestId,
    status: "FAILED",
    error: "worker exited unexpectedly",
  });
  const crashedJob = await cradle().jobsRepo.findById(crashed.job.id);
  assert.equal(crashedJob.status, "failed");
  assert.equal(crashedJob.error, "runpod_failed: worker exited unexpectedly");

  const empty = await seedInFlightItem();
  await deliverWebhook(empty.job, { id: empty.job.runpodRequestId, status: "COMPLETED", output: {} });
  const emptyJob = await cradle().jobsRepo.findById(empty.job.id);
  assert.equal(emptyJob.status, "failed", "a COMPLETED job with no pathname is not a success");
  assert.match(emptyJob.error, /^invalid_output: /);

  const unknown = await seedInFlightItem();
  const response = await deliverWebhook(unknown.job, { status: "SOMETHING_NEW" });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "WEBHOOK_UNKNOWN_STATUS");
  assert.equal((await cradle().jobsRepo.findById(unknown.job.id)).status, "queued");
});

test("regenerating a failed item clears the stale error once the retry succeeds", async () => {
  const { item, job } = await seedInFlightItem();
  await deliverWebhook(job, await cradle().runpodPort.failAsWorker(job.runpodRequestId));

  await authed({ method: "POST", url: `/internal/v1/items/${item.id}/regenerate`, payload: {} });
  const retry = await openJobFor(item.workflowId ?? job.workflowId, item.id);
  await deliverWebhook(retry, await cradle().runpodPort.completeAsWorker(retry.runpodRequestId));

  const recovered = await cradle().datasetItemsRepo.findById(item.id);
  assert.equal(recovered.status, "generated");
  assert.equal(recovered.error, null);
});

test("a regenerate that fails after a prior success stays generated, not failed", async () => {
  const { item, job } = await seedInFlightItem();
  await deliverWebhook(job, await cradle().runpodPort.completeAsWorker(job.runpodRequestId));

  await authed({ method: "POST", url: `/internal/v1/items/${item.id}/regenerate`, payload: {} });
  const retry = await openJobFor(item.workflowId ?? job.workflowId, item.id);
  await deliverWebhook(
    retry,
    await cradle().runpodPort.failAsWorker(retry.runpodRequestId, {
      code: "inference_failed",
      message: "CUDA out of memory",
    }),
  );

  // The original render is still there — the failed regenerate must not report as
  // "failed" (vstack review comments ccudrnb, ck2j4r5), and must not be left stuck on
  // "generating" either, since that would make it un-regenerable.
  const afterFailedRegen = await cradle().datasetItemsRepo.findById(item.id);
  assert.equal(afterFailedRegen.status, "generated");
  assert.equal(afterFailedRegen.error, "inference_failed: CUDA out of memory");
  assert.notEqual(afterFailedRegen.currentVersionId, null, "the prior successful version is untouched");
});

test("progress needs the job's own secret and stops being accepted once the job is done", async () => {
  const { job } = await seedInFlightItem();
  const update = {
    job_id: job.runpodRequestId,
    phase: "infer",
    step: 12,
    total: 28,
    metrics: { loss: 0.081 },
  };
  const post = (secret, headers = {}) =>
    app.inject({
      method: "POST",
      url: `/internal/v1/jobs/${job.id}/progress`,
      headers: { ...(secret ? { "x-job-secret": secret } : {}), ...headers },
      payload: update,
    });

  const unauthenticated = await post(null);
  assert.equal(unauthenticated.statusCode, 401);
  assert.equal(unauthenticated.json().error.code, "JOB_CALLBACK_NOT_AUTHORISED");
  assert.equal((await post("wrong")).statusCode, 401);

  // The webhook secret is RunPod's credential, not the worker's — it must not work here.
  assert.equal((await post(job.webhookSecret)).statusCode, 401);

  const accepted = await post(job.progressSecret);
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(accepted.json(), { recorded: true });
  assert.deepEqual((await cradle().jobsRepo.findById(job.id)).progress, update);

  await deliverWebhook(job, await cradle().runpodPort.completeAsWorker(job.runpodRequestId));
  const late = await post(job.progressSecret);
  assert.deepEqual(late.json(), { recorded: false }, "a finished job stops taking progress");

  const unknownJob = await app.inject({
    method: "POST",
    url: `/internal/v1/jobs/${randomUUID()}/progress`,
    headers: { "x-job-secret": job.progressSecret },
    payload: update,
  });
  assert.equal(unknownJob.statusCode, 401);
});

test("the blob token route accepts exactly the body blob.py posts, and guards the job's own prefix", async () => {
  const { job } = await seedInFlightItem();
  // One upload prefix per item inside the batch, not one for the job.
  const prefix = job.payload.input.items[0].upload.prefix;

  const request = ({ pathname, headers, type = GENERATE_CLIENT_TOKEN_EVENT }) =>
    app.inject({
      method: "POST",
      url: "/internal/v1/blob/token",
      headers: { "content-type": "application/json", ...headers },
      payload: { type, payload: { pathname, clientPayload: null, multipart: true } },
    });

  // A local-dir job is handed a pre-minted, prefix-scoped token rather than the exchange
  // (src/modules/storage/domain/upload-token-port.js), so `token_headers` is not on the
  // input here — but the exchange route still answers, for a worker that asks anyway.
  assert.equal("token_headers" in job.payload.input.items[0].upload, false);
  const workerHeaders = { "x-job-id": job.id, "x-job-secret": job.progressSecret };

  const noSecret = await request({ pathname: `${prefix}/v1.png` });
  assert.equal(noSecret.statusCode, 401);

  const wrongSecret = await request({
    pathname: `${prefix}/v1.png`,
    headers: { ...workerHeaders, "x-job-secret": "nope" },
  });
  assert.equal(wrongSecret.statusCode, 401);

  const otherPrefix = await request({
    pathname: "workflows/somebody-else/items/S01/v1.png",
    headers: workerHeaders,
  });
  assert.equal(otherPrefix.statusCode, 400);
  assert.equal(otherPrefix.json().error.code, "UPLOAD_PATHNAME_NOT_ALLOWED");

  const wrongEvent = await request({
    pathname: `${prefix}/v1.png`,
    headers: workerHeaders,
    type: "blob.upload-completed",
  });
  assert.equal(wrongEvent.statusCode, 400);
  assert.equal(wrongEvent.json().error.code, "VALIDATION_FAILED");

  // Local-dir storage cannot sign a *Vercel* client token, so it signs one against its own
  // protocol mount instead of failing the mint (src/modules/storage/repo/
  // local-dir.upload-tokens.js) — the same token the job input already carries.
  const local = await request({ pathname: `${prefix}/v1.png`, headers: workerHeaders });
  assert.equal(local.statusCode, 200);
  assert.equal(local.json().clientToken, job.payload.input.items[0].upload.token);
});

test("with a Blob store wired up the route answers {clientToken}, the one key blob.py reads", async () => {
  const minted = [];
  const blobApp = await buildApp({
    env: testEnv({ APP_BASE_URL, RUNPOD_ENDPOINT_QWEN_EDIT: "ep-qwen-test" }),
    overrides: {
      uploadTokenPort: asValue({
        mint: async (input) => {
          minted.push(input);
          return "vercel_blob_client_store123_signed";
        },
      }),
    },
  });
  await blobApp.ready();

  const blobCookie = await signIn(blobApp);
  const workflow = (
    await blobApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: blobCookie },
      payload: { name: `Token exchange ${randomUUID()}`, type: "character" },
    })
  ).json();
  const job = await blobApp.container.cradle.jobsRepo.insert({
    type: "dataset_item",
    workflowId: workflow.id,
    payload: { input: { upload: { prefix: "workflows/w1/items/S01" } } },
    webhookSecret: "hook",
    progressSecret: "worker-secret",
  });

  const response = await blobApp.inject({
    method: "POST",
    url: "/internal/v1/blob/token",
    headers: { "content-type": "application/json", "x-job-id": job.id, "x-job-secret": "worker-secret" },
    payload: {
      type: GENERATE_CLIENT_TOKEN_EVENT,
      payload: { pathname: "workflows/w1/items/S01/mei.safetensors", clientPayload: null, multipart: true },
    },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { clientToken: "vercel_blob_client_store123_signed" });
  assert.deepEqual(minted, [
    {
      pathname: "workflows/w1/items/S01/mei.safetensors",
      multipart: true,
      // Passed for the local-dir adapter's benefit; the vercel-blob one ignores both.
      jobId: job.id,
      prefix: "workflows/w1/items/S01",
    },
  ]);

  await blobApp.close();
});

test("the vercel-blob adapter mints tokens with the options CONTRACTS.md requires", async () => {
  const tokens = makeVercelBlobUploadTokens({
    env: { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_teststore_abcdef" },
  });

  const clientToken = await tokens.mint({ pathname: "workflows/w1/runs/r1/mei.safetensors", multipart: true });

  assert.match(clientToken, /^vercel_blob_client_teststore_/);
  const payload = getPayloadFromClientToken(clientToken);
  assert.equal(payload.pathname, "workflows/w1/runs/r1/mei.safetensors");
  assert.equal(payload.addRandomSuffix, false, "the worker echoes the pathname it asked for");
  assert.ok(payload.maximumSizeInBytes > 300 * 1024 * 1024);
  assert.ok(payload.validUntil > Date.now() + 60 * 60 * 1000, "long enough to outlive a training run");
});

test("the jobs list never returns the callback secrets that gate these routes", async () => {
  const { workflow, job } = await seedInFlightItem();

  const [listed] = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/jobs` })
  ).json().data;

  assert.equal(listed.id, job.id);
  assert.equal(listed.webhookSecret, undefined);
  assert.equal(listed.progressSecret, undefined);
  // The payload repeats the progress secret in `progress_secret` and in
  // `upload.token_headers`, and splices the Civitai token into `base_checkpoint.url`.
  assert.equal(listed.payload, undefined);
  assert.ok(!JSON.stringify(listed).includes(job.progressSecret), "no copy of the secret survives anywhere in the view");

  // The test-mode seam is where an out-of-process caller gets them instead.
  const secrets = await authed({ method: "GET", url: `/internal/v1/test/jobs/${job.id}/callback-secrets` });
  assert.equal(secrets.statusCode, 200);
  assert.deepEqual(secrets.json(), { webhookSecret: job.webhookSecret, progressSecret: job.progressSecret });
});

test("the in-flight list names every running job and never leaks a job secret", async () => {
  const { workflow, job } = await seedInFlightItem();

  const { data } = (await authed({ method: "GET", url: "/internal/v1/jobs" })).json();
  const mine = data.find((entry) => entry.id === job.id);

  assert.ok(mine, "the open job is listed");
  assert.equal(mine.workflowId, workflow.id);
  // One row per job, carrying the workflow's name so the menu can say where it belongs.
  assert.equal(mine.workflowName, workflow.name);
  // The shared column list carries the callback secrets; this row is read by the browser.
  assert.equal("webhookSecret" in mine, false);
  assert.equal("progressSecret" in mine, false);
});

test("terminating one job leaves its siblings running", async () => {
  const first = await seedInFlightItem();
  const second = await seedInFlightItem();

  const response = await authed({
    method: "POST",
    url: `/internal/v1/jobs/${first.job.id}/terminate`,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "terminated");

  const { data } = (await authed({ method: "GET", url: "/internal/v1/jobs" })).json();
  assert.equal(
    data.some((entry) => entry.id === first.job.id),
    false,
    "the terminated job drops off the in-flight list",
  );
  assert.ok(
    data.some((entry) => entry.id === second.job.id),
    "the other job is untouched",
  );

  // The item it was writing is released, not left stuck on "generating" for good.
  const item = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${first.workflow.id}/items` })
  ).json().data.find((row) => row.id === first.item.id);
  assert.equal(item.status, "failed");
  // Expand submits a batch, and a batch item stopped before the worker reached it says so.
  assert.equal(item.error, "stopped");
});

test("terminating a job that is already finished is not an error, and terminating an unknown one is", async () => {
  const { job } = await seedInFlightItem();
  await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/terminate` });

  const again = await authed({ method: "POST", url: `/internal/v1/jobs/${job.id}/terminate` });
  assert.equal(again.statusCode, 200, "idempotent — a second press is not a failure");

  const missing = await authed({
    method: "POST",
    url: `/internal/v1/jobs/${randomUUID()}/terminate`,
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "JOB_NOT_FOUND");
});
