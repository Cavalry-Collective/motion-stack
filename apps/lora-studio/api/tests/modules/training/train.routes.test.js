import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { FAMILY_DEFAULTS, withBudgetRepeats } from "../../../src/modules/training/domain/training-params.js";
import {
  EXAMPLE_CIVITAI_CHECKPOINT,
  addCatalogueCheckpoint,
  addLegacyTarget,
  buildTestApp,
  localUploadToken,
  signedFileUrl,
  uploadFile,
  signIn,
} from "../../helpers/harness.js";
import { readZipEntries } from "../../helpers/zip.js";

// Controller-ring contract test for the Train step. In test mode the RunPod port is the
// in-process stub, so the wizard's asynchrony is real: jobs are submitted here and
// completed through the webhook route, exactly as they would be in production.

const APP_BASE_URL = "https://studio.test";
const QWEN_ENDPOINT = "ep-qwen-test";
const TRAIN_ENDPOINT = "ep-train-test";

const app = await buildTestApp({
  envOverrides: {
    APP_BASE_URL,
    RUNPOD_ENDPOINT_QWEN_EDIT: QWEN_ENDPOINT,
    RUNPOD_ENDPOINT_LORA_TRAIN: TRAIN_ENDPOINT,
    // These contracts exercise Flux targets; production keeps Flux off by default.
    ENABLE_FLUX_TRAINING: "true",
  },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });
const cradle = () => app.container.cradle;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Plays the worker: writes the output file(s), then delivers RunPod's webhook. */
async function completeJob(job) {
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
  return authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });
}

/**
 * A workflow whose dataset is finished: `imageCount` uploaded items, every one generated
 * and captioned. Upload mode rather than expand, because a train test cares about the
 * dataset's *state*, not about how it got there — and uploads reach that state in one call.
 */
async function seedCaptionedWorkflow({
  imageCount = 10,
  name = "Mei — character v1",
  family,
} = {}) {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name, trigger_word: "me1char", type: "character", ...(family ? { family } : {}) },
    })
  ).json();

  for (let index = 0; index < imageCount; index += 1) {
    await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
      field: "files",
      filename: `shot_${String(index).padStart(3, "0")}.png`,
      contentType: "image/png",
      data: png,
    });
  }

  await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "natural_language", scope: "all" },
  });

  return workflow;
}

const addTarget = (workflowId, payload) =>
  authed({ method: "POST", url: `/internal/v1/workflows/${workflowId}/targets`, payload });

test("the checkpoint catalog is served with the per-family defaults the Targets screen shows", async () => {
  const response = await authed({ method: "GET", url: "/internal/v1/checkpoints" });
  assert.equal(response.statusCode, 200);

  const { data, defaults } = response.json();
  // A fresh install offers each family's plain base model, and nothing else.
  assert.deepEqual(
    data.map(({ id, family, base }) => ({ id, family, base })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "flux-1-dev", family: "flux", base: true },
      { id: "flux-1-krea-dev", family: "krea", base: true },
      { id: "sdxl-1.0", family: "sdxl", base: true },
    ],
  );
  // Each checkpoint links to its Hugging Face page.
  for (const checkpoint of data) {
    assert.match(checkpoint.pageUrl, /^https:\/\/huggingface\.co\//, checkpoint.id);
  }
  assert.equal(defaults.sdxl.epochs, 10);
  assert.equal(defaults.flux.epochs, 10);
  // The picker gets public metadata, never where or how the worker downloads a model.
  assert.ok(data.every((checkpoint) => !("hfRepo" in checkpoint) && !("downloadUrl" in checkpoint)));
});

test("targets CRUD derives family, params and output name, and keeps one target per LoRA", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, name: "Mei — character v1" });

  const created = await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  assert.equal(created.statusCode, 201);
  const target = created.json();
  assert.equal(target.family, "sdxl");
  assert.equal(target.checkpointDisplay, "SDXL 1.0 base");
  assert.equal(target.outputName, "mei_character_v1_sdxl");
  assert.equal(target.params.epochs, 10);
  assert.equal(target.params.scheduler, "constant");

  // Choosing another checkpoint before training replaces the one chosen, rather than
  // adding a second LoRA to train.
  const krea = (await addTarget(workflow.id, { checkpoint_id: "flux-1-krea-dev" })).json();
  assert.equal(krea.family, "krea");
  assert.equal(krea.outputName, "mei_character_v1_krea");
  assert.equal(krea.params.network_dim, 16);
  const afterSwitch = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/targets` })).json();
  assert.deepEqual(afterSwitch.data.map((each) => each.checkpointId), ["flux-1-krea-dev"]);

  const back = (await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" })).json();

  const mismatched = await addTarget(workflow.id, { checkpoint_id: "flux-1-dev", family: "sdxl" });
  assert.equal(mismatched.statusCode, 400);
  assert.equal(mismatched.json().error.code, "CHECKPOINT_FAMILY_MISMATCH");

  // A patch changes only what it names; everything else keeps the value already saved.
  const patched = (
    await authed({
      method: "PATCH",
      url: `/internal/v1/targets/${back.id}`,
      payload: { params: { epochs: 12 }, output_name: "mei_v2_sdxl" },
    })
  ).json();
  assert.equal(patched.params.epochs, 12);
  assert.equal(patched.params.network_dim, 16);
  assert.equal(patched.outputName, "mei_v2_sdxl");

  const outOfRange = await authed({
    method: "PATCH",
    url: `/internal/v1/targets/${back.id}`,
    payload: { params: { epochs: 500 } },
  });
  assert.equal(outOfRange.statusCode, 400);

  const saveEvery = await authed({
    method: "PATCH",
    url: `/internal/v1/targets/${back.id}`,
    payload: { params: { save_every: 40 } },
  });
  assert.equal(saveEvery.statusCode, 400);
  assert.equal(saveEvery.json().error.code, "SAVE_EVERY_TOO_LARGE");

  assert.equal(target.checkpointId, back.checkpointId);
  assert.equal((await authed({ method: "DELETE", url: `/internal/v1/targets/${back.id}` })).statusCode, 204);
  assert.equal(
    (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/targets` })).json().data.length,
    0,
  );
});

test("a trained checkpoint cannot be swapped for another", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, name: "Locked target" });
  await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} });

  const swapped = await addTarget(workflow.id, { checkpoint_id: "flux-1-krea-dev" });
  assert.equal(swapped.statusCode, 409);
  assert.equal(swapped.json().error.code, "TARGET_LOCKED");
  assert.ok(swapped.json().error.correlationId);
  const listed = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/targets` })).json();
  assert.deepEqual(listed.data.map((each) => each.checkpointId), ["sdxl-1.0"]);
});

test("stopping training frees the choice of checkpoint again", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, name: "Stopped target" });
  await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  const [run] = (await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })).json().runs;
  assert.equal((await authed({ method: "POST", url: `/internal/v1/runs/${run.id}/terminate` })).statusCode, 200);

  // A stopped run left no trained file behind, so nothing is orphaned by switching.
  const switched = await addTarget(workflow.id, { checkpoint_id: "flux-1-krea-dev" });
  assert.equal(switched.statusCode, 201);
  const listed = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/targets` })).json();
  assert.deepEqual(listed.data.map((each) => each.checkpointId), ["flux-1-krea-dev"]);
});

test("train builds the dataset zip exactly per CONTRACTS.md and fans out one job per target", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, name: "Mei — character v1" });
  const sdxl = (await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" })).json();
  // A LoRA from before the one-checkpoint rule can still hold two targets, and train
  // still trains each of them; the API no longer creates a second, so the repo does.
  const krea = await addLegacyTarget(app, { workflowId: workflow.id, workflowName: workflow.name, checkpointId: "flux-1-krea-dev" });

  const submissionsBefore = cradle().runpodPort.submissions.length;
  const response = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} });
  assert.equal(response.statusCode, 201);

  const { dataset, runs } = response.json();
  assert.equal(dataset.count, 10);
  assert.equal(dataset.pathname, `workflows/${workflow.id}/dataset/dataset.zip`);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map((run) => run.runNumber), [1, 1], "run numbers are per target");

  // --- the zip's actual bytes -------------------------------------------------------
  const stored = await cradle().storagePort.read(dataset.pathname);
  const entries = await readZipEntries(stored.buffer);

  assert.deepEqual(
    Object.keys(entries).sort(),
    [
      "manifest.json",
      ...Array.from({ length: 10 }, (_, index) => {
        const stem = String(index).padStart(3, "0");
        return [`images/${stem}.png`, `images/${stem}.txt`];
      }).flat(),
    ].sort(),
  );

  assert.deepEqual(JSON.parse(entries["manifest.json"].toString()), {
    trigger_word: "me1char",
    count: 10,
    resolution: 1024,
  });

  for (let index = 0; index < 10; index += 1) {
    const stem = String(index).padStart(3, "0");
    const caption = entries[`images/${stem}.txt`].toString();
    assert.ok(caption.startsWith("me1char"), `caption ${stem} must lead with the trigger word`);
    assert.ok(entries[`images/${stem}.png`].length > 0, `image ${stem} carries bytes`);
  }

  // --- the golden train payload ------------------------------------------------------
  const submissions = cradle().runpodPort.submissions.slice(submissionsBefore);
  assert.equal(submissions.length, 2);
  assert.ok(submissions.every((submission) => submission.endpointId === TRAIN_ENDPOINT));

  const sdxlRun = runs.find((run) => run.targetId === sdxl.id);
  const sdxlJob = await cradle().jobsRepo.findById(sdxlRun.jobId);
  // The post-training test the trainer renders after its last step (its rules are in
  // training.domain.test.js): two prompts at three weights, 1024 px at Standard effort.
  const { final_samples: finalSamples, ...contract } = submissions[0].input;
  assert.equal(finalSamples.renders.length, 6);
  assert.ok(finalSamples.renders.every((render) => render.width === 1024 && render.height === 1024));
  // Rendered at every saved checkpoint, so Review can compare them.
  assert.equal(finalSamples.every_checkpoint, true);
  assert.deepEqual(contract, {
    dataset_zip_url: signedFileUrl(app, dataset.pathname),
    family: "sdxl",
    base_checkpoint: { id: "sdxl-1.0", hf_repo: "stabilityai/stable-diffusion-xl-base-1.0" },
    trigger_word: "me1char",
    output_name: "mei_character_v1_sdxl",
    // Queue resolves the recipe from Settings → Training rather than sending whatever the
    // target row was born with, so this is the family default until an operator edits it,
    // with repeats set from the photo count.
    params: withBudgetRepeats(FAMILY_DEFAULTS.sdxl, dataset.count),
    upload: {
      kind: "vercel-blob-client-token",
      prefix: `workflows/${workflow.id}/runs/${sdxlRun.id}`,
      access: "public",
      // Local-dir storage: one prefix-scoped token covers every checkpoint and sample the
      // run writes, so there is no token_url exchange on this deployment.
      token: localUploadToken(app, {
        jobId: sdxlJob.id,
        prefix: `workflows/${workflow.id}/runs/${sdxlRun.id}`,
      }),
      api_url: `${APP_BASE_URL}/internal/v1/blob`,
    },
    progress_url: `${APP_BASE_URL}/internal/v1/jobs/${sdxlJob.id}/progress`,
    progress_secret: sdxlJob.progressSecret,
  });
  // seed is optional in the contract: the worker draws one and echoes it back.
  assert.equal("seed" in submissions[0].input, false);

  // Both targets train from the *same* zip — one dataset, N architecture-locked LoRAs.
  const kreaSubmission = submissions.find((submission) => submission.input.family === "krea");
  assert.equal(kreaSubmission.input.dataset_zip_url, submissions[0].input.dataset_zip_url);
  assert.equal(kreaSubmission.input.output_name, "mei_character_v1_krea");
  assert.deepEqual(kreaSubmission.input.base_checkpoint, {
    id: "flux-1-krea-dev",
    hf_repo: "black-forest-labs/FLUX.1-Krea-dev",
  });

  assert.equal(krea.family, "krea");
});

test("train refuses a dataset that is too small, uncaptioned, or has no targets", async () => {
  const small = await seedCaptionedWorkflow({ imageCount: 4 });
  await addTarget(small.id, { checkpoint_id: "sdxl-1.0" });
  const tooSmall = await authed({ method: "POST", url: `/internal/v1/workflows/${small.id}/train`, payload: {} });
  assert.equal(tooSmall.statusCode, 400);
  assert.equal(tooSmall.json().error.code, "DATASET_TOO_SMALL");

  const targetless = await seedCaptionedWorkflow({ imageCount: 10 });
  const noTargets = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${targetless.id}/train`,
    payload: {},
  });
  assert.equal(noTargets.statusCode, 400);
  assert.equal(noTargets.json().error.code, "TARGETS_REQUIRED");

  // Strip one caption back out and the dataset stops being trainable.
  await addTarget(targetless.id, { checkpoint_id: "sdxl-1.0" });
  const [item] = await cradle().datasetItemsRepo.listByWorkflow(targetless.id);
  await cradle().pool.query("UPDATE dataset_items SET caption = NULL WHERE id = $1", [item.id]);
  const uncaptioned = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${targetless.id}/train`,
    payload: {},
  });
  assert.equal(uncaptioned.statusCode, 400);
  assert.equal(uncaptioned.json().error.code, "DATASET_NOT_CAPTIONED");

  assert.equal(
    (await authed({ method: "POST", url: `/internal/v1/workflows/${randomUUID()}/train`, payload: {} })).statusCode,
    404,
  );
});

test("a run moves queued → running → succeeded, recording progress then files", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10 });
  await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();
  const [run] = runs;
  assert.equal(run.status, "queued");

  const job = await cradle().jobsRepo.findById(run.jobId);
  const progress = await app.inject({
    method: "POST",
    url: `/internal/v1/jobs/${job.id}/progress`,
    headers: { "x-job-secret": job.progressSecret },
    payload: {
      job_id: job.id,
      phase: "train",
      step: 600,
      total: 1200,
      metrics: { epoch: 5, total_epochs: 10, loss: 0.081 },
    },
  });
  assert.equal(progress.statusCode, 200);

  const running = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })
  ).json().data[0];
  assert.equal(running.status, "running", "a progress callback is what proves a worker picked the job up");
  assert.deepEqual(running.progress, { epoch: 5, total: 10, loss: 0.081, pct: 50, step: 600, totalSteps: 1200, phase: "train", etaSeconds: null });

  await completeJob(await cradle().jobsRepo.findById(run.jobId));

  const finished = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })
  ).json().data[0];
  assert.equal(finished.status, "succeeded");
  // save_every 2 over 10 epochs → four intermediates plus the final file.
  assert.equal(finished.files.length, 5);
  assert.equal(finished.files.at(-1).final, true);
  assert.equal(finished.files.at(-1).epoch, 10);
  assert.match(finished.files.at(-1).pathname, /mei_character_v1_sdxl\.safetensors$/);
  assert.equal(finished.progress.pct, 100);
  assert.equal(finished.progress.metrics.wall_s, 60);

  // The trainer renders the post-training test after its last step: the first caption and
  // one unseen setting, each at three weights on one seed, ready the moment the run is.
  const submitted = job.payload.input.final_samples.renders;
  assert.equal(submitted.length, 6);
  const previewsUrl = `/internal/v1/workflows/${workflow.id}/previews`;
  const [test] = (await authed({ method: "GET", url: previewsUrl })).json().data;
  assert.equal(test.status, "succeeded");
  assert.equal(test.jobId, null);
  assert.equal(test.request.run_id, run.id);
  assert.equal(test.request.source, "training");
  // The same six renders at each saved checkpoint, oldest first, each labelled with its epoch.
  assert.deepEqual(
    [...new Set(test.request.renders.map((render) => render.epoch))],
    finished.files.map((file) => file.epoch),
  );
  assert.equal(test.results.renders.length, 30);
  assert.ok(test.results.renders.every((render, index) => render.epoch === test.request.renders[index].epoch));
  const lastCheckpoint = test.request.renders.filter((render) => render.epoch === 10);
  assert.deepEqual(lastCheckpoint.map((render) => render.lora_weight), [0.6, 0.8, 1.0, 0.6, 0.8, 1.0]);
  assert.equal(new Set(test.request.renders.map((render) => render.seed)).size, 1);
  assert.ok(lastCheckpoint[0].prompt.startsWith("me1char"));
  // The test prompts are listed in plain words; each render keeps the words it was written from.
  assert.match(lastCheckpoint[3].prompt, /^me1char, walking through a busy night market/i);
  assert.equal(lastCheckpoint[3].description, "Walking through a busy night market, neon signs, candid photo");

  // Training again renders the same prompts on the same test seed and training seed, so the
  // two runs differ only by what training changed. A rated prompt already among them is not repeated.
  const rated = test.results.renders.filter((render) => render.epoch === 10)[3].pathname;
  await authed({ method: "PUT", url: `${previewsUrl}/${test.id}/ratings`, payload: { pathname: rated, rating: -1, reason: "rigid", feedback: null } });
  const again = (await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: { reason: "rigid" } })).json().runs[0];
  const input = (await cradle().jobsRepo.findById(again.jobId)).payload.input;
  // Both test prompts again, on the first test's seed; the rated one was among them.
  assert.deepEqual(
    input.final_samples.renders.map(({ prompt, lora_weight, seed }) => ({ prompt, lora_weight, seed })),
    lastCheckpoint.map(({ prompt, lora_weight }) => ({ prompt, lora_weight, seed: test.request.renders[0].seed })),
  );
  assert.equal(input.seed, finished.progress.seed);
  // A list the creator edits on Train is what the next version renders, in its order.
  await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { test_prompts: ["me1char in the snow"] } });
  assert.equal((await authed({ method: "POST", url: `/internal/v1/runs/${again.id}/terminate` })).statusCode, 200);
  const third = (await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })).json().runs[0];
  const edited = (await cradle().jobsRepo.findById(third.jobId)).payload.input.final_samples.renders;
  assert.deepEqual([...new Set(edited.map((render) => render.prompt))], ["me1char in the snow", rated && test.request.renders[3].prompt]);
});

test("a train job that reports a worker error fails the run with the reason", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10 });
  await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();

  const job = await cradle().jobsRepo.findById(runs[0].jobId);
  const body = await cradle().runpodPort.failAsWorker(job.runpodRequestId, {
    code: "training_failed",
    message: "ai-toolkit exited 1",
  });
  await authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });

  const failed = await cradle().runsRepo.findById(runs[0].id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "training_failed: ai-toolkit exited 1");
});

test("a succeeded run that returned no files is a failure, not a success", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10 });
  await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();

  const job = await cradle().jobsRepo.findById(runs[0].jobId);
  await authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: { id: job.runpodRequestId, status: "COMPLETED", output: { files: [] } },
  });

  const run = await cradle().runsRepo.findById(runs[0].id);
  assert.equal(run.status, "failed");
  assert.match(run.error, /invalid_output/);
});

test("terminate cancels upstream then closes the run; requeue replays the same input on a new run", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10 });
  await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();
  const [run] = runs;

  const terminated = await authed({ method: "POST", url: `/internal/v1/runs/${run.id}/terminate` });
  assert.equal(terminated.statusCode, 200);
  assert.equal(terminated.json().status, "terminated");

  const job = await cradle().jobsRepo.findById(run.jobId);
  assert.equal(job.status, "terminated");
  assert.equal(
    cradle().runpodPort.submissions.find((candidate) => candidate.id === job.runpodRequestId).status,
    "CANCELLED",
    "the in-flight request was cancelled upstream, not only in our own ledger",
  );

  const again = await authed({ method: "POST", url: `/internal/v1/runs/${run.id}/terminate` });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, "RUN_ALREADY_FINISHED");

  const requeued = await authed({ method: "POST", url: `/internal/v1/runs/${run.id}/requeue` });
  assert.equal(requeued.statusCode, 201);
  const second = requeued.json();
  assert.equal(second.runNumber, 2, "a requeue is a new run, not a reset of the old one");
  assert.notEqual(second.id, run.id);

  const secondJob = await cradle().jobsRepo.findById(second.jobId);
  const previousInput = job.payload.input;
  assert.equal(secondJob.payload.input.dataset_zip_url, previousInput.dataset_zip_url);
  assert.deepEqual(secondJob.payload.input.params, previousInput.params);
  assert.equal(
    secondJob.payload.input.upload.prefix,
    `workflows/${workflow.id}/runs/${second.id}`,
    "the replay writes into the new run's own folder",
  );
  assert.equal(secondJob.payload.input.progress_secret, secondJob.progressSecret);

  const stillRunning = await authed({ method: "POST", url: `/internal/v1/runs/${second.id}/requeue` });
  assert.equal(stillRunning.statusCode, 409);
  assert.equal(stillRunning.json().error.code, "RUN_STILL_RUNNING");

  assert.equal(
    (await authed({ method: "POST", url: `/internal/v1/runs/${randomUUID()}/terminate` })).statusCode,
    404,
  );
});

test("a target with runs cannot be deleted out from under them", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10 });
  const target = (await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" })).json();
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} });

  const response = await authed({ method: "DELETE", url: `/internal/v1/targets/${target.id}` });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, "TARGET_HAS_RUNS");
});

test("training again is refused while a run is in flight, and when it would change nothing", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, name: "Double queue" });
  const target = (await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" })).json();
  const train = (payload = {}) => authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload });
  const proposal = (reason) =>
    authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/retrain-proposal?target_id=${target.id}&reason=${reason}` });

  // Nothing to train again before a first version exists.
  assert.equal((await proposal("likeness")).json().error.code, "NO_TRAINED_VERSION");

  const first = await train();
  assert.equal(first.statusCode, 201);
  const [run] = first.json().runs;

  const second = await train();
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().error.code, "TRAINING_ALREADY_RUNNING");

  const runs = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })).json();
  assert.equal(runs.totalRecords, 1, "no second run row, and no second GPU job");

  // Once the first run is finished, the same dataset, parameters and seed are refused: the
  // guard is about paying for nothing, not a one-run-per-target rule.
  await completeJob(await cradle().jobsRepo.findById(run.jobId));
  const same = await train();
  assert.equal(same.statusCode, 400);
  assert.equal(same.json().error.code, "TRAINING_UNCHANGED");

  // A reason proposes its one change, and training again with it carries that change.
  const underfit = (await proposal("likeness")).json();
  assert.equal(underfit.kind, "retrain");
  assert.equal(underfit.version, 2);
  assert.ok(underfit.steps.to > underfit.steps.from);
  assert.equal((await proposal("angle")).json().kind, "dataset");
  assert.equal((await train({ reason: "angle" })).json().error.code, "RETRAIN_NEEDS_DATASET");
  assert.equal((await train({ reason: "other" })).statusCode, 400);
  const before = cradle().runpodPort.submissions.length;
  const again = await train({ reason: "likeness" });
  assert.equal(again.statusCode, 201);
  const [sent] = cradle().runpodPort.submissions.slice(before);
  assert.equal(sent.input.params.repeats, underfit.params.repeats);
  const job = await cradle().jobsRepo.findById(again.json().runs[0].jobId);
  assert.equal(job.payload.training.reason, "likeness");

  // A retrain that fails is retried with the change it was started with.
  await authed({ method: "POST", url: `/internal/v1/runs/${again.json().runs[0].id}/terminate` });
  const retry = await train();
  assert.equal(retry.statusCode, 201);
  const [resent] = cradle().runpodPort.submissions.slice(before + 1);
  assert.equal(resent.input.params.repeats, underfit.params.repeats);
  // The runs list says what each version was trained with, so Train shows the change.
  const listed = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })).json().data;
  const newest = listed.find((each) => each.id === retry.json().runs[0].id);
  assert.equal(newest.trainedWith.reason, "likeness");
  assert.equal(newest.trainedWith.params.repeats, underfit.params.repeats);
});

test("a requeue re-splices the Civitai token, so a rotated token takes effect without a migration", async () => {
  await authed({
    method: "PATCH",
    url: "/internal/v1/settings",
    payload: { tokens: { civitai: "civitai-token-original" } },
  });

  const workflow = await seedCaptionedWorkflow({ imageCount: 10, name: "Token rotation" });
  await addCatalogueCheckpoint(app, EXAMPLE_CIVITAI_CHECKPOINT);
  await addTarget(workflow.id, { checkpoint_id: EXAMPLE_CIVITAI_CHECKPOINT.id });

  const before = cradle().runpodPort.submissions.length;
  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();
  const [first] = cradle().runpodPort.submissions.slice(before);
  assert.match(first.input.base_checkpoint.url, /token=civitai-token-original/);

  // The record we keep of that submission holds the catalog URL, not the credential.
  const job = await cradle().jobsRepo.findById(runs[0].jobId);
  assert.equal(job.payload.input.base_checkpoint.url, EXAMPLE_CIVITAI_CHECKPOINT.downloadUrl);
  assert.ok(!JSON.stringify(job.payload).includes("civitai-token-original"));

  await authed({ method: "POST", url: `/internal/v1/runs/${runs[0].id}/terminate` });
  await authed({
    method: "PATCH",
    url: "/internal/v1/settings",
    payload: { tokens: { civitai: "civitai-token-rotated" } },
  });

  const beforeRequeue = cradle().runpodPort.submissions.length;
  const requeued = await authed({ method: "POST", url: `/internal/v1/runs/${runs[0].id}/requeue` });
  assert.equal(requeued.statusCode, 201);

  const [replayed] = cradle().runpodPort.submissions.slice(beforeRequeue);
  assert.match(
    replayed.input.base_checkpoint.url,
    /token=civitai-token-rotated/,
    "the requeue authorises with the token that is current now, not the one from the first submit",
  );
  assert.ok(!replayed.input.base_checkpoint.url.includes("civitai-token-original"));

  // Everything else about the replay is unchanged — same dataset, same params.
  assert.equal(replayed.input.dataset_zip_url, first.input.dataset_zip_url);
  assert.deepEqual(replayed.input.params, first.input.params);
});

test("a target with no checkpoint starts from the base model of the workflow's family", async () => {
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, family: "sdxl" });

  const created = await addTarget(workflow.id, {});

  assert.equal(created.statusCode, 201);
  const target = created.json();
  assert.equal(target.checkpointId, "sdxl-1.0");
  assert.equal(target.checkpointDisplay, "SDXL 1.0 base");
  assert.equal(target.family, "sdxl");
});

test("a workflow refuses a checkpoint from a family it does not train", async () => {
  // Its captions are written in the SDXL form, so a Flux target would train on captions
  // shaped for something else.
  const workflow = await seedCaptionedWorkflow({ imageCount: 10, family: "sdxl" });

  const refused = await addTarget(workflow.id, { checkpoint_id: "flux-1-dev" });

  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error.code, "CHECKPOINT_FAMILY_MISMATCH");
  assert.match(refused.json().error.message, /flux/);
  assert.match(refused.json().error.message, /sdxl/);
});

test("a workflow from before the family existed still takes any enabled checkpoint", async () => {
  // Two workflows in the development database own both an SDXL and a Flux target,
  // because nothing used to stop it. Backfilling must not strand them.
  const workflow = await seedCaptionedWorkflow({ imageCount: 10 });

  const sdxl = await addTarget(workflow.id, { checkpoint_id: "sdxl-1.0" });
  const flux = await addTarget(workflow.id, { checkpoint_id: "flux-1-dev" });

  assert.equal(sdxl.statusCode, 201);
  assert.equal(flux.statusCode, 201);
});
