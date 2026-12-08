import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { buildApp } from "../../../src/app.js";
import { DEFAULT_EDIT_NEGATIVE } from "../../../src/modules/dataset/domain/qwen-edit-job.js";
import { TERMINAL_JOB_STATUSES } from "../../../src/modules/jobs/domain/job.js";
import { buildTestApp, localUploadToken, signedFileUrl, testEnv, uploadFile, signIn } from "../../helpers/harness.js";

// Controller-ring contract test for the GPU fan-out. In test mode the RunPod port is the
// in-process stub (src/modules/runpod/repo/stub-runpod.js), so the wizard's asynchrony is
// real — jobs are submitted here and completed through the webhook route, exactly as they
// would be in production.

const APP_BASE_URL = "https://studio.test";
const ENDPOINT_ID = "ep-qwen-test";

const app = await buildTestApp({
  envOverrides: { APP_BASE_URL, RUNPOD_ENDPOINT_QWEN_EDIT: ENDPOINT_ID },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const cradle = () => app.container.cradle;

const addReference = (workflowId, filename) =>
  uploadFile(app, cookie, `/internal/v1/workflows/${workflowId}/references`, {
    field: "file",
    filename,
    contentType: "image/png",
    data: png,
  });

/** A workflow with `referenceCount` references and a plan of `slotCount` slots. */
async function seedPlannedWorkflow({ slotCount = 4, referenceCount = 2 } = {}) {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Mei — character v1", trigger_word: "me1char", type: "character" },
    })
  ).json();

  // These cases are about batching, so the reference photo joins unedited; the flow test
  // covers the clothing edit it gets by default.
  await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { clothing_mode: "keep" } });

  const references = [];
  for (let index = 0; index < referenceCount; index += 1) {
    references.push((await addReference(workflow.id, `ref_${index + 1}.png`)).json());
  }

  await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: {
      image_count: slotCount,
      axes: [{ name: "variation", values: Array.from({ length: slotCount }, (_, i) => `v${i + 1}`) }],
    },
  });
  const plan = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} })
  ).json();

  return { workflow, references, plan };
}

// One worker, so the set is one batch and these tests can name "the" batch job. Dealing a
// set across several workers is the expand flow's step (tests/flows/expand-path.flow.test.js).
const expand = async (workflowId) => {
  await app.container.cradle.settingsRepo.setWorkerLimit("qwen_edit", 1);
  return authed({ method: "POST", url: `/internal/v1/workflows/${workflowId}/expand` });
};

/** The job still in flight for one item. */
/**
 * The open job covering this item — the `dataset_batch` expand submitted for every slot at
 * once, or the `dataset_item` job a Review refine submits for one.
 */
async function openJobFor(workflowId, itemId) {
  const jobs = await cradle().jobsRepo.listByWorkflow(workflowId);
  return jobs.find(
    (job) =>
      !TERMINAL_JOB_STATUSES.includes(job.status) &&
      (job.subjectId === itemId || (job.payload?.itemIds ?? []).includes(itemId)),
  );
}

/** Plays the worker: writes the output file, then delivers RunPod's webhook. */
async function completeJob(job) {
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
  return app.inject({
    method: "POST",
    url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
    payload: body,
  });
}

test("expand submits every slot as one batch job, each entry matching apps/lora-studio/workers/CONTRACTS.md field for field", async () => {
  const { workflow, references, plan } = await seedPlannedWorkflow();

  const response = await expand(workflow.id);
  assert.equal(response.statusCode, 201);

  // Every slot is an edit, so the first reference joins as it is: the set keeps one
  // real photo rather than only the editor's output.
  const all = response.json().data;
  const real = all.find((item) => item.slotId === "R01");
  assert.equal(real?.status, "generated");
  assert.equal(real.sourceReferenceId, references[0].id);
  const items = all.filter((item) => item !== real);
  assert.equal(items.length, 4);
  assert.ok(items.every((item) => item.status === "generating"));
  assert.deepEqual(
    items.map((item) => item.slotId),
    plan.slots.map((slot) => slot.slot_id),
  );

  // One submission for the whole expansion — the worker walks the entries itself.
  const { submissions } = cradle().runpodPort;
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].endpointId, ENDPOINT_ID);
  assert.equal(submissions[0].input.items.length, 4);

  // The golden payload: every field the contract names, at its documented default.
  const job = await openJobFor(workflow.id, items[0].id);
  assert.equal(job.type, "dataset_batch");
  assert.deepEqual(submissions[0].input.items[0], {
    // Names the row this entry writes, so a result is matched by id and never by position.
    item_id: items[0].id,
    source_image_url: signedFileUrl(app, references[0].pathname),
    // No supplemental identity reference: each one costs a full-size pass through the
    // transformer (qwen-edit-job.js EXTRA_IDENTITY_REFERENCES).
    instruction: plan.slots[0].instruction,
    // The recommended anti-drift negative — also what enables Qwen's true CFG
    // (src/modules/dataset/domain/qwen-edit-job.js DEFAULT_EDIT_NEGATIVE).
    negative: DEFAULT_EDIT_NEGATIVE,
    width: 1024,
    height: 1024,
    cfg: 4,
    steps: 20,
    model: "qwen-image-edit-2511-fp8",
    output_name: "v1.png",
    upload: {
      kind: "vercel-blob-client-token",
      prefix: `workflows/${workflow.id}/items/${plan.slots[0].slot_id}`,
      access: "public",
      // Local-dir storage has no Blob store to mint against, so the job carries a token
      // this backend signed and points the worker at its own protocol mount instead of
      // vercel.com (apps/lora-studio/workers/CONTRACTS.md "`api_url` — where the protocol is spoken").
      // One token for the run, scoped to the prefix every entry writes under: a single
      // worker delivery produces all four images.
      token: localUploadToken(app, { jobId: job.id, prefix: `workflows/${workflow.id}/items` }),
      api_url: `${APP_BASE_URL}/internal/v1/blob`,
    },
    progress_url: `${APP_BASE_URL}/internal/v1/jobs/${job.id}/progress`,
    progress_secret: job.progressSecret,
  });

  // Progress is reported for the run as a whole as well as inside each entry.
  assert.equal(submissions[0].input.progress_url, `${APP_BASE_URL}/internal/v1/jobs/${job.id}/progress`);
  assert.equal(submissions[0].input.progress_secret, job.progressSecret);

  // seed is optional in the contract: the worker draws one and echoes it back, so an
  // un-pinned job must not send the field at all.
  assert.equal("seed" in submissions[0].input.items[0], false);

  // The job is recorded with the endpoint it went to, so it can be cancelled later, and
  // with the rows it is writing, which is how its results are applied.
  assert.equal(job.payload.endpointId, ENDPOINT_ID);
  assert.deepEqual(job.payload.input, submissions[0].input);
  assert.deepEqual(job.payload.itemIds, items.map((item) => item.id));
  assert.equal(job.runpodRequestId, submissions[0].id);

  // References are handed out round-robin rather than every slot editing the same photo.
  assert.deepEqual(
    submissions[0].input.items.map((entry) => entry.source_image_url),
    [references[0], references[1], references[0], references[1]].map((reference) =>
      signedFileUrl(app, reference.pathname),
    ),
  );
});

test("expand reuses an exact reference without submitting a Qwen job", async () => {
  const { workflow, references, plan } = await seedPlannedWorkflow({ slotCount: 2, referenceCount: 2 });
  const slots = plan.slots.map((slot) => ({
    ...slot,
    source_reference_id: references[1].id,
    operation: "reuse",
    instruction: "",
  }));
  await cradle().plansRepo.upsert({ workflowId: workflow.id, slots });

  const before = cradle().runpodPort.submissions.length;
  const response = await expand(workflow.id);

  assert.equal(response.statusCode, 201);
  assert.ok(response.json().data.every((item) => item.status === "generated"));
  assert.equal(response.json().data.length, 2, "a plan that already reuses a reference gets no extra photo");
  assert.equal(cradle().runpodPort.submissions.length, before);
  const versions = await cradle().itemVersionsRepo.listByItem(response.json().data[0].id);
  assert.equal(versions[0].params.operation, "reuse");
  assert.equal(versions[0].params.source_reference_id, references[1].id);
});

test("expand refuses to run twice, and refuses at all without a plan or references", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 2, referenceCount: 1 });
  await expand(workflow.id);

  const again = await expand(workflow.id);
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, "ALREADY_EXPANDED");

  const unplanned = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "No plan yet", type: "object" },
    })
  ).json();
  const noPlan = await expand(unplanned.id);
  assert.equal(noPlan.statusCode, 400);
  assert.equal(noPlan.json().error.code, "PLAN_REQUIRED");

  await authed({ method: "POST", url: `/internal/v1/workflows/${unplanned.id}/plan`, payload: {} });
  const noReferences = await expand(unplanned.id);
  assert.equal(noReferences.statusCode, 400);
  assert.equal(noReferences.json().error.code, "REFERENCES_REQUIRED");

  const missing = await expand(randomUUID());
  assert.equal(missing.statusCode, 404);
});

test("regenerating the plan after expand updates item instructions without re-running images", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 1, referenceCount: 1 });
  const [item] = (await expand(workflow.id)).json().data;
  await completeJob(await openJobFor(workflow.id, item.id));

  // Stale the stored item instruction so re-plan has something to overwrite.
  await cradle().datasetItemsRepo.update(item.id, { instruction: "stale instruction before replan" });

  const secondPlan = (
    await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/plan`,
      payload: {},
    })
  ).json();
  const planned = secondPlan.slots.find((slot) => slot.slot_id === item.slotId)?.instruction;
  assert.ok(planned);
  assert.notEqual(planned, "stale instruction before replan");

  const after = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })
  ).json().data[0];
  assert.equal(after.instruction, planned, "item instruction tracks the re-planned slot");
  assert.equal(after.status, "generated", "pixels stay until the user regenerates the tile");
});

test("regenerate adds a version instead of overwriting one, and refines the image on screen", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 1, referenceCount: 1 });
  const [item] = (await expand(workflow.id)).json().data;

  await completeJob(await openJobFor(workflow.id, item.id));
  const generated = (
    await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` })
  ).json();
  assert.equal(generated.data.length, 1);
  assert.equal(generated.data[0].current, true);

  const regenerated = await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: { instruction: "same shot, softer light" },
  });
  assert.equal(regenerated.statusCode, 200);
  assert.equal(regenerated.json().status, "generating");
  assert.equal(regenerated.json().instruction, "same shot, softer light");

  const secondJob = await openJobFor(workflow.id, item.id);
  assert.equal(secondJob.type, "dataset_item", "a refine is submitted on its own, not as a batch");
  assert.equal(secondJob.payload.input.output_name, "v2.png");
  assert.equal(secondJob.payload.input.instruction, "same shot, softer light");
  assert.equal(
    secondJob.payload.input.source_image_url,
    signedFileUrl(app, generated.data[0].pathname),
    "a refine edits the version on screen, which is what the operator is judging",
  );

  await completeJob(secondJob);
  const versions = (
    await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` })
  ).json().data;
  assert.equal(versions.length, 2, "history is appended, never replaced");
  const current = versions.find((version) => version.current);
  assert.match(current.pathname, /\/v2\.png$/);
  assert.notEqual(current.seed, versions.find((version) => !version.current).seed);
});

test("regenerate passes advanced overrides straight through, and rejects out-of-range ones", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 1, referenceCount: 1 });
  const [item] = (await expand(workflow.id)).json().data;
  await completeJob(await openJobFor(workflow.id, item.id));

  const advanced = {
    negative: "blurry, extra fingers",
    width: 768,
    height: 1024,
    cfg: 6.5,
    steps: 40,
    seed: 42,
    model: "qwen-image-edit-2511",
  };
  await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: { advanced },
  });

  const { input } = (await openJobFor(workflow.id, item.id)).payload;
  assert.equal(input.negative, advanced.negative);
  assert.equal(input.width, 768);
  assert.equal(input.height, 1024);
  assert.equal(input.cfg, 6.5);
  assert.equal(input.steps, 40);
  assert.equal(input.seed, 42);
  assert.equal(input.model, "qwen-image-edit-2511");

  const outOfRange = await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: { advanced: { steps: 500 } },
  });
  assert.equal(outOfRange.statusCode, 400);
  assert.equal(outOfRange.json().error.code, "VALIDATION_FAILED");

  // A second regenerate cancels the in-flight job and requeues with a fresh submission
  // (cancel-and-requeue), so Review can edit an instruction mid-flight without a 409.
  const doubleSubmit = await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: {},
  });
  assert.equal(doubleSubmit.statusCode, 200);
  assert.equal(doubleSubmit.json().status, "generating");
  const jobs = await cradle().jobsRepo.listByWorkflow(workflow.id);
  const itemJobs = jobs.filter((job) => job.subjectId === item.id && job.type === "dataset_item");
  assert.ok(
    itemJobs.some((job) => job.status === "terminated"),
    "the superseded in-flight job is terminated",
  );
  assert.equal(
    itemJobs.filter((job) => !TERMINAL_JOB_STATUSES.includes(job.status)).length,
    1,
    "exactly one non-terminal job remains after cancel-and-requeue",
  );

  const unknownItem = await authed({
    method: "POST",
    url: `/internal/v1/items/${randomUUID()}/regenerate`,
    payload: {},
  });
  assert.equal(unknownItem.statusCode, 404);
});

test("an uploaded item can be regenerated from its own current version once given an instruction", async () => {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Shoot 04", trigger_word: "sh0t04", type: "clothing" },
    })
  ).json();
  const [item] = (
    await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
      field: "files",
      filename: "shoot04_0001.png",
      contentType: "image/png",
      data: png,
    })
  ).json().data;

  const withoutInstruction = await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: {},
  });
  assert.equal(withoutInstruction.statusCode, 400);
  assert.equal(withoutInstruction.json().error.code, "INSTRUCTION_REQUIRED");

  await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: { instruction: "remove the background" },
  });

  const job = await openJobFor(workflow.id, item.id);
  // No plan slot, so the item's own id names its folder, and the source is its own image.
  assert.equal(job.payload.input.upload.prefix, `workflows/${workflow.id}/items/${item.id}`);
  // The pathname is followed by a `?sig=...` (signed URL, this file's other tests), so
  // the match is on the pathname segment only, not the whole string.
  assert.match(job.payload.input.source_image_url, /shoot04_0001\.png\?sig=[0-9a-f]{64}$/);
});

test("terminating a workflow's jobs asks RunPod to cancel the requests it submitted", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 2, referenceCount: 1 });
  await expand(workflow.id);

  // Scope to this workflow's request ids — the stub accumulates CANCELLED submissions
  // across tests (regenerate cancel-and-requeue leaves one too).
  const requestIds = new Set(
    (await cradle().jobsRepo.listByWorkflow(workflow.id))
      .map((job) => job.runpodRequestId)
      .filter(Boolean),
  );

  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/terminate-jobs`,
  });
  assert.equal(response.statusCode, 200);
  assert.ok(response.json().terminated.every((job) => job.status === "terminated"));

  const cancelled = cradle().runpodPort.submissions.filter(
    (submission) =>
      submission.endpointId === ENDPOINT_ID &&
      submission.status === "CANCELLED" &&
      requestIds.has(submission.id),
  );
  assert.equal(
    cancelled.length,
    1,
    "the batch carrying both slots was cancelled upstream, not just in our ledger",
  );
});

test("a workflow with no RunPod endpoint configured fails before a single item is created", async () => {
  // buildApp rather than buildTestApp: the harness's reset would truncate the rows the
  // tests above are still asserting against.
  const endpointless = await buildApp({
    env: testEnv({ APP_BASE_URL, RUNPOD_ENDPOINT_QWEN_EDIT: "" }),
  });
  await endpointless.ready();
  const endpointlessCookie = await signIn(endpointless);
  const call = (options) =>
    endpointless.inject({ ...options, headers: { cookie: endpointlessCookie, ...options.headers } });

  const workflow = (
    await call({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Unconfigured", type: "character" },
    })
  ).json();
  await uploadFile(endpointless, endpointlessCookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "ref.png",
    contentType: "image/png",
    data: png,
  });
  await call({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: { image_count: 1, axes: [{ name: "variation", values: ["v1"] }] },
  });
  await call({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });

  const response = await call({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` });
  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error.code, "RUNPOD_ENDPOINT_NOT_CONFIGURED");

  const items = await call({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.equal(items.json().totalRecords, 0, "nothing was written before the guard fired");

  await endpointless.close();
});

test("terminating a workflow's jobs closes the items out, so a terminated slot stays regenerable", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 2, referenceCount: 1 });
  const [item] = (await expand(workflow.id)).json().data;

  const terminated = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/terminate-jobs`,
  });
  assert.equal(terminated.statusCode, 200);
  // One job for the two slots — terminating it has to release both rows.
  assert.equal(terminated.json().terminated.length, 1);

  // The unedited reference expand adds had no job, so it stays generated.
  const items = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })
  ).json().data.filter((entry) => entry.slotId !== "R01");
  assert.ok(
    items.every((entry) => entry.status === "failed"),
    "an item whose job was terminated must not be left generating — its webhook can never claim it now",
  );
  // A batch item stopped before the worker reached it is retryable, and says so.
  assert.equal(items[0].error, "stopped");

  // The point of closing it out: regenerate refuses an item that is still generating, so
  // without this the slot would be unrecoverable.
  const regenerated = await authed({ method: "POST", url: `/internal/v1/items/${item.id}/regenerate`, payload: {} });
  assert.equal(regenerated.statusCode, 200, regenerated.body);
  assert.equal(regenerated.json().status, "generating");
});

test("terminating a regenerate after a prior success leaves the item generated, not failed", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 1, referenceCount: 1 });
  const [item] = (await expand(workflow.id)).json().data;
  await completeJob(await openJobFor(workflow.id, item.id));

  await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/regenerate`,
    payload: { instruction: "same shot, softer light" },
  });

  const terminated = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/terminate-jobs`,
  });
  assert.equal(terminated.statusCode, 200);
  assert.equal(terminated.json().terminated.length, 1);

  const after = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })
  ).json().data.find((entry) => entry.id === item.id);
  // The original render is still there — a terminated regenerate must not report as
  // "failed" (vstack review comments ccudrnb, ck2j4r5), and must not be left stuck on
  // "generating" either.
  assert.equal(after.status, "generated");
  assert.match(after.error, /^terminated: /);
  assert.ok(after.url, "the prior successful render is still served");
});

test("expand skips the combinations the planner pruned, so no GPU job renders an empty instruction", async () => {
  const { workflow, plan } = await seedPlannedWorkflow({ slotCount: 3, referenceCount: 1 });
  const slots = plan.slots.map((slot, index) =>
    index === 1
      ? { ...slot, skipped: true, skip_reason: "A laugh is not visible from behind.", instruction: "" }
      : slot,
  );
  await cradle().plansRepo.upsert({ workflowId: workflow.id, slots });

  const before = cradle().runpodPort.submissions.length;
  const response = await expand(workflow.id);

  assert.equal(response.statusCode, 201);
  const items = response.json().data.filter((item) => item.slotId !== "R01");
  assert.equal(items.length, 2, "the pruned slot produces no dataset item");
  assert.deepEqual(
    items.map((item) => item.slotId),
    [slots[0].slot_id, slots[2].slot_id],
  );
  assert.equal(
    cradle().runpodPort.submissions.length - before,
    1,
    "one batch for the renderable slots, and nothing submitted for the pruned one",
  );
  // The point of the test: no entry inside that batch renders the empty instruction.
  const [batch] = cradle().runpodPort.submissions.slice(before);
  assert.equal(batch.input.items.length, 2);
  assert.ok(batch.input.items.every((entry) => entry.instruction));
});

test("expanding a plan where every slot was pruned is refused rather than producing an empty dataset", async () => {
  const { workflow, plan } = await seedPlannedWorkflow({ slotCount: 2, referenceCount: 1 });
  await cradle().plansRepo.upsert({
    workflowId: workflow.id,
    slots: plan.slots.map((slot) => ({ ...slot, skipped: true, instruction: "" })),
  });

  const response = await expand(workflow.id);

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "PLAN_FULLY_SKIPPED");
});

test("stopping a batch keeps the images the worker already finished and marks only the rest stopped", async () => {
  const { workflow } = await seedPlannedWorkflow({ slotCount: 2, referenceCount: 1 });
  const [first, second] = (await expand(workflow.id)).json().data;

  // Play a worker that has finished the first image and not the second: its output sits
  // at the path the batch named, but no webhook has said so yet.
  const batch = await openJobFor(workflow.id, first.id);
  const entry = batch.payload.input.items.find((item) => item.item_id === first.id);
  await cradle().storagePort.put({
    pathname: `${entry.upload.prefix}/${entry.output_name}`,
    buffer: png,
    contentType: "image/png",
  });

  const stopped = await authed({ method: "POST", url: `/internal/v1/jobs/${batch.id}/terminate` });
  assert.equal(stopped.statusCode, 200);

  const items = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json().data;
  const kept = items.find((item) => item.id === first.id);
  const rest = items.find((item) => item.id === second.id);
  assert.equal(kept.status, "generated");
  assert.equal(kept.error, null);
  assert.ok(kept.currentVersionId, "the finished image is recorded as the item's version");
  assert.equal(rest.status, "failed");
  assert.equal(rest.error, "stopped");
});
