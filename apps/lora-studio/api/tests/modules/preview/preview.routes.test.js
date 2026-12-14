import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import {
  EXAMPLE_CIVITAI_CHECKPOINT,
  addCatalogueCheckpoint,
  buildTestApp,
  localUploadToken,
  signedFileUrl,
  uploadFile,
  signIn,
} from "../../helpers/harness.js";

const EXAMPLE_SDXL_FINETUNE = {
  ...EXAMPLE_CIVITAI_CHECKPOINT,
  id: "example-sdxl-finetune",
  display: "Example SDXL fine-tune",
  hfRepo: "example/sdxl-finetune",
  downloadUrl: null,
};

// Controller-ring contract test for the Preview step. A preview renders a *trained* LoRA,
// so most of this file is about the one precondition that matters: a target with a
// finished run behind it.

const APP_BASE_URL = "https://studio.test";
const TRAIN_ENDPOINT = "ep-train-test";
const PREVIEW_ENDPOINT = "ep-preview-test";

const app = await buildTestApp({
  envOverrides: {
    APP_BASE_URL,
    RUNPOD_ENDPOINT_LORA_TRAIN: TRAIN_ENDPOINT,
    RUNPOD_ENDPOINT_PREVIEW: PREVIEW_ENDPOINT,
    // Flux-target preview contracts need the family flag on.
    ENABLE_FLUX_TRAINING: "true",
  },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });
const cradle = () => app.container.cradle;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function completeJob(job) {
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
  return authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });
}

/** A workflow with one `checkpointId` target; trained to completion unless `train: false`. */
async function seedTrainedWorkflow({ checkpointId = "sdxl-1.0", train = true } = {}) {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Mei — character v1", trigger_word: "me1char", type: "character" },
    })
  ).json();

  for (let index = 0; index < 10; index += 1) {
    await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
      field: "files",
      filename: `shot_${index}.png`,
      contentType: "image/png",
      data: png,
    });
  }
  await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "trigger_only", scope: "all" },
  });

  const target = (
    await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/targets`,
      payload: { checkpoint_id: checkpointId },
    })
  ).json();

  if (!train) return { workflow, target, run: null };

  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();
  await completeJob(await cradle().jobsRepo.findById(runs[0].jobId));

  return { workflow, target, run: await cradle().runsRepo.findById(runs[0].id) };
}

test("a preview is refused until the target has a successful run", async () => {
  const { workflow, target } = await seedTrainedWorkflow({ train: false });

  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: { target_id: target.id, renders: [{ prompt: "me1char, portrait" }] },
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, "NO_TRAINED_LORA");

  // A queued run is not a finished one.
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} });
  const stillQueued = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: { target_id: target.id, renders: [{ prompt: "me1char, portrait" }] },
  });
  assert.equal(stillQueued.statusCode, 409);
});

test("a preview batch sends the exact preview-render contract and records its renders", async () => {
  const { workflow, target, run } = await seedTrainedWorkflow();
  const loraPathname = run.files.at(-1).pathname;

  const submissionsBefore = cradle().runpodPort.submissions.length;
  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: {
      target_id: target.id,
      // A weight sweep: same prompt and seed, three weights — the Preview tab's own shape.
      renders: [0.6, 0.8, 1.0].map((weight) => ({
        prompt: "me1char, RAW photo, portrait",
        lora_weight: weight,
        seed: 11,
      })),
    },
  });
  assert.equal(response.statusCode, 201);
  const batch = response.json();
  assert.equal(batch.status, "queued");

  const [submission] = cradle().runpodPort.submissions.slice(submissionsBefore);
  assert.equal(submission.endpointId, PREVIEW_ENDPOINT);

  const job = await cradle().jobsRepo.findById(batch.jobId);
  assert.deepEqual(submission.input, {
    family: "sdxl",
    base_checkpoint: { id: "sdxl-1.0", hf_repo: "stabilityai/stable-diffusion-xl-base-1.0" },
    lora_url: signedFileUrl(app, loraPathname),
    renders: [0.6, 0.8, 1.0].map((weight) => ({
      prompt: "me1char, RAW photo, portrait",
      lora_weight: weight,
      cfg: 7,
      steps: 30,
      sampler: "dpmpp_2m_karras",
      width: 1024,
      height: 1024,
      negative: "",
      seed: 11,
    })),
    upload: {
      kind: "vercel-blob-client-token",
      prefix: `workflows/${workflow.id}/preview/${batch.id}`,
      access: "public",
      // Local-dir storage: a token this backend signed, against its own protocol mount.
      token: localUploadToken(app, {
        jobId: job.id,
        prefix: `workflows/${workflow.id}/preview/${batch.id}`,
      }),
      api_url: `${APP_BASE_URL}/internal/v1/blob`,
    },
    progress_url: `${APP_BASE_URL}/internal/v1/jobs/${job.id}/progress`,
    progress_secret: job.progressSecret,
  });

  await completeJob(job);

  const listed = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/previews` })
  ).json();
  // The run's own closing samples are the other batch (handle-runpod-webhook.js).
  assert.equal(listed.totalRecords, 2);
  const finished = listed.data.find((entry) => entry.id === batch.id);
  assert.equal(finished.status, "succeeded");
  assert.equal(finished.results.renders.length, 3);
  assert.deepEqual(
    finished.results.renders.map((render) => render.lora_weight),
    [0.6, 0.8, 1.0],
  );
  assert.ok(
    finished.results.renders.every((render) => render.url.startsWith("/internal/v1/files/")),
    "every render carries a loadable URL so the grid needs no second call",
  );
});

test("flux targets drop the negative prompt and reject an SDXL sampler", async () => {
  // FLUX.1 Krea dev is the base of the `krea` family — Flux's prose captions and
  // recipe, its own base model.
  const { workflow, target } = await seedTrainedWorkflow({ checkpointId: "flux-1-krea-dev" });

  const wrongSampler = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: {
      target_id: target.id,
      renders: [{ prompt: "me1char, portrait", sampler: "dpmpp_2m_karras" }],
    },
  });
  assert.equal(wrongSampler.statusCode, 400);
  assert.equal(wrongSampler.json().error.code, "SAMPLER_NOT_SUPPORTED");

  const submissionsBefore = cradle().runpodPort.submissions.length;
  await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: {
      target_id: target.id,
      renders: [{ prompt: "me1char, portrait", negative: "blurry" }],
    },
  });

  const [submission] = cradle().runpodPort.submissions.slice(submissionsBefore);
  assert.equal(submission.input.family, "krea");
  assert.equal(submission.input.renders[0].cfg, 3.5);
  assert.equal(submission.input.renders[0].steps, 28);
  assert.equal(submission.input.renders[0].sampler, "flowmatch");
  assert.equal(
    "negative" in submission.input.renders[0],
    false,
    "FLUX has no negative prompt, so the field is dropped rather than sent as noise",
  );
});

test("a LoRA renders on another checkpoint of its own family, and on no other family", async () => {
  // Training on a family's base model and rendering on one of its fine-tunes is a normal
  // way to work, so the checkpoint the preview loads is separable from the one the LoRA
  // trained on — bounded by the LoRA's architecture, which is fixed at training time.
  const { workflow, target } = await seedTrainedWorkflow({ checkpointId: "sdxl-1.0" });
  await addCatalogueCheckpoint(app, EXAMPLE_SDXL_FINETUNE);

  const submissionsBefore = cradle().runpodPort.submissions.length;
  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: {
      target_id: target.id,
      checkpoint_id: EXAMPLE_SDXL_FINETUNE.id,
      renders: [{ prompt: "me1char, portrait" }],
    },
  });
  assert.equal(response.statusCode, 201);

  const [submission] = cradle().runpodPort.submissions.slice(submissionsBefore);
  assert.deepEqual(submission.input.base_checkpoint, {
    id: EXAMPLE_SDXL_FINETUNE.id,
    hf_repo: EXAMPLE_SDXL_FINETUNE.hfRepo,
  });
  assert.equal(submission.input.family, "sdxl", "the family stays the LoRA's own");

  const stored = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/previews` })
  ).json().data[0];
  assert.equal(
    stored.request.checkpoint_id,
    EXAMPLE_SDXL_FINETUNE.id,
    "the batch records what it rendered on",
  );

  const crossFamily = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: {
      target_id: target.id,
      checkpoint_id: "flux-1-dev",
      renders: [{ prompt: "me1char, portrait" }],
    },
  });
  assert.equal(crossFamily.statusCode, 400);
  assert.equal(crossFamily.json().error.code, "CHECKPOINT_FAMILY_MISMATCH");

  const unknown = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: { target_id: target.id, checkpoint_id: "not-in-the-catalogue", renders: [{ prompt: "me1char, portrait" }] },
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error.code, "CHECKPOINT_UNKNOWN");
  assert.equal(
    cradle().runpodPort.submissions.length,
    submissionsBefore + 1,
    "both refusals happen before a GPU is rented",
  );
});

test("a preview batch is rejected for an unknown target, an oversized batch, or a failed worker", async () => {
  const { workflow, target } = await seedTrainedWorkflow();

  const unknownTarget = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: { target_id: randomUUID(), renders: [{ prompt: "x" }] },
  });
  assert.equal(unknownTarget.statusCode, 404);

  const tooMany = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: {
      target_id: target.id,
      renders: Array.from({ length: 13 }, () => ({ prompt: "x" })),
    },
  });
  assert.equal(tooMany.statusCode, 400);
  assert.equal(tooMany.json().error.code, "VALIDATION_FAILED");

  const batch = (
    await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/previews`,
      payload: { target_id: target.id, renders: [{ prompt: "me1char, portrait" }] },
    })
  ).json();
  const job = await cradle().jobsRepo.findById(batch.jobId);
  const body = await cradle().runpodPort.failAsWorker(job.runpodRequestId, {
    code: "render_failed",
    message: "CUDA out of memory",
  });
  await authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });

  const failed = await cradle().previewBatchesRepo.findById(batch.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.results.error, "render_failed: CUDA out of memory");
});

test("the Civitai token is spliced onto the submitted input only, never onto what is stored", async () => {
  const CIVITAI_TOKEN = "civitai-secret-abc123";
  await authed({
    method: "PATCH",
    url: "/internal/v1/settings",
    payload: { tokens: { civitai: CIVITAI_TOKEN } },
  });

  await addCatalogueCheckpoint(app, EXAMPLE_CIVITAI_CHECKPOINT);
  const { workflow, target } = await seedTrainedWorkflow({ checkpointId: EXAMPLE_CIVITAI_CHECKPOINT.id });
  const submissionsBefore = cradle().runpodPort.submissions.length;
  const created = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: { target_id: target.id, renders: [{ prompt: "me1char, portrait" }] },
  });
  assert.equal(created.statusCode, 201);
  const batch = created.json();

  // What went over the wire carries the credential — the worker cannot download without it.
  const [submission] = cradle().runpodPort.submissions.slice(submissionsBefore);
  assert.ok(
    submission.input.base_checkpoint.url.includes(CIVITAI_TOKEN),
    "the worker is still authorised to download the checkpoint",
  );

  // What was written down does not.
  const job = await cradle().jobsRepo.findById(batch.jobId);
  assert.equal(
    job.payload.input.base_checkpoint.url,
    EXAMPLE_CIVITAI_CHECKPOINT.downloadUrl,
    "the persisted payload keeps the catalog URL",
  );
  assert.ok(!JSON.stringify(job.payload).includes(CIVITAI_TOKEN));

  // preview-render echoes its full effective *submitted* input back as `params`
  // (apps/lora-studio/workers/CONTRACTS.md "`preview-render` → Output"), so the token comes straight back.
  await authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: {
      id: job.runpodRequestId,
      status: "COMPLETED",
      output: {
        renders: [{ pathname: `workflows/${workflow.id}/preview/${batch.id}/r_01.png`, seed: 11, lora_weight: 1 }],
        timings: { load_s: 1, render_s: 2 },
        params: { ...submission.input, upload: undefined },
      },
    },
  });

  const previews = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/previews` });
  assert.ok(
    !JSON.stringify(previews.json()).includes(CIVITAI_TOKEN),
    "a token that is encrypted at rest and masked by GET /settings must not be readable here",
  );
  assert.ok(
    !JSON.stringify((await cradle().jobsRepo.findById(job.id)).result).includes(CIVITAI_TOKEN),
    "nor kept on the job result the webhook persists",
  );

  const [stored] = previews.json().data;
  assert.match(stored.results.params.base_checkpoint.url, /token=REDACTED/);
  assert.equal(stored.results.renders.length, 1, "the rest of the output is untouched");
});

test("Test renders keep the creator's words, are picked for the listing, are rated, and are deleted one at a time or a batch at once, never while rendering", async () => {
  const { workflow, target } = await seedTrainedWorkflow();
  const previewsUrl = `/internal/v1/workflows/${workflow.id}/previews`;
  const deleteRender = (batchId, pathname, workflowId = workflow.id) =>
    authed({
      method: "DELETE",
      url: `/internal/v1/workflows/${workflowId}/previews/${batchId}/renders?pathname=${encodeURIComponent(pathname)}`,
    });
  const deleteBatch = (batchId, workflowId = workflow.id) =>
    authed({ method: "DELETE", url: `/internal/v1/workflows/${workflowId}/previews/${batchId}` });

  const batch = (
    await authed({
      method: "POST",
      url: previewsUrl,
      payload: {
        target_id: target.id,
        renders: [0.6, 0.8].map((weight) => ({ prompt: "me1char, portrait", lora_weight: weight })),
        description: "  a close-up portrait  ",
      },
    })
  ).json();
  // The creator's own words are kept beside the model's prompt.
  assert.equal(batch.request.description, "a close-up portrait");
  assert.deepEqual(batch.listed, []);
  const setListed = (pathnames, batchId = batch.id) =>
    authed({ method: "PUT", url: `${previewsUrl}/${batchId}/listed`, payload: { pathnames } });

  // A queued batch still has a GPU job writing to it.
  const whileQueued = await deleteBatch(batch.id);
  assert.equal(whileQueued.statusCode, 409);
  assert.equal(whileQueued.json().error.code, "PREVIEW_BATCH_RUNNING");
  assert.equal((await deleteRender(batch.id, "anything.png")).json().error.code, "PREVIEW_BATCH_RUNNING");
  assert.equal((await setListed([])).json().error.code, "PREVIEW_BATCH_RUNNING");
  const rate = (payload, batchId = batch.id) => authed({ method: "PUT", url: `${previewsUrl}/${batchId}/ratings`, payload });
  assert.equal((await rate({ pathname: "anything.png", rating: 1, feedback: null })).json().error.code, "PREVIEW_BATCH_RUNNING");

  await completeJob(await cradle().jobsRepo.findById(batch.jobId));
  // The test the finished run started renders too.
  const started = (await authed({ method: "GET", url: previewsUrl })).json().data.find((entry) => entry.request.source === "training");
  await completeJob(await cradle().jobsRepo.findById(started.jobId));
  const listed = (await authed({ method: "GET", url: previewsUrl })).json().data;
  const [first, second] = listed
    .find((entry) => entry.id === batch.id)
    .results.renders.map((render) => render.pathname);
  const trainingBatch = listed.find((entry) => entry.request.source === "training");

  // Scoped to the workflow: another LoRA cannot reach these renders.
  const otherWorkflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Other", trigger_word: "oth3r", type: "character" },
    })
  ).json();
  const elsewhere = await deleteBatch(batch.id, otherWorkflow.id);
  assert.equal(elsewhere.statusCode, 404);
  assert.equal(elsewhere.json().error.code, "PREVIEW_BATCH_NOT_FOUND");
  assert.equal((await deleteRender(batch.id, first, otherWorkflow.id)).statusCode, 404);
  assert.equal((await deleteBatch(batch.id, randomUUID())).json().error.code, "WORKFLOW_NOT_FOUND");
  const unknownRender = await deleteRender(batch.id, "not-in-this-batch.png");
  assert.equal(unknownRender.statusCode, 404);
  assert.equal(unknownRender.json().error.code, "PREVIEW_RENDER_NOT_FOUND");
  const noPathname = await authed({ method: "DELETE", url: `${previewsUrl}/${batch.id}/renders` });
  assert.equal(noPathname.statusCode, 400);

  // Picking for the listing replaces the batch's picks, and only takes its own renders.
  const notHere = await setListed(["not-in-this-batch.png"]);
  assert.equal(notHere.statusCode, 400);
  assert.equal(notHere.json().error.code, "RENDER_NOT_IN_BATCH");
  assert.deepEqual((await setListed([first, second, first])).json().listed, [first, second]);
  assert.equal((await setListed([first], batch.id)).statusCode, 200);
  assert.equal((await authed({ method: "PUT", url: `/internal/v1/workflows/${otherWorkflow.id}/previews/${batch.id}/listed`, payload: { pathnames: [] } })).statusCode, 404);

  // A thumb and an optional note are kept on one render, and come back with the batch.
  assert.deepEqual((await rate({ pathname: first, rating: -1, feedback: "  face too soft " })).json(), { pathname: first, rating: -1, feedback: "face too soft" });
  assert.deepEqual((await rate({ pathname: second, rating: 1, feedback: null })).json(), { pathname: second, rating: 1, feedback: null });
  assert.equal((await rate({ pathname: first, rating: 0, feedback: null })).statusCode, 400);
  assert.equal((await rate({ pathname: first, rating: 1, feedback: "x".repeat(301) })).statusCode, 400);
  assert.equal((await rate({ pathname: "not-in-this-batch.png", rating: 1, feedback: null })).json().error.code, "RENDER_NOT_IN_BATCH");
  const rated = (await authed({ method: "GET", url: previewsUrl })).json().data.find((entry) => entry.id === batch.id);
  assert.deepEqual(rated.ratings, [
    { pathname: first, rating: -1, feedback: "face too soft" },
    { pathname: second, rating: 1, feedback: null },
  ]);
  // Clearing both takes the rating away.
  await rate({ pathname: second, rating: null, feedback: "" });
  assert.deepEqual((await authed({ method: "GET", url: previewsUrl })).json().data.find((entry) => entry.id === batch.id).ratings.map((entry) => entry.pathname), [first]);

  // One render goes, with its file and its rating; the other stays.
  assert.equal((await deleteRender(batch.id, first)).statusCode, 204);
  const kept = (await authed({ method: "GET", url: previewsUrl })).json().data.find((entry) => entry.id === batch.id);
  assert.deepEqual(kept.results.renders.map((render) => render.pathname), [second]);
  assert.deepEqual(kept.listed, [], "a deleted render leaves the listing too");
  assert.deepEqual(kept.ratings, []);
  assert.equal(await cradle().storagePort.read(first), null);
  assert.ok(await cradle().storagePort.read(second));

  // The last render takes its batch with it.
  assert.equal((await deleteRender(batch.id, second)).statusCode, 204);
  assert.equal(await cradle().previewBatchesRepo.findById(batch.id), null);
  assert.equal(await cradle().storagePort.read(second), null);

  // The test a finished run started is an ordinary batch: it goes with its files.
  const trainingFile = trainingBatch.results.renders[0].pathname;
  assert.equal((await deleteBatch(trainingBatch.id)).statusCode, 204);
  assert.equal((await authed({ method: "GET", url: previewsUrl })).json().totalRecords, 0);
  assert.equal(await cradle().storagePort.read(trainingFile), null);
  // A batch recorded from the trainer's own samples, before the test moved to the preview
  // worker, points at the run's files, which Deliver still lists: those stay.
  const sample = await cradle().storagePort.put({ pathname: `workflows/${workflow.id}/runs/r1/samples/final_0.png`, buffer: Buffer.from("png"), contentType: "image/png" });
  const recorded = await cradle().previewBatchesRepo.insert({ workflowId: workflow.id, targetId: target.id, request: { source: "training", renders: [] } });
  await cradle().previewBatchesRepo.update(recorded.id, { status: "succeeded", results: { renders: [{ pathname: sample.locator }] } });
  assert.equal((await deleteBatch(recorded.id)).statusCode, 204);
  assert.ok(await cradle().storagePort.read(sample.locator));
  assert.equal((await deleteBatch(trainingBatch.id)).statusCode, 404);
});
