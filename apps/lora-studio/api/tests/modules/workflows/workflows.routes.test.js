import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import sharp from "sharp";

import { THUMBNAIL_MAX_DIMENSION } from "../../../src/shared/utils/thumbnail.js";
import { buildTestApp, signIn, testEnv, uploadFile, uploadFiles } from "../../helpers/harness.js";

const app = await buildTestApp();
after(() => app.close());

const login = async () => await signIn(app);
const cookie = await login();

const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const createWorkflow = async (overrides = {}) => {
  const response = await authed({
    method: "POST",
    url: "/internal/v1/workflows",
    payload: { name: "Mei — character v1", trigger_word: "me1char", type: "character", ...overrides },
  });
  return response.json();
};

test("creating a workflow requires auth, validates its body, and returns 201", async () => {
  const unauthed = await app.inject({
    method: "POST",
    url: "/internal/v1/workflows",
    payload: { name: "x", type: "character" },
  });
  assert.equal(unauthed.statusCode, 401);

  const invalid = await authed({
    method: "POST",
    url: "/internal/v1/workflows",
    payload: { name: "x", type: "not-a-type" },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, "VALIDATION_FAILED");

  const spacedTrigger = await authed({
    method: "POST",
    url: "/internal/v1/workflows",
    payload: { name: "x", type: "character", trigger_word: "my trigger word!" },
  });
  assert.equal(spacedTrigger.statusCode, 400);

  const created = await createWorkflow();
  assert.equal(created.type, "character");
  assert.equal(created.currentStep, "start");
});

test("GET /workflows lists with the pagination envelope, a stage line, and job counts", async () => {
  await createWorkflow({ name: "Listed workflow" });

  const response = await authed({ method: "GET", url: "/internal/v1/workflows" });
  assert.equal(response.statusCode, 200);

  const body = response.json();
  assert.ok(Array.isArray(body.data));
  assert.equal(typeof body.totalRecords, "number");
  const row = body.data.find((entry) => entry.name === "Listed workflow");
  assert.equal(row.stageLine, "Start · Start");
  assert.equal(row.stepIndex, 1);
  assert.deepEqual(row.jobCounts, {});
});

test("GET /workflows?q searches across the row's visible columns and keeps the unfiltered total", async () => {
  const term = `srch${randomUUID().slice(0, 8)}`;
  await createWorkflow({ name: `Searchable ${term}`, trigger_word: "unrelated1" });
  await createWorkflow({ name: "Other workflow", trigger_word: `trg${term}` });
  await createWorkflow({ name: "Not a match", trigger_word: "unrelated2" });

  const all = await authed({ method: "GET", url: "/internal/v1/workflows" });
  const unfiltered = all.json().totalRecords;

  const response = await authed({ method: "GET", url: `/internal/v1/workflows?q=${term}` });
  assert.equal(response.statusCode, 200);

  const body = response.json();
  // Matches the identity column and the trigger word it carries as a sub-row.
  assert.equal(body.totalRecords, 2);
  assert.deepEqual(
    body.data.map((row) => row.name).sort(),
    ["Other workflow", `Searchable ${term}`],
  );
  // The footer must be able to show "… · filtered from N", so the pre-filter total
  // travels with the filtered page.
  assert.equal(body.unfilteredTotal, unfiltered);
  assert.ok(unfiltered > body.totalRecords);
});

test("GET /workflows search is case-insensitive, pages the filtered set, and omits unfilteredTotal when unfiltered", async () => {
  const term = `case${randomUUID().slice(0, 8)}`;
  await createWorkflow({ name: `${term.toUpperCase()} one` });
  await createWorkflow({ name: `${term.toUpperCase()} two` });

  const lower = await authed({ method: "GET", url: `/internal/v1/workflows?q=${term.toLowerCase()}` });
  assert.equal(lower.json().totalRecords, 2);

  // Pagination applies to the filtered set, not the page: two matches, one per page.
  const paged = await authed({
    method: "GET",
    url: `/internal/v1/workflows?q=${term}&recordsPerPage=1&page=2`,
  });
  const body = paged.json();
  assert.equal(body.data.length, 1);
  assert.equal(body.totalRecords, 2);
  assert.equal(body.page, 2);

  // No filter, no extra field — the plain envelope is unchanged.
  const unfiltered = await authed({ method: "GET", url: "/internal/v1/workflows" });
  assert.equal(unfiltered.json().unfilteredTotal, undefined);
});

test("GET /workflows sorts by an accepted field in the requested direction", async () => {
  const prefix = `sort${randomUUID().slice(0, 8)}`;
  await createWorkflow({ name: `${prefix} beta` });
  await createWorkflow({ name: `${prefix} alpha` });

  const ascending = await authed({
    method: "GET",
    url: `/internal/v1/workflows?q=${prefix}&sortBy=name&sortOrder=asc`,
  });
  assert.deepEqual(
    ascending.json().data.map((row) => row.name),
    [`${prefix} alpha`, `${prefix} beta`],
  );

  const descending = await authed({
    method: "GET",
    url: `/internal/v1/workflows?q=${prefix}&sortBy=name&sortOrder=desc`,
  });
  assert.deepEqual(
    descending.json().data.map((row) => row.name),
    [`${prefix} beta`, `${prefix} alpha`],
  );
});

test("GET /workflows costs the same number of queries however many workflows exist", async () => {
  const { pool } = app.container.cradle;
  const original = pool.query.bind(pool);

  const countQueriesForList = async () => {
    let queries = 0;
    pool.query = (...args) => {
      queries += 1;
      return original(...args);
    };
    try {
      const response = await authed({ method: "GET", url: "/internal/v1/workflows" });
      assert.equal(response.statusCode, 200);
      return queries;
    } finally {
      pool.query = original;
    }
  };

  const addWorkflow = async (name, step) => {
    const workflow = await createWorkflow({ name });
    if (!step) return workflow;
    const patched = await authed({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}`,
      payload: { current_step: step },
    });
    assert.equal(patched.statusCode, 200);
    return patched.json();
  };

  // The baseline has to already include a workflow on an item-detail step, or the
  // dataset scan is skipped for having nothing to look up and the two counts compare
  // different sets of queries.
  await addWorkflow("Batched baseline", "captions");
  const before = await countQueriesForList();

  await addWorkflow("Batched A", "review");
  await addWorkflow("Batched B", "captions");
  await addWorkflow("Batched C");

  assert.equal(await countQueriesForList(), before);
});

test("GET /workflows/:id returns the full wizard state; an unknown id is 404", async () => {
  const workflow = await createWorkflow();

  const response = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.id, workflow.id);
  assert.deepEqual(body.references, []);
  assert.equal(body.plan, null);
  assert.deepEqual(body.targets, []);
  assert.equal(body.itemSummary.total, 0);
  assert.equal(body.trained, false);
  assert.deepEqual(body.publishedOn, []);

  const missing = await authed({ method: "GET", url: `/internal/v1/workflows/${randomUUID()}` });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "WORKFLOW_NOT_FOUND");
});

test("PATCH /workflows/:id renames, advances the step, sets the recommended weight and test prompt, and rejects an unknown step or trigger word", async () => {
  const workflow = await createWorkflow();

  // "source" is no longer on the path (mode is chosen on Start); first real step is references.
  const patched = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { name: "Renamed", current_step: "references", source_mode: "dataset_expand" },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().name, "Renamed");
  assert.equal(patched.json().currentStep, "references");
  assert.equal(patched.json().sourceMode, "dataset_expand");
  assert.equal(patched.json().recommendedWeight, null, "no weight is recommended until the creator picks one");

  const weighted = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { recommended_weight: 0.8 } });
  assert.equal(weighted.json().recommendedWeight, 0.8);
  for (const recommended_weight of [2.5, 0.83]) {
    const refused = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { recommended_weight } });
    assert.equal(refused.statusCode, 400);
  }

  // The post-training test's prompts are the defaults until the creator edits the list, one to four of them.
  assert.equal(weighted.json().testPrompts, null);
  const prompted = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { test_prompts: [" on a beach ", "in the snow"] } });
  assert.deepEqual(prompted.json().testPrompts, ["on a beach", "in the snow"]);
  const renamedOnly = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { name: "Renamed again" } });
  assert.deepEqual(renamedOnly.json().testPrompts, ["on a beach", "in the snow"], "a patch without the list leaves it alone");
  for (const test_prompts of [[], ["a", "b", "c", "d", "e"], ["  "]]) {
    const refused = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { test_prompts } });
    assert.equal(refused.statusCode, 400);
  }
  const reset = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { test_prompts: null } });
  assert.equal(reset.json().testPrompts, null);

  const badStep = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { current_step: "not-a-step" },
  });
  assert.equal(badStep.statusCode, 400);

  const spacedTrigger = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { trigger_word: "my trigger word!" },
  });
  assert.equal(spacedTrigger.statusCode, 400);

  const missing = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${randomUUID()}`,
    payload: { name: "x" },
  });
  assert.equal(missing.statusCode, 404);
});

test("DELETE /workflows/:id removes it and every file it stored; deleting again is 404", async () => {
  const workflow = await createWorkflow();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, { field: "file", filename: "face.png", contentType: "image/png", data: png });
  const folder = join(testEnv().LOCAL_STORAGE_DIR, "workflows", workflow.id);
  assert.ok(existsSync(folder), "the reference was stored under the workflow's folder");

  const deleted = await authed({ method: "DELETE", url: `/internal/v1/workflows/${workflow.id}` });
  assert.equal(deleted.statusCode, 204);

  const gone = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` });
  assert.equal(gone.statusCode, 404);
  assert.equal(existsSync(folder), false, "no stored file outlives its workflow");

  const again = await authed({ method: "DELETE", url: `/internal/v1/workflows/${workflow.id}` });
  assert.equal(again.statusCode, 404);
});

test("POST /workflows/:id/duplicate copies the Subject stage onto files of its own, and nothing after it", async () => {
  const name = `Dup ${randomUUID().slice(0, 8)}`;
  const workflow = await createWorkflow({ name, type: "character", family: "flux" });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const filename of ["one.png", "two.png"]) {
    await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, { field: "file", filename, contentType: "image/png", data: png });
  }
  await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { clothing_mode: "custom", clothing_description: "a black wetsuit" },
  });
  await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: { planner_prompt: "Own shell\n{{slots}}" } });
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/targets`, payload: {} });
  const original = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();

  const duplicated = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/duplicate` });
  assert.equal(duplicated.statusCode, 201);
  const copy = duplicated.json();
  assert.equal(copy.name, `${name} v2`);
  assert.equal(copy.type, "character");
  assert.equal(copy.family, "flux");
  assert.equal(copy.triggerWord, original.triggerWord);

  // Everything from Dataset on starts again: clothing, the plan, its instructions, the
  // training checkpoint.
  const state = (await authed({ method: "GET", url: `/internal/v1/workflows/${copy.id}` })).json();
  assert.notEqual(state.clothingMode, "custom");
  assert.equal(state.clothingDescription, null);
  assert.equal(state.plan, null);
  assert.equal(state.itemSummary.total, 0);
  assert.deepEqual((await authed({ method: "GET", url: `/internal/v1/workflows/${copy.id}/targets` })).json().data, []);

  // The reference photos are copies under the new LoRA's folder, so deleting the original
  // cannot take them with it.
  assert.equal(state.references.length, 2);
  for (const reference of state.references) assert.match(reference.pathname, new RegExp(`workflows/${copy.id}/references/`));
  await authed({ method: "DELETE", url: `/internal/v1/workflows/${workflow.id}` });
  const afterDelete = (await authed({ method: "GET", url: `/internal/v1/workflows/${copy.id}` })).json();
  for (const reference of afterDelete.references) {
    assert.equal((await authed({ method: "GET", url: reference.url })).statusCode, 200, "the copy's photo outlives the original");
  }

  // The next free version, whichever version is duplicated.
  assert.equal((await authed({ method: "POST", url: `/internal/v1/workflows/${copy.id}/duplicate` })).json().name, `${name} v3`);

  const missing = await authed({ method: "POST", url: `/internal/v1/workflows/${randomUUID()}/duplicate` });
  assert.equal(missing.statusCode, 404);
});

test("POST /workflows/:id/duplicate of an uploaded dataset copies the images, without their captions", async () => {
  const workflow = await createWorkflow({ name: `Upload dup ${randomUUID().slice(0, 8)}` });
  await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { source_mode: "upload_dataset" } });
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#c00" } }).png().toBuffer();
  const uploaded = await uploadFiles(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, [
    { field: "files", filename: "a.png", contentType: "image/png", data: png },
    { field: "files", filename: "b.png", contentType: "image/png", data: png },
  ]);
  const [first] = uploaded.json().data;
  await authed({ method: "PATCH", url: `/internal/v1/items/${first.id}`, payload: { caption: "a red square" } });

  const copy = (await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/duplicate` })).json();
  assert.equal(copy.sourceMode, "upload_dataset");
  const items = (await authed({ method: "GET", url: `/internal/v1/workflows/${copy.id}/items` })).json().data;
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(item.status, "generated");
    assert.equal(item.caption, null, "captions belong to Dataset, which starts again");
    assert.match(item.url, new RegExp(`workflows/${copy.id}/uploads/`));
  }
});

test("POST /workflows/:id/terminate-jobs marks every non-terminal job terminated", async () => {
  const workflow = await createWorkflow();
  const { jobsRepo } = app.container.cradle;
  const queued = await jobsRepo.insert({
    type: "caption",
    workflowId: workflow.id,
    webhookSecret: "s1",
    progressSecret: "p1",
  });
  const alreadyDone = await jobsRepo.insert({
    type: "caption",
    workflowId: workflow.id,
    webhookSecret: "s2",
    progressSecret: "p2",
  });
  await jobsRepo.update(alreadyDone.id, { status: "succeeded" });

  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/terminate-jobs`,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().terminated.length, 1);
  assert.equal(response.json().terminated[0].id, queued.id);
  assert.equal(response.json().terminated[0].status, "terminated");

  assert.equal((await jobsRepo.findById(alreadyDone.id)).status, "succeeded", "already-terminal jobs are left alone");
});

test("references: upload enforces type, size, and the 5-reference cap; delete removes it", async () => {
  const workflow = await createWorkflow();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const uploadPng = () =>
    uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
      field: "file",
      filename: "ref.png",
      contentType: "image/png",
      data: png,
    });

  const first = await uploadPng();
  assert.equal(first.statusCode, 201);
  const body = first.json();
  assert.equal(body.position, 1);
  assert.match(body.url, /^\/internal\/v1\/files\//);

  await uploadPng();
  await uploadPng();
  await uploadPng();
  const fifth = await uploadPng();
  assert.equal(fifth.statusCode, 201);
  assert.equal(fifth.json().position, 5);

  const sixth = await uploadPng();
  assert.equal(sixth.statusCode, 400);
  assert.equal(sixth.json().error.code, "REFERENCES_FULL");

  const wrongType = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "ref.gif",
    contentType: "image/gif",
    data: png,
  });
  assert.equal(wrongType.statusCode, 400);
  assert.equal(wrongType.json().error.code, "REFERENCE_INVALID_TYPE");

  const removed = await authed({ method: "DELETE", url: `/internal/v1/references/${body.id}` });
  assert.equal(removed.statusCode, 204);
  const missing = await authed({ method: "DELETE", url: `/internal/v1/references/${randomUUID()}` });
  assert.equal(missing.statusCode, 404);
});

test("a reference is stored with a grid-sized webp thumbnail, and both reads carry it", async () => {
  const workflow = await createWorkflow();
  const photo = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: { r: 120, g: 60, b: 30 } },
  })
    .jpeg({ quality: 80 })
    .toBuffer();

  const uploaded = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "face.jpg",
    contentType: "image/jpeg",
    data: photo,
  });
  assert.equal(uploaded.statusCode, 201);

  const { url, thumbnailUrl } = uploaded.json();
  assert.ok(thumbnailUrl, "a decodable reference should come back with a thumbnail");
  assert.notEqual(thumbnailUrl, url);

  const served = await authed({ method: "GET", url: thumbnailUrl });
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/webp");

  const { format, width, height } = await sharp(served.rawPayload).metadata();
  assert.equal(format, "webp");
  assert.equal(Math.max(width, height), THUMBNAIL_MAX_DIMENSION);
  // The whole point: the grid stops pulling the full upload to paint a small tile.
  assert.ok(served.rawPayload.length < photo.length);

  // The full-resolution upload is still what `url` serves — the planner and the edit
  // model read that, not the derivative.
  const original = await authed({ method: "GET", url });
  assert.equal((await sharp(original.rawPayload).metadata()).width, 1600);

  const fetched = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` });
  assert.equal(fetched.json().references[0].thumbnailUrl, thumbnailUrl);
});

test("a reference whose bytes cannot be resized still uploads, with no thumbnail", async () => {
  const workflow = await createWorkflow();
  // A PNG signature and nothing else — accepted by the type check, undecodable by sharp.
  const unreadable = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const uploaded = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "broken.png",
    contentType: "image/png",
    data: unreadable,
  });

  assert.equal(uploaded.statusCode, 201);
  assert.equal(uploaded.json().thumbnailUrl, null);
  assert.ok(uploaded.json().url, "the upload itself must survive a failed resize");
});

test("GET /internal/v1/files/* is authenticated and serves back what local-dir storage wrote", async () => {
  const workflow = await createWorkflow();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const uploaded = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
    field: "file",
    filename: "ref.png",
    contentType: "image/png",
    data: png,
  });
  const { url } = uploaded.json();

  const unauthed = await app.inject({ method: "GET", url });
  assert.equal(unauthed.statusCode, 401);

  const served = await authed({ method: "GET", url });
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/png");
  assert.deepEqual(served.rawPayload, png);

  const notFound = await authed({ method: "GET", url: "/internal/v1/files/workflows/nope/references/x.png" });
  assert.equal(notFound.statusCode, 404);
});

test("the family stays changeable until a dataset item is captioned", async () => {
  const workflow = await createWorkflow({ family: "sdxl", name: "Family switch" });

  const switched = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { family: "flux" },
  });
  assert.equal(switched.statusCode, 200);
  assert.equal(switched.json().family, "flux");

  const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#888" } }).png().toBuffer();
  const uploaded = await uploadFiles(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, [
    { field: "files", filename: "one.png", contentType: "image/png", data: image },
  ]);
  assert.equal(uploaded.statusCode, 201);

  // Uploaded but not yet captioned: still free to switch.
  const beforeCaption = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { family: "krea" },
  });
  assert.equal(beforeCaption.statusCode, 200);

  const [item] = uploaded.json().data;
  const captioned = await authed({ method: "PATCH", url: `/internal/v1/items/${item.id}`, payload: { caption: "a test" } });
  assert.equal(captioned.statusCode, 200);

  const locked = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { family: "sdxl" },
  });
  assert.equal(locked.statusCode, 409);
  assert.equal(locked.json().error.code, "WORKFLOW_FAMILY_SET");
  assert.ok(locked.json().error.correlationId);
});

test("the type stays changeable until the LoRA has a plan", async () => {
  const workflow = await createWorkflow({ name: "Type switch" });

  const switched = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { type: "clothing" },
  });
  assert.equal(switched.statusCode, 200);
  assert.equal(switched.json().type, "clothing");

  // The plan is drafted for the type, so changing it afterwards would leave the plan
  // describing a different LoRA.
  const planned = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
  assert.equal(planned.statusCode, 200);

  const locked = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { type: "character" },
  });
  assert.equal(locked.statusCode, 409);
  assert.equal(locked.json().error.code, "WORKFLOW_TYPE_SET");
  assert.ok(locked.json().error.correlationId);

  const unchanged = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}`,
    payload: { type: "clothing" },
  });
  assert.equal(unchanged.statusCode, 200);
});

test("GET /workflows carries a thumbnail and the published state, and filters by status", async () => {
  const tag = randomUUID().slice(0, 8);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const withReferences = await createWorkflow({ name: `${tag} refs` });
  for (const filename of ["first.png", "second.png"]) {
    await uploadFile(app, cookie, `/internal/v1/workflows/${withReferences.id}/references`, { field: "file", filename, contentType: "image/png", data: png });
  }
  const withImages = await createWorkflow({ name: `${tag} images` });
  await uploadFiles(app, cookie, `/internal/v1/workflows/${withImages.id}/uploads`, [
    { field: "files", filename: "a.png", contentType: "image/png", data: png },
  ]);
  const empty = await createWorkflow({ name: `${tag} empty` });

  const published = await authed({
    method: "PUT",
    url: `/internal/v1/workflows/${withReferences.id}/publishes/civitai`,
    payload: { remote_url: "https://civitai.com/models/1" },
  });
  assert.equal(published.statusCode, 200);

  const list = async (query) => (await authed({ method: "GET", url: `/internal/v1/workflows?q=${tag}${query}` })).json();
  const all = await list("");
  const byId = new Map(all.data.map((row) => [row.id, row]));
  const firstReference = (await authed({ method: "GET", url: `/internal/v1/workflows/${withReferences.id}` })).json().references[0];
  assert.equal(byId.get(withReferences.id).thumbnailUrl, firstReference.thumbnailUrl ?? firstReference.url);
  assert.match(byId.get(withImages.id).thumbnailUrl ?? "", /a\.png$/, "falls back to the first generated image");
  assert.equal(byId.get(empty.id).thumbnailUrl, null);
  assert.equal(byId.get(withReferences.id).published, true);
  assert.equal(byId.get(withImages.id).published, false);

  const live = await list("&status=published");
  assert.deepEqual(live.data.map((row) => row.id), [withReferences.id]);
  assert.equal(live.totalRecords, 1);
  const inProgress = await list("&status=in_progress&recordsPerPage=1");
  assert.equal(inProgress.totalRecords, 2, "the total counts the filtered set, not the page");
  assert.equal(inProgress.data.length, 1);
  assert.ok(!inProgress.data.some((row) => row.id === withReferences.id));

  assert.equal((await authed({ method: "GET", url: "/internal/v1/workflows?status=everything" })).statusCode, 400);
});
