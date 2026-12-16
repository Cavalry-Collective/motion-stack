import assert from "node:assert/strict";
import { after, test } from "node:test";

import { addLegacyTarget, buildTestApp, uploadFiles, signIn } from "../helpers/harness.js";
import { readZipEntries } from "../helpers/zip.js";

// Flow: upload path (specs/test-flows.md, flow 2). One test, one ordered step per screen.
// No RunPod image-edit job exists on
// this path at all — uploads arrive already "generated" — so the interesting seam is the
// backend-executed captions job: chunked (CHUNK_SIZE=5 in
// src/modules/dataset/service/run-captions-job.js) and overwrite-protected.

const APP_BASE_URL = "https://studio.test";
const TRAIN_ENDPOINT = "ep-train-test";
const UPLOAD_COUNT = 12;

const app = await buildTestApp({
  envOverrides: {
    APP_BASE_URL,
    RUNPOD_ENDPOINT_LORA_TRAIN: TRAIN_ENDPOINT,
    // E2E covers both SDXL and Flux targets on the Targets screen.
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
  const response = await authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });
  assert.equal(response.statusCode, 200);
  return response;
}

let workflow;
let items;
let handEditedItemId;

test("Upload path: create, upload, caption, train, deliver", async (t) => {
  await t.test("Start & Source — create the workflow and choose upload_dataset", async () => {
    const created = await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Shoot 04 — silk robe", trigger_word: "e2eshot", type: "clothing" },
    });
    assert.equal(created.statusCode, 201);
    workflow = created.json();
    assert.equal(workflow.currentStep, "start");

    // Source is no longer a path step; mode + first real step land together.
    const withMode = await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { source_mode: "upload_dataset", current_step: "upload" },
    });
    assert.equal(withMode.json().sourceMode, "upload_dataset");
    assert.equal(withMode.json().currentStep, "upload");
  });

  await t.test("Upload — a batch of 12 images lands as items already generated", async () => {
    const response = await uploadFiles(
      app,
      cookie,
      `/internal/v1/workflows/${workflow.id}/uploads`,
      Array.from({ length: UPLOAD_COUNT }, (_, index) => ({
        field: "files",
        filename: `shoot04_${String(index + 1).padStart(4, "0")}.png`,
        contentType: "image/png",
        data: png,
      })),
    );
    assert.equal(response.statusCode, 201);
    items = response.json().data;
    assert.equal(items.length, UPLOAD_COUNT);
    assert.ok(items.every((item) => item.status === "generated"));
    assert.ok(items.every((item) => item.caption === null));

    const listRow = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data.find(
      (entry) => entry.id === workflow.id,
    );
    assert.equal(listRow.stepIndex, 2, "upload/captions share the Dataset tab");
  });

  await t.test("Captions — a natural-language job captions all 12 in chunks of 5", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "captions" },
    });

    const response = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/captions`,
      payload: { style: "natural_language", scope: "all", overwrite_edited: false },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().status, "succeeded");
    assert.equal(response.json().progress.total, UPLOAD_COUNT);
    assert.equal(response.json().progress.completed, UPLOAD_COUNT);

    const captioned = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json()
      .data;
    assert.equal(captioned.length, UPLOAD_COUNT);
    // Stored captions are the description alone; the zip prepends the trigger word.
    assert.ok(captioned.every((item) => item.caption && item.caption.length > 0));
    assert.ok(captioned.every((item) => item.captionEdited === false));

    const jobs = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/jobs` })).json().data;
    assert.ok(jobs.some((job) => job.type === "caption" && job.status === "succeeded"));
  });

  await t.test("Captions — hand-editing one caption and re-running with overwrite off preserves it", async () => {
    const [target] = items;
    handEditedItemId = target.id;

    const handEdited = await authed({
      method: "PATCH",
      url: `/internal/v1/items/${target.id}`,
      payload: { caption: "e2eshot, a hand-typed caption describing the silk robe" },
    });
    assert.equal(handEdited.statusCode, 200);
    assert.equal(handEdited.json().captionEdited, true);
    assert.equal(handEdited.json().caption, "e2eshot, a hand-typed caption describing the silk robe");

    const rerun = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/captions`,
      payload: { style: "danbooru", scope: "all", overwrite_edited: false },
    });
    assert.equal(rerun.statusCode, 200);
    assert.equal(rerun.json().progress.total, UPLOAD_COUNT - 1, "the hand-edited item is skipped by default");

    const afterRerun = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json()
      .data;
    const untouched = afterRerun.find((item) => item.id === handEditedItemId);
    assert.equal(
      untouched.caption,
      "e2eshot, a hand-typed caption describing the silk robe",
      "overwrite-protection held across a re-run",
    );
    assert.equal(untouched.captionEdited, true);
    const others = afterRerun.filter((item) => item.id !== handEditedItemId);
    assert.ok(others.every((item) => item.caption && item.caption.length > 0));
    assert.ok(others.every((item) => item.captionEdited === false));
  });

  await t.test("Targets — adding an SDXL and a Flux target", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "targets" },
    });

    const sdxl = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/targets`,
      payload: { checkpoint_id: "sdxl-1.0" },
    });
    assert.equal(sdxl.statusCode, 201);
    // A second target is what a LoRA from before one-checkpoint-per-LoRA holds; training,
    // preview and deliver still serve each of them.
    const krea = await addLegacyTarget(app, { workflowId: workflow.id, workflowName: workflow.name, checkpointId: "flux-1-krea-dev" });
    workflow.targets = [sdxl.json(), krea];
  });

  await t.test("Train — the zip carries every caption trigger-first, the hand-edited one not double-prefixed", async () => {
    const response = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} });
    assert.equal(response.statusCode, 201);
    const { dataset, runs } = response.json();
    assert.equal(dataset.count, UPLOAD_COUNT);
    assert.equal(runs.length, 2);
    workflow.runs = runs;

    const stored = await cradle().storagePort.read(dataset.pathname);
    const entries = await readZipEntries(stored.buffer);

    assert.deepEqual(
      Object.keys(entries).sort(),
      [
        "manifest.json",
        ...Array.from({ length: UPLOAD_COUNT }, (_, index) => {
          const stem = String(index).padStart(3, "0");
          return [`images/${stem}.png`, `images/${stem}.txt`];
        }).flat(),
      ].sort(),
    );
    assert.deepEqual(JSON.parse(entries["manifest.json"].toString()), {
      trigger_word: "e2eshot",
      count: UPLOAD_COUNT,
      resolution: 1024,
    });

    const captions = Array.from({ length: UPLOAD_COUNT }, (_, index) =>
      entries[`images/${String(index).padStart(3, "0")}.txt`].toString(),
    );
    assert.ok(captions.every((caption) => caption.startsWith("e2eshot")));
    assert.ok(
      captions.some((caption) => caption === "e2eshot, a hand-typed caption describing the silk robe"),
      "the hand-edited caption travels through unchanged — the trigger word was not doubled",
    );
    assert.ok(
      captions.every((caption) => !/^e2eshot, e2eshot\b/.test(caption)),
      "no caption ever gets the trigger word prepended twice",
    );
  });

  await t.test("Runs — both targets complete with progress and files", async () => {
    await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { current_step: "runs" } });

    for (const run of workflow.runs) {
      const job = await cradle().jobsRepo.findById(run.jobId);
      await app.inject({
        method: "POST",
        url: `/internal/v1/jobs/${job.id}/progress`,
        headers: { "x-job-secret": job.progressSecret },
        payload: { job_id: job.id, phase: "train", step: 1, total: 2, metrics: { epoch: 1, total_epochs: 2 } },
      });
      await completeJob(job);
    }

    const finished = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })).json().data;
    assert.equal(finished.length, 2);
    assert.ok(finished.every((run) => run.status === "succeeded"));
    assert.ok(finished.every((run) => run.files.length > 0 && run.files.at(-1).final === true));

    // Each finished run brings its test: the default prompts, in plain words, one for
    // likeness and one unseen setting. Training wrote each into the model's format, trigger
    // first, and rendered it at three weights on one seed, sized by the LoRA's effort.
    const detail = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();
    const [likeness, newSetting] = detail.testPromptsDefault;
    assert.equal(detail.testPromptsDefault.length, 2);
    assert.doesNotMatch(likeness, /^e2eshot/);
    const batches = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/previews` })).json().data;
    assert.equal(batches.length, 2);
    for (const batch of batches) {
      assert.equal(batch.request.source, "training");
      // One round per saved checkpoint; the last checkpoint's round is the one checked here.
      const lastEpoch = Math.max(...batch.request.renders.map((render) => render.epoch));
      const renders = batch.request.renders.filter((render) => render.epoch === lastEpoch);
      assert.deepEqual(renders.map((render) => render.lora_weight), [0.6, 0.8, 1.0, 0.6, 0.8, 1.0]);
      assert.equal(new Set(renders.map((render) => render.seed)).size, 1);
      assert.deepEqual(renders.map((render) => render.description), [likeness, likeness, likeness, newSetting, newSetting, newSetting]);
      assert.ok(renders.every((render) => render.prompt.startsWith("e2eshot")));
      assert.ok(renders[0].prompt.toLowerCase().includes(likeness.toLowerCase()));
      assert.ok(renders[3].prompt.toLowerCase().includes(newSetting.toLowerCase()));
      assert.ok(renders.every((render) => render.width === 1024));
    }
  });

  await t.test("Deliver — deliverables reflects both trained targets", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "deliver" },
    });

    const response = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.triggerWord, "e2eshot");
    assert.equal(body.targets.length, 2);
    assert.ok(body.targets.every((target) => target.final?.final === true));

    const listRow = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data.find(
      (entry) => entry.id === workflow.id,
    );
    assert.equal(listRow.stepIndex, 5);
    assert.equal(listRow.stageLine, "Deliver · Deliver");
  });
});
