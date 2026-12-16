import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { asValue } from "awilix";
import pg from "pg";

import { buildContainer } from "../../src/container.js";
import { ensureMigrated, resetDatabase, testEnv } from "../helpers/harness.js";

// Repo-ring integration tests against the real local Postgres (apps/lora-studio/api/CLAUDE.md
// "Testing the rings"): they assert the mappers round-trip and that the schema's own
// guarantees — cascades, uniqueness, enums — actually hold.

const env = testEnv();
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
// The container's override seam swaps the pool for one this suite owns and closes.
const container = buildContainer({ env, overrides: { pool: asValue(pool) } });
const {
  workflowsRepo,
  referencesRepo,
  plansRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  trainingTargetsRepo,
  runsRepo,
  previewBatchesRepo,
  publishesRepo,
  jobsRepo,
} = container.cradle;

before(async () => {
  await ensureMigrated(env.DATABASE_URL);
  await resetDatabase(env.DATABASE_URL);
});

after(() => pool.end());

const newWorkflow = () =>
  workflowsRepo.insert({ name: "Mei — character", triggerWord: "meiv1", type: "character" });

test("a workflow round-trips and updates in place", async () => {
  const created = await newWorkflow();

  assert.equal(created.type, "character");
  assert.equal(created.currentStep, "start");
  assert.equal(created.sourceMode, null);

  const updated = await workflowsRepo.update(created.id, {
    sourceMode: "dataset_expand",
    currentStep: "plan",
  });

  assert.equal(updated.sourceMode, "dataset_expand");
  assert.equal(updated.currentStep, "plan");
  assert.equal(updated.name, "Mei — character", "an omitted field is left alone");
  assert.deepEqual(await workflowsRepo.findById(created.id), updated);
});

test("an unknown workflow type is refused by the database", async () => {
  await assert.rejects(
    () => workflowsRepo.insert({ name: "nope", type: "spaceship" }),
    /workflows_type_check/,
  );
});

test("references are capped at five positions per workflow", async () => {
  const workflow = await newWorkflow();

  for (const position of [1, 2, 3, 4, 5]) {
    await referencesRepo.insert({
      workflowId: workflow.id,
      position,
      pathname: `workflows/${workflow.id}/references/${position}.png`,
    });
  }

  await assert.rejects(
    () =>
      referencesRepo.insert({
        workflowId: workflow.id,
        position: 6,
        pathname: "too-many.png",
      }),
    /references_position_check/,
  );
  await assert.rejects(
    () =>
      referencesRepo.insert({ workflowId: workflow.id, position: 1, pathname: "dupe.png" }),
    /references_workflow_position_unique/,
  );

  assert.equal((await referencesRepo.listByWorkflow(workflow.id)).length, 5);
});

test("a plan is one per workflow and regenerating rewrites the same row", async () => {
  const workflow = await newWorkflow();

  const first = await plansRepo.upsert({
    workflowId: workflow.id,
    model: "gemini-2.5-pro",
    imageCount: 30,
    slots: [{ slot_id: "s1", label: "front", instruction: "face the camera", hand_edited: false }],
    generatedAt: new Date(),
  });

  const regenerated = await plansRepo.upsert({
    workflowId: workflow.id,
    slots: [{ slot_id: "s1", label: "front", instruction: "hand edited", hand_edited: true }],
  });

  assert.equal(regenerated.id, first.id);
  assert.equal(regenerated.model, "gemini-2.5-pro", "an omitted field survives the upsert");
  assert.equal(regenerated.slots[0].hand_edited, true);
  assert.deepEqual(await plansRepo.findByWorkflow(workflow.id), regenerated);
});

test("an item keeps its version history and its current-version pointer", async () => {
  const workflow = await newWorkflow();
  const item = await datasetItemsRepo.insert({
    workflowId: workflow.id,
    slotId: "s1",
    label: "three-quarter",
    instruction: "turn the head three-quarters left",
  });

  const first = await itemVersionsRepo.insert({
    itemId: item.id,
    pathname: "v1.png",
    seed: "7520667659345",
    params: { steps: 30 },
  });
  const second = await itemVersionsRepo.insert({ itemId: item.id, pathname: "v2.png" });

  const generated = await datasetItemsRepo.update(item.id, {
    status: "generated",
    currentVersionId: second.id,
  });
  assert.equal(generated.status, "generated");
  assert.equal(generated.currentVersionId, second.id);

  // Revert moves the pointer; history is never deleted.
  const reverted = await datasetItemsRepo.update(item.id, { currentVersionId: first.id });
  assert.equal(reverted.currentVersionId, first.id);
  assert.equal(first.seed, "7520667659345", "a bigint seed survives as an exact identifier");

  const versions = await itemVersionsRepo.listByItem(item.id);
  assert.deepEqual(
    versions.map((version) => version.pathname),
    ["v2.png", "v1.png"],
  );

  const filtered = await datasetItemsRepo.listByWorkflow(workflow.id, { status: "generated" });
  assert.deepEqual(filtered.map((entry) => entry.id), [item.id]);
  assert.deepEqual(await datasetItemsRepo.listByWorkflow(workflow.id, { status: "failed" }), []);
});

test("recordGenerationFailure only lands on failed when the item has no image to fall back to", async () => {
  const workflow = await newWorkflow();

  const neverGenerated = await datasetItemsRepo.insert({ workflowId: workflow.id, slotId: "s1" });
  const stillFailed = await datasetItemsRepo.recordGenerationFailure(neverGenerated.id, "boom");
  assert.equal(stillFailed.status, "failed");
  assert.equal(stillFailed.error, "boom");

  const alreadyGenerated = await datasetItemsRepo.insert({ workflowId: workflow.id, slotId: "s2" });
  const version = await itemVersionsRepo.insert({ itemId: alreadyGenerated.id, pathname: "v1.png" });
  await datasetItemsRepo.update(alreadyGenerated.id, {
    status: "generating",
    currentVersionId: version.id,
  });

  // A regenerate attempt failed, but the prior version is still there — this is not
  // "failed", and it must not be left stuck on "generating" either.
  const staysGenerated = await datasetItemsRepo.recordGenerationFailure(alreadyGenerated.id, "terminated");
  assert.equal(staysGenerated.status, "generated");
  assert.equal(staysGenerated.error, "terminated");
  assert.equal(staysGenerated.currentVersionId, version.id, "the prior successful version is untouched");
});

test("a version's thumbnail_pathname starts null and is set by the best-effort resize step", async () => {
  const workflow = await newWorkflow();
  const item = await datasetItemsRepo.insert({ workflowId: workflow.id, slotId: "s1" });
  const version = await itemVersionsRepo.insert({ itemId: item.id, pathname: "v1.png" });
  assert.equal(version.thumbnailPathname, null);

  const withThumbnail = await itemVersionsRepo.setThumbnail(version.id, "v1.thumb.webp");
  assert.equal(withThumbnail.thumbnailPathname, "v1.thumb.webp");
  assert.equal((await itemVersionsRepo.findById(version.id)).thumbnailPathname, "v1.thumb.webp");
});

test("runs number themselves per target and list across the workflow", async () => {
  const workflow = await newWorkflow();
  const sdxl = await trainingTargetsRepo.insert({
    workflowId: workflow.id,
    family: "sdxl",
    checkpointId: "sdxl-1.0",
    params: { epochs: 10 },
  });
  const flux = await trainingTargetsRepo.insert({
    workflowId: workflow.id,
    family: "krea",
    checkpointId: "flux-1-krea-dev",
  });

  const job = await jobsRepo.insert({
    type: "train",
    workflowId: workflow.id,
    subjectId: sdxl.id,
    webhookSecret: "hook",
    progressSecret: "progress",
  });

  const firstRun = await runsRepo.insert({ targetId: sdxl.id, jobId: job.id });
  const secondRun = await runsRepo.insert({ targetId: sdxl.id });
  const fluxRun = await runsRepo.insert({ targetId: flux.id });

  assert.equal(firstRun.runNumber, 1);
  assert.equal(secondRun.runNumber, 2);
  assert.equal(fluxRun.runNumber, 1, "numbering is per target");

  const finished = await runsRepo.update(firstRun.id, {
    status: "succeeded",
    progress: { epoch: 10, total: 10, pct: 100 },
    files: [{ pathname: "mei_sdxl.safetensors" }],
  });
  assert.equal(finished.status, "succeeded");
  assert.equal(finished.files[0].pathname, "mei_sdxl.safetensors");

  assert.equal((await runsRepo.listByWorkflow(workflow.id)).length, 3);
});

test("jobs are found by their RunPod request id once submitted", async () => {
  const workflow = await newWorkflow();
  const job = await jobsRepo.insert({
    type: "dataset_item",
    workflowId: workflow.id,
    payload: { instruction: "turn the head" },
    webhookSecret: "hook",
    progressSecret: "progress",
  });

  assert.equal(job.status, "queued");
  assert.equal(await jobsRepo.findByRunpodRequestId("rp-123"), null);

  await jobsRepo.update(job.id, { runpodRequestId: "rp-123", status: "running" });

  const found = await jobsRepo.findByRunpodRequestId("rp-123");
  assert.equal(found.id, job.id);
  assert.equal(found.status, "running");
  assert.deepEqual(
    (await jobsRepo.listByWorkflow(workflow.id, { status: "running" })).map((entry) => entry.id),
    [job.id],
  );
});

test("preview batches and publishes belong to the workflow", async () => {
  const workflow = await newWorkflow();
  const target = await trainingTargetsRepo.insert({
    workflowId: workflow.id,
    family: "sdxl",
    checkpointId: "sdxl-1.0",
  });

  const batch = await previewBatchesRepo.insert({
    workflowId: workflow.id,
    targetId: target.id,
    request: { renders: [{ prompt: "portrait", weight: 0.8 }] },
  });
  const completed = await previewBatchesRepo.update(batch.id, {
    status: "succeeded",
    results: [{ pathname: "preview-1.png" }],
  });
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.results[0].pathname, "preview-1.png");

  const publish = await publishesRepo.insert({
    workflowId: workflow.id,
    destination: "civitai",
    listing: { name: "Mei" },
  });
  assert.equal(publish.status, "pending");

  await assert.rejects(
    () => publishesRepo.insert({ workflowId: workflow.id, destination: "myspace" }),
    /publishes_destination_check/,
  );

  const published = await publishesRepo.update(publish.id, {
    status: "succeeded",
    remoteUrl: "https://civitai.com/models/1",
  });
  assert.equal(published.remoteUrl, "https://civitai.com/models/1");
});

test("deleting a workflow cascades to everything hanging off it", async () => {
  const workflow = await newWorkflow();
  const item = await datasetItemsRepo.insert({ workflowId: workflow.id });
  await itemVersionsRepo.insert({ itemId: item.id, pathname: "v1.png" });
  await referencesRepo.insert({ workflowId: workflow.id, position: 1, pathname: "ref.png" });
  await plansRepo.upsert({ workflowId: workflow.id });
  const target = await trainingTargetsRepo.insert({
    workflowId: workflow.id,
    family: "sdxl",
    checkpointId: "sdxl-1.0",
  });
  await runsRepo.insert({ targetId: target.id });
  await previewBatchesRepo.insert({ workflowId: workflow.id, targetId: target.id });
  await publishesRepo.insert({ workflowId: workflow.id, destination: "tensorart" });
  await jobsRepo.insert({
    type: "plan",
    workflowId: workflow.id,
    webhookSecret: "hook",
    progressSecret: "progress",
  });

  assert.equal(await workflowsRepo.remove(workflow.id), true);

  for (const table of [
    "references",
    "plans",
    "dataset_items",
    "training_targets",
    "preview_batches",
    "publishes",
    "jobs",
  ]) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS remaining FROM "${table}" WHERE workflow_id = $1`,
      [workflow.id],
    );
    assert.equal(rows[0].remaining, 0, `${table} should cascade with its workflow`);
  }

  const { rows } = await pool.query(
    "SELECT count(*)::int AS remaining FROM item_versions WHERE item_id = $1",
    [item.id],
  );
  assert.equal(rows[0].remaining, 0, "item versions cascade through their item");
});
