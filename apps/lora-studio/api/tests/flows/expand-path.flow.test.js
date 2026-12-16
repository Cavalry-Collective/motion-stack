import assert from "node:assert/strict";
import { after, test } from "node:test";

import sharp from "sharp";

import { TERMINAL_JOB_STATUSES } from "../../src/modules/jobs/domain/job.js";
import { DEFAULT_WORKER_LIMITS } from "../../src/modules/runpod/domain/pool.js";
import { badGateway } from "../../src/shared/utils/errors.js";
import { addLegacyTarget, buildTestApp, uploadFile, signIn } from "../helpers/harness.js";
import { readZipEntries } from "../helpers/zip.js";

// Flow: expand path (specs/test-flows.md, flow 1). One test, one ordered step per screen,
// so a failure names the exact step that broke — end to end in test-mode with zero external
// calls. Every helper
// (openJobFor/completeJob/authed) mirrors the pattern already proven in
// tests/modules/dataset/expand.routes.test.js and tests/modules/training/train.routes.test.js
// — this file's job is to chain them across the whole wizard and assert the workflow's
// own step/stage bookkeeping advances alongside the data.

const APP_BASE_URL = "https://studio.test";
const QWEN_ENDPOINT = "ep-qwen-test";
const TRAIN_ENDPOINT = "ep-train-test";
const PREVIEW_ENDPOINT = "ep-preview-test";
const IMAGE_COUNT = 10;
// Every planned slot is an edit, so expand adds the first reference unedited.
const DATASET_COUNT = IMAGE_COUNT + 1;
// Training adds a face crop of each of the two reference photos, three times each.
const TRAINED_COUNT = DATASET_COUNT + 2 * 3;

const app = await buildTestApp({
  envOverrides: {
    APP_BASE_URL,
    RUNPOD_ENDPOINT_QWEN_EDIT: QWEN_ENDPOINT,
    RUNPOD_ENDPOINT_LORA_TRAIN: TRAIN_ENDPOINT,
    RUNPOD_ENDPOINT_PREVIEW: PREVIEW_ENDPOINT,
    // E2E covers both SDXL and Flux targets on the Targets screen.
    ENABLE_FLUX_TRAINING: "true",
  },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });
const cradle = () => app.container.cradle;

// A reference photo sharp can read, so training cuts a real face crop from it.
const portrait = await sharp({ create: { width: 200, height: 300, channels: 3, background: "#b08060" } }).png().toBuffer();

/** The job still in flight for one subject (item, run, or preview batch). */
async function openJobFor(workflowId, subjectId) {
  const jobs = await cradle().jobsRepo.listByWorkflow(workflowId);
  // Expand submits one dataset_batch job naming its rows on the payload; every other job
  // kind is its subject's own. Both count as "the open job for this subject".
  return jobs.find(
    (job) =>
      !TERMINAL_JOB_STATUSES.includes(job.status) &&
      (job.subjectId === subjectId || (job.payload?.itemIds ?? []).includes(subjectId)),
  );
}

/** Plays the worker: writes the output file(s), then delivers RunPod's webhook. */
async function completeJob(job) {
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
  const response = await authed({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });
  assert.equal(response.statusCode, 200, `webhook for job ${job.id} must be accepted`);
  return response;
}

// State threaded across the ordered tests below — this file *is* one long scenario,
// split into named steps only so a failure points at the step that broke.
let workflow;
let references;
let plan;
let items;

test("Expand path: create, plan, expand, caption, train, preview, deliver", async (t) => {
  await t.test("Start — creating a workflow lands on step 1 of 5", async () => {
    const response = await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Mei — character v1", trigger_word: "e2echar", type: "character" },
    });
    assert.equal(response.statusCode, 201);
    workflow = response.json();
    assert.equal(workflow.currentStep, "start");

    const listed = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data;
    const row = listed.find((entry) => entry.id === workflow.id);
    assert.equal(row.stepIndex, 1);
    assert.equal(row.stageLine, "Start · Start");
  });

  await t.test("Clothing — a character keeps the photos' clothing unless the creator picks other clothing", async () => {
    assert.equal(workflow.clothingMode, "keep");
    const patch = (payload) =>
      authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload });

    const undescribed = await patch({ clothing_mode: "custom" });
    assert.equal(undescribed.statusCode, 400);
    assert.equal(undescribed.json().error.code, "CLOTHING_DESCRIPTION_REQUIRED");

    const described = await patch({ clothing_mode: "custom", clothing_description: "a grey hoodie and jeans" });
    assert.equal(described.statusCode, 200);
    assert.equal(described.json().clothingMode, "custom");
    assert.equal(described.json().clothingDescription, "a grey hoodie and jeans");

    // Switching back keeps the description, so picking Custom again restores it.
    const plain = await patch({ clothing_mode: "plain_fitted" });
    assert.equal(plain.json().clothingMode, "plain_fitted");
    assert.equal(plain.json().clothingDescription, "a grey hoodie and jeans");
  });

  await t.test("Source — choosing dataset_expand (mode is set on Start; Source is not a step)", async () => {
    // Source is no longer on the wizard path; mode is chosen on Start, then References.
    const withMode = await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { source_mode: "dataset_expand", current_step: "references" },
    });
    assert.equal(withMode.statusCode, 200);
    assert.equal(withMode.json().sourceMode, "dataset_expand");
    assert.equal(withMode.json().currentStep, "references");

    const listRow = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data.find(
      (entry) => entry.id === workflow.id,
    );
    assert.equal(listRow.stepIndex, 2, "references/plan/review all share the Dataset tab");
    assert.equal(listRow.stageLine, "Dataset · References");
  });

  await t.test("References — uploading two reference images", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "references" },
    });

    references = [];
    for (let index = 0; index < 2; index += 1) {
      const response = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
        field: "file",
        filename: `ref_${index + 1}.png`,
        contentType: "image/png",
        data: portrait,
      });
      assert.equal(response.statusCode, 201);
      assert.equal(response.json().position, index + 1);
      references.push(response.json());
    }

    const state = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();
    assert.equal(state.references.length, 2);
  });

  await t.test("Plan — configuring 10 slots, generating them, and hand-editing one", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "plan" },
    });

    const settings = await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}/plan`,
      payload: {
        image_count: IMAGE_COUNT,
        axes: [{ name: "variation", values: Array.from({ length: IMAGE_COUNT }, (_, i) => `v${i + 1}`) }],
      },
    });
    assert.equal(settings.statusCode, 200);
    assert.equal(settings.json().imageCount, IMAGE_COUNT);

    const generated = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
    assert.equal(generated.statusCode, 200);
    plan = generated.json();
    assert.equal(plan.slots.length, IMAGE_COUNT);
    assert.deepEqual(
      plan.slots.map((slot) => slot.slot_id),
      Array.from({ length: IMAGE_COUNT }, (_, i) => `S${String(i + 1).padStart(2, "0")}`),
    );

    const handEdited = await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01`,
      payload: { instruction: "hand-edited: soft rim light from camera left" },
    });
    assert.equal(handEdited.statusCode, 200);
    const editedSlot = handEdited.json().slots.find((slot) => slot.slot_id === "S01");
    assert.equal(editedSlot.hand_edited, true);
    assert.equal(editedSlot.instruction, "hand-edited: soft rim light from camera left");
    plan = handEdited.json();
  });

  await t.test("Review — a pool the owner stopped refuses Generate before anything is written", async () => {
    await cradle().settingsRepo.setWorkerLimit("qwen_edit", 0);
    await cradle().runpodAdminPort.setWorkersMax(QWEN_ENDPOINT, 0);

    const refused = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` });
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().error.code, "RUNPOD_POOL_DISABLED");
    const left = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json().data;
    assert.equal(left.length, 0);
  });

  await t.test("Review — a pool RunPod lowered is restored, and a refused batch leaves nothing behind", async () => {
    // RunPod's idle rule, not the owner, took the pool to 0: the owner still intends 4.
    await cradle().settingsRepo.setWorkerLimit("qwen_edit", 4);

    const port = cradle().runpodPort;
    const submit = port.submit;
    port.submit = async () => {
      throw badGateway("RUNPOD_SUBMIT_REFUSED", "RunPod refused the job (409).");
    };
    try {
      const refused = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` });
      assert.equal(refused.statusCode, 502);
      assert.equal(refused.json().error.code, "RUNPOD_SUBMIT_REFUSED", "the screen is told why, not just that it failed");
    } finally {
      port.submit = submit;
    }

    assert.equal(await cradle().runpodAdminPort.getWorkersMax(QWEN_ENDPOINT), 4, "the intended limit is back");
    const left = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json().data;
    assert.equal(left.length, 0, "the next Generate starts from a clean dataset");
  });

  await t.test("Review — a plan with an unanswered slot is refused before anything is written", async () => {
    const plans = cradle().plansRepo;
    const stored = await plans.findByWorkflow(workflow.id);
    const slots = stored.slots.map((slot, index) => (index === 1 ? { ...slot, needs_instruction: true } : slot));
    await plans.upsert({ ...stored, slots });
    try {
      const refused = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` });
      assert.equal(refused.statusCode, 400);
      assert.equal(refused.json().error.code, "PLAN_INCOMPLETE");
    } finally {
      await plans.upsert(stored);
    }
  });

  await t.test("Review — expanding the plan into dataset items and completing every generation job", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "review" },
    });

    const submissionsBefore = cradle().runpodPort.submissions.length;
    const expanded = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` });
    assert.equal(expanded.statusCode, 201);
    items = expanded.json().data;
    assert.equal(items.length, DATASET_COUNT);
    // Every image wears the chosen base layer, whether or not the planner or a hand edit
    // wrote the clothing in. The real reference joins the set too, dressed the same way.
    for (const item of items) {
      assert.match(item.instruction ?? "", /^Change the clothing to plain, opaque, fitted athletic wear/, item.slotId);
    }
    const handEditedItem = items.find((item) => item.slotId === "S01");
    assert.match(handEditedItem.instruction, /hand-edited: soft rim light from camera left$/);
    assert.equal(handEditedItem.instruction.match(/Change the clothing to/g).length, 1);
    assert.ok(items.every((item) => item.status === "generating"));

    // The set is shared across the pool's workers: one batch per worker, together
    // carrying an entry per slot and the reference, each item in exactly one batch.
    const submissions = cradle().runpodPort.submissions.slice(submissionsBefore);
    assert.equal(submissions.length, DEFAULT_WORKER_LIMITS.qwen_edit);
    assert.ok(submissions.every((submission) => submission.endpointId === QWEN_ENDPOINT));
    const submittedIds = submissions.flatMap((submission) => submission.input.items.map((entry) => entry.item_id));
    assert.deepEqual([...submittedIds].sort(), items.map((item) => item.id).sort());

    const batches = new Set();
    for (const item of items) batches.add((await openJobFor(workflow.id, item.id))?.id);
    assert.equal(batches.size, DEFAULT_WORKER_LIMITS.qwen_edit, "every item is covered by an open batch");
    for (const jobId of batches) await completeJob(await cradle().jobsRepo.findById(jobId));

    const pathnames = new Set();
    for (const item of items) {
      const versions = (await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` })).json().data;
      assert.equal(versions.length, 1);
      pathnames.add(versions[0].pathname);
    }
    assert.equal(pathnames.size, DATASET_COUNT, "every item's image was written to its own storage location");

    const afterGeneration = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json()
      .data;
    assert.equal(afterGeneration.length, DATASET_COUNT);
    assert.ok(afterGeneration.every((item) => item.status === "generated"));
    // Every image a batch returned was judged against its reference, so each tile can
    // show its likeness.
    for (const item of afterGeneration) {
      assert.equal(item.fidelity?.pass, true, item.slotId);
      assert.equal(item.fidelity.scores.identity, 0.95);
    }
  });

  await t.test("Review — regenerating one item appends a v2 and moves the current pointer", async () => {
    const [target] = items;

    const versionsBefore = (
      await authed({ method: "GET", url: `/internal/v1/items/${target.id}/versions` })
    ).json().data;
    const v1 = versionsBefore[0];

    const regenerated = await authed({
      method: "POST",
      url: `/internal/v1/items/${target.id}/regenerate`,
      payload: { instruction: "same shot, warmer key light" },
    });
    assert.equal(regenerated.statusCode, 200);
    assert.equal(regenerated.json().status, "generating");

    const job = await openJobFor(workflow.id, target.id);
    assert.equal(job.payload.input.output_name, "v2.png");
    await completeJob(job);

    const versionsAfter = (
      await authed({ method: "GET", url: `/internal/v1/items/${target.id}/versions` })
    ).json().data;
    assert.equal(versionsAfter.length, 2, "history is appended, never overwritten");
    const current = versionsAfter.find((version) => version.current);
    assert.match(current.pathname, /\/v2\.png$/);
    assert.notEqual(current.id, v1.id, "the pointer moved to the new version");
    assert.notEqual(current.seed, v1.seed);

    const itemState = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
    const refreshed = itemState.json().data.find((item) => item.id === target.id);
    assert.equal(refreshed.status, "generated");

    // A refinement edits the image on screen with the correction alone, and the planned
    // instruction stays as it was for any later regenerate.
    const refined = await authed({
      method: "POST",
      url: `/internal/v1/items/${target.id}/regenerate`,
      payload: { refinement: "Cover the ears with hair." },
    });
    assert.equal(refined.statusCode, 200);
    assert.equal(refined.json().instruction, "same shot, warmer key light");
    const refineJob = await openJobFor(workflow.id, target.id);
    assert.equal(refineJob.payload.input.instruction, "Cover the ears with hair.");
    assert.equal(refineJob.payload.input.output_name, "v3.png");
    assert.match(refineJob.payload.input.source_image_url, /\/v2\.png/);
    await completeJob(refineJob);

    const both = await authed({
      method: "POST",
      url: `/internal/v1/items/${target.id}/regenerate`,
      payload: { instruction: "x", refinement: "y" },
    });
    assert.equal(both.statusCode, 400);
  });

  await t.test("Review — captioning the full dataset before it can train", async () => {
    const response = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/captions`,
      payload: { style: "natural_language", scope: "all" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().status, "succeeded");
    assert.equal(response.json().progress.total, DATASET_COUNT);

    const captioned = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json()
      .data;
    // Stored captions are the description alone — the trigger word is prepended when the
    // zip is built, which is asserted below (review round 20).
    assert.ok(captioned.every((item) => item.caption && item.caption.length > 0));

    // A new image clears its written caption, so it is captioned again from the new
    // picture; a caption the creator edited stays.
    const [written, edited] = items;
    await authed({ method: "PATCH", url: `/internal/v1/items/${edited.id}`, payload: { caption: "my own words" } });
    for (const target of [written, edited]) {
      await authed({ method: "POST", url: `/internal/v1/items/${target.id}/regenerate`, payload: { refinement: "Cover the ears." } });
      await completeJob(await openJobFor(workflow.id, target.id));
    }
    const afterRefine = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json().data;
    assert.equal(afterRefine.find((item) => item.id === written.id).caption, null);
    assert.equal(afterRefine.find((item) => item.id === edited.id).caption, "my own words");

    const recaption = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/captions`,
      payload: { style: "natural_language", scope: "missing" },
    });
    assert.equal(recaption.json().progress.total, 1);
  });

  await t.test("Targets — adding an SDXL and a Flux target", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "targets" },
    });

    const listRow = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data.find(
      (entry) => entry.id === workflow.id,
    );
    assert.equal(listRow.stepIndex, 3, "targets/runs share the Train tab");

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

  await t.test("Train — the dataset zip matches CONTRACTS.md exactly, trigger-first captions included", async () => {
    const response = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} });
    assert.equal(response.statusCode, 201);
    const { dataset, runs } = response.json();
    assert.equal(dataset.count, TRAINED_COUNT);
    assert.equal(runs.length, 2);
    workflow.runs = runs;

    const stored = await cradle().storagePort.read(dataset.pathname);
    const entries = await readZipEntries(stored.buffer);

    assert.deepEqual(
      Object.keys(entries).sort(),
      [
        "manifest.json",
        ...Array.from({ length: TRAINED_COUNT }, (_, index) => {
          const stem = String(index).padStart(3, "0");
          return [`images/${stem}.png`, `images/${stem}.txt`];
        }).flat(),
      ].sort(),
    );
    assert.deepEqual(JSON.parse(entries["manifest.json"].toString()), {
      trigger_word: "e2echar",
      count: TRAINED_COUNT,
      resolution: 1024,
    });
    for (let index = 0; index < TRAINED_COUNT; index += 1) {
      const stem = String(index).padStart(3, "0");
      const caption = entries[`images/${stem}.txt`].toString();
      assert.ok(caption.startsWith("e2echar"), `caption ${stem} must lead with the trigger word`);
      assert.ok(entries[`images/${stem}.png`].length > 0);
    }
    // After the set, a face crop of each reference photo, three times. The clothing
    // changes in this LoRA, so the whole photos stay out and their clothing never trains in.
    for (let index = DATASET_COUNT; index < TRAINED_COUNT; index += 1) {
      const stem = String(index).padStart(3, "0");
      assert.match(entries[`images/${stem}.txt`].toString(), /^e2echar, (close-up, portrait|a close-up portrait)$/);
      const { width, height } = await sharp(entries[`images/${stem}.png`]).metadata();
      assert.equal(width, height, "a face crop is square");
      assert.ok(width < 200, "and smaller than the photo it was cut from");
    }
  });

  await t.test("Runs — progress then success for both targets, files on the run", async () => {
    await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { current_step: "runs" } });

    for (const run of workflow.runs) {
      const job = await cradle().jobsRepo.findById(run.jobId);
      const progress = await app.inject({
        method: "POST",
        url: `/internal/v1/jobs/${job.id}/progress`,
        headers: { "x-job-secret": job.progressSecret },
        payload: {
          job_id: job.id,
          phase: "train",
          step: 1,
          total: 2,
          metrics: { epoch: 1, total_epochs: 2 },
        },
      });
      assert.equal(progress.statusCode, 200);
    }

    const running = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })).json().data;
    assert.ok(running.every((run) => run.status === "running"));

    for (const run of workflow.runs) {
      await completeJob(await cradle().jobsRepo.findById(run.jobId));
    }

    const finished = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/runs` })).json().data;
    assert.equal(finished.length, 2);
    assert.ok(finished.every((run) => run.status === "succeeded"));
    assert.ok(finished.every((run) => run.files.length > 0));
    assert.ok(finished.every((run) => run.files.at(-1).final === true));

    // Each run's training test is scored against the reference photo, render by render,
    // so Train can pick the checkpoint by likeness.
    const batches = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/previews` })).json().data;
    const tests = batches.filter((batch) => batch.request.source === "training");
    assert.equal(tests.length, 2);
    for (const batch of tests) {
      const renders = batch.results.renders;
      assert.ok(renders.length > 0);
      for (const render of renders) assert.equal(typeof batch.results.likeness[render.pathname], "number", render.pathname);
    }
  });

  await t.test("Preview — rendering a weight sweep for the SDXL target", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "preview" },
    });

    const listRow = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data.find(
      (entry) => entry.id === workflow.id,
    );
    assert.equal(listRow.stepIndex, 4);

    const sdxlTarget = workflow.targets.find((target) => target.family === "sdxl");
    const response = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/previews`,
      payload: {
        target_id: sdxlTarget.id,
        renders: [0.6, 0.8, 1.0].map((weight) => ({
          prompt: "e2echar, RAW photo, portrait",
          lora_weight: weight,
          seed: 7,
        })),
      },
    });
    assert.equal(response.statusCode, 201);
    const batch = response.json();

    await completeJob(await cradle().jobsRepo.findById(batch.jobId));

    const previews = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/previews` })).json();
    // Each finished run already brought its test as a batch; the sweep is the one more.
    const fromTraining = previews.data.filter((entry) => entry.request.source === "training");
    assert.ok(fromTraining.length > 0);
    assert.equal(previews.totalRecords, fromTraining.length + 1);
    const sweep = previews.data.find((entry) => entry.id === batch.id);
    assert.equal(sweep.status, "succeeded");
    assert.equal(sweep.results.renders.length, 3);
  });

  await t.test("Deliver — listing draft, publish to both destinations, deliverables shows everything", async () => {
    await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: "deliver" },
    });

    const listRow = (await authed({ method: "GET", url: "/internal/v1/workflows" })).json().data.find(
      (entry) => entry.id === workflow.id,
    );
    assert.equal(listRow.stepIndex, 5);
    assert.equal(listRow.stageLine, "Deliver · Deliver");

    const listing = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/listing` });
    assert.equal(listing.statusCode, 200);
    const draft = listing.json();
    assert.ok(draft.name);
    assert.ok(draft.example_prompts.length > 0);

    const published = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/publish`,
      payload: { destinations: ["civitai", "tensorart"], listing: draft, nsfw: false },
    });
    assert.equal(published.statusCode, 201);
    assert.equal(published.json().data.length, 2);
    assert.ok(published.json().data.every((publish) => publish.status === "succeeded"));

    const deliverables = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` });
    assert.equal(deliverables.statusCode, 200);
    const body = deliverables.json();
    assert.equal(body.targets.length, 2);
    assert.ok(body.targets.every((target) => target.final?.final === true));
    assert.equal(body.publishes.length, 2);
    assert.ok(body.publishes.every((publish) => publish.status === "succeeded"));

    const final = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` });
    assert.equal(final.json().currentStep, "deliver");
  });
});
