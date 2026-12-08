import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import sharp from "sharp";

import {
  MAX_STORED_DIMENSION,
  MAX_UPLOAD_BYTES,
} from "../../../src/modules/dataset/domain/uploads.js";
import { THUMBNAIL_MAX_DIMENSION } from "../../../src/shared/utils/thumbnail.js";
import { buildTestApp, uploadFile, uploadFiles, signIn } from "../../helpers/harness.js";

const app = await buildTestApp();
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const createWorkflow = async (overrides = {}) =>
  (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Shoot 04 — clothing", trigger_word: "sh0t04", type: "clothing", ...overrides },
    })
  ).json();

const uploadBatch = (workflowId, count) =>
  uploadFiles(
    app,
    cookie,
    `/internal/v1/workflows/${workflowId}/uploads`,
    Array.from({ length: count }, (_, index) => ({
      field: "files",
      filename: `shoot04_${String(index + 1).padStart(4, "0")}.png`,
      contentType: "image/png",
      data: png,
    })),
  );

test("POST /workflows/:id/uploads creates items with status generated and empty captions", async () => {
  const workflow = await createWorkflow();

  const response = await uploadBatch(workflow.id, 3);
  assert.equal(response.statusCode, 201);
  const items = response.json().data;
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.equal(item.status, "generated");
    assert.equal(item.caption, null);
    assert.match(item.url, /^\/internal\/v1\/files\//);
  }

  const noFiles = await app.inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/uploads`,
    headers: { cookie, "content-type": "multipart/form-data; boundary=----empty" },
    payload: "------empty--\r\n",
  });
  assert.equal(noFiles.statusCode, 400);
  assert.equal(noFiles.json().error.code, "UPLOAD_FILES_REQUIRED");

  const wrongType = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
    field: "files",
    filename: "clip.mp4",
    contentType: "video/mp4",
    data: png,
  });
  assert.equal(wrongType.statusCode, 400);
  assert.equal(wrongType.json().error.code, "UPLOAD_INVALID_TYPE");

  const missingWorkflow = await uploadFile(app, cookie, `/internal/v1/workflows/${randomUUID()}/uploads`, {
    field: "files",
    filename: "x.png",
    contentType: "image/png",
    data: png,
  });
  assert.equal(missingWorkflow.statusCode, 404);
});

test("an upload over the size limit is refused by name, and the rest of the batch is untouched", async () => {
  const workflow = await createWorkflow();

  // One byte past the cap: enough that the multipart edge truncates the stream, which is
  // the path a real 40 MB drop takes — the whole file never arrives to be measured.
  const oversize = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
    field: "files",
    filename: "IMG_4821.jpg",
    contentType: "image/jpeg",
    data: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x7f),
  });

  assert.equal(oversize.statusCode, 400);
  assert.equal(oversize.json().error.code, "UPLOAD_FILE_TOO_LARGE");
  // The message has to be usable on its own: which file, and what the limit is.
  assert.match(oversize.json().error.message, /IMG_4821\.jpg/);
  assert.match(oversize.json().error.message, /10 MB/);

  const items = await authed({ url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.equal(items.json().data.length, 0);
});

test("an oversized image is stored downscaled to the training ceiling", async () => {
  const workflow = await createWorkflow();
  const wide = await sharp({
    create: { width: 4032, height: 3024, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .jpeg({ quality: 50 })
    .toBuffer();

  const response = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
    field: "files",
    filename: "portrait.jpg",
    contentType: "image/jpeg",
    data: wide,
  });
  assert.equal(response.statusCode, 201);

  const stored = await app.inject({
    method: "GET",
    url: response.json().data[0].url,
    headers: { cookie },
  });
  const { width, height, format } = await sharp(stored.rawPayload).metadata();
  assert.equal(width, MAX_STORED_DIMENSION);
  assert.equal(height, 1536);
  // Same format in, same format out — the content type recorded beside the object is the
  // one the browser is handed back.
  assert.equal(format, "jpeg");
});

test("an image already within the ceiling is stored byte-for-byte", async () => {
  const workflow = await createWorkflow();
  const small = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: { r: 40, g: 90, b: 160 } },
  })
    .png()
    .toBuffer();

  const response = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
    field: "files",
    filename: "square.png",
    contentType: "image/png",
    data: small,
  });
  assert.equal(response.statusCode, 201);

  const stored = await app.inject({
    method: "GET",
    url: response.json().data[0].url,
    headers: { cookie },
  });
  assert.deepEqual(stored.rawPayload, small);
});

test("an uploaded item gets the same grid-sized thumbnail a generated version gets", async () => {
  const workflow = await createWorkflow();
  const photo = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: { r: 200, g: 40, b: 90 } },
  })
    .jpeg({ quality: 80 })
    .toBuffer();

  const response = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
    field: "files",
    filename: "shot.jpg",
    contentType: "image/jpeg",
    data: photo,
  });
  assert.equal(response.statusCode, 201);

  const [item] = response.json().data;
  assert.ok(item.thumbnailUrl, "an uploaded item should carry a thumbnail, as a generated one does");

  const served = await authed({ method: "GET", url: item.thumbnailUrl });
  assert.equal(served.statusCode, 200);
  const { format, width, height } = await sharp(served.rawPayload).metadata();
  assert.equal(format, "webp");
  assert.equal(Math.max(width, height), THUMBNAIL_MAX_DIMENSION);

  // Captions and Review read the list, not the upload response — the thumbnail has to
  // survive the round trip through the version row.
  const listed = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.equal(listed.json().data[0].thumbnailUrl, item.thumbnailUrl);
});

test("an uploaded item whose bytes cannot be resized still lands, with no thumbnail", async () => {
  const workflow = await createWorkflow();

  const response = await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
    field: "files",
    filename: "broken.png",
    contentType: "image/png",
    data: png,
  });

  assert.equal(response.statusCode, 201);
  const [item] = response.json().data;
  assert.equal(item.thumbnailUrl, null);
  assert.ok(item.url, "the upload itself must survive a failed resize");
});

test("GET /workflows/:id/items lists and filters by status; unauthenticated is 401", async () => {
  const workflow = await createWorkflow();
  await uploadBatch(workflow.id, 2);

  const unauthed = await app.inject({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.equal(unauthed.statusCode, 401);

  const all = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.equal(all.statusCode, 200);
  assert.equal(all.json().data.length, 2);
  assert.equal(all.json().totalRecords, 2);

  const filtered = await authed({
    method: "GET",
    url: `/internal/v1/workflows/${workflow.id}/items?status=failed`,
  });
  assert.equal(filtered.json().data.length, 0);
});

test("GET /workflows/:id/items exposes thumbnailUrl once the best-effort resize has set one", async () => {
  const workflow = await createWorkflow();
  const [item] = (await uploadBatch(workflow.id, 1)).json().data;
  const { itemVersionsRepo } = app.container.cradle;

  const beforeThumbnail = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.equal(beforeThumbnail.json().data[0].thumbnailUrl, null);

  await itemVersionsRepo.setThumbnail(item.currentVersionId, "workflows/x/v1.thumb.webp");

  const afterThumbnail = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` });
  assert.match(afterThumbnail.json().data[0].thumbnailUrl, /^\/internal\/v1\/files\//);
});

test("PATCH /items/:id sets caption/tags and marks the item hand-edited", async () => {
  const workflow = await createWorkflow();
  const [item] = (await uploadBatch(workflow.id, 1)).json().data;

  const patched = await authed({
    method: "PATCH",
    url: `/internal/v1/items/${item.id}`,
    payload: { caption: "sh0t04, my own caption", tags: ["silk", "robe"] },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().caption, "sh0t04, my own caption");
  assert.equal(patched.json().captionEdited, true);

  const empty = await authed({ method: "PATCH", url: `/internal/v1/items/${item.id}`, payload: {} });
  assert.equal(empty.statusCode, 400);

  const missing = await authed({
    method: "PATCH",
    url: `/internal/v1/items/${randomUUID()}`,
    payload: { tags: [] },
  });
  assert.equal(missing.statusCode, 404);
});

test("versions + revert: history is kept and revert only moves the pointer", async () => {
  const workflow = await createWorkflow();
  const [item] = (await uploadBatch(workflow.id, 1)).json().data;
  const { itemVersionsRepo, datasetItemsRepo } = app.container.cradle;

  const secondVersion = await itemVersionsRepo.insert({ itemId: item.id, pathname: "workflows/x/v2.png" });
  await datasetItemsRepo.update(item.id, { currentVersionId: secondVersion.id });

  const versions = await authed({ method: "GET", url: `/internal/v1/items/${item.id}/versions` });
  assert.equal(versions.statusCode, 200);
  assert.equal(versions.json().data.length, 2);
  assert.equal(versions.json().data.find((v) => v.id === secondVersion.id).current, true);

  const firstVersionId = versions.json().data.find((v) => v.id !== secondVersion.id).id;
  const reverted = await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/revert`,
    payload: { version_id: firstVersionId },
  });
  assert.equal(reverted.statusCode, 200);
  assert.equal(reverted.json().currentVersionId, firstVersionId);

  const badVersion = await authed({
    method: "POST",
    url: `/internal/v1/items/${item.id}/revert`,
    payload: { version_id: randomUUID() },
  });
  assert.equal(badVersion.statusCode, 400);
  assert.equal(badVersion.json().error.code, "VERSION_NOT_FOUND");
});

test("DELETE /items/:id removes the item; deleting again is 404", async () => {
  const workflow = await createWorkflow();
  const [item] = (await uploadBatch(workflow.id, 1)).json().data;

  const deleted = await authed({ method: "DELETE", url: `/internal/v1/items/${item.id}` });
  assert.equal(deleted.statusCode, 204);

  const again = await authed({ method: "DELETE", url: `/internal/v1/items/${item.id}` });
  assert.equal(again.statusCode, 404);
});

test("captions job: natural_language captions everything and respects overwrite-protection", async () => {
  const workflow = await createWorkflow();
  const [a, b] = (await uploadBatch(workflow.id, 2)).json().data;

  // Hand-edit one item's caption before running the job.
  await authed({ method: "PATCH", url: `/internal/v1/items/${a.id}`, payload: { caption: "sh0t04, hand edited" } });

  const first = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "natural_language", scope: "all", overwrite_edited: false },
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().status, "succeeded");
  assert.equal(first.json().progress.total, 1, "the hand-edited item is skipped by default");

  const items = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json().data;
  const untouched = items.find((item) => item.id === a.id);
  const captioned = items.find((item) => item.id === b.id);
  assert.equal(untouched.caption, "sh0t04, hand edited", "overwrite-protection held");
  // No trigger word in the stored caption: Trigger word is a later step, and the zip
  // prepends it at build time (dataset-zip.js `captionWithTrigger`).
  assert.doesNotMatch(captioned.caption, /^sh0t04\b/);
  assert.ok(captioned.caption.length > 0);
  assert.equal(captioned.captionEdited, false);

  const jobs = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/jobs` });
  assert.ok(jobs.json().data.some((job) => job.type === "caption" && job.status === "succeeded"));

  const overwritten = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "trigger_only", scope: "all", overwrite_edited: true },
  });
  assert.equal(overwritten.json().progress.total, 2, "overwrite_edited includes the hand-edited item too");

  const afterOverwrite = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/items` })).json()
    .data;
  assert.ok(afterOverwrite.every((item) => item.caption === "sh0t04"), "trigger_only sets the caption to just the trigger word");

  const missingWorkflow = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${randomUUID()}/captions`,
    payload: { style: "natural_language" },
  });
  assert.equal(missingWorkflow.statusCode, 404);

  const badStyle = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "shouting" },
  });
  assert.equal(badStyle.statusCode, 400);
});

test("the captions job sends the item's own image, so captions describe pixels rather than intent", async () => {
  const workflow = await createWorkflow();
  await uploadBatch(workflow.id, 1);

  const { geminiPort } = app.container.cradle;
  const calls = [];
  const realGenerateJson = geminiPort.generateJson.bind(geminiPort);
  geminiPort.generateJson = (prompt, schema, options) => {
    calls.push({ prompt, options });
    return realGenerateJson(prompt, schema, options);
  };

  try {
    const response = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/captions`,
      payload: { style: "natural_language", scope: "all", overwrite_edited: true },
    });
    assert.equal(response.json().status, "succeeded");

    assert.equal(calls.length, 1);
    const [{ prompt, options }] = calls;
    assert.equal(options.images.length, 1, "the item's current version travelled with the prompt");
    assert.ok(Buffer.isBuffer(options.images[0].buffer));
    assert.equal(options.images[0].contentType, "image/png");
    assert.match(prompt, /Caption the attached image/);
  } finally {
    geminiPort.generateJson = realGenerateJson;
  }

  // An item with no rendered version has nothing to look at, so it waits for its image
  // rather than being captioned from intent: Review captions automatically now, and a
  // stopped image captioned from its instruction would keep that caption once retried
  // (specs/010-redesign FR-014).
  const { datasetItemsRepo } = app.container.cradle;
  const orphan = await datasetItemsRepo.insert({
    workflowId: workflow.id,
    slotId: "S99",
    label: "never generated",
    instruction: "turn her head left",
  });
  const blindCalls = [];
  const realAgain = geminiPort.generateJson.bind(geminiPort);
  geminiPort.generateJson = (prompt, schema, options) => {
    blindCalls.push({ prompt, options });
    return realAgain(prompt, schema, options);
  };
  try {
    const response = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/captions`,
      payload: { style: "natural_language", scope: "missing", overwrite_edited: true },
    });
    assert.equal(response.json().status, "succeeded");

    assert.equal(response.json().progress.total, 0, "nothing with an image was left to caption");
    assert.equal(blindCalls.some(({ prompt }) => prompt.includes("never generated")), false);
    assert.equal((await datasetItemsRepo.findById(orphan.id)).caption, null);
  } finally {
    geminiPort.generateJson = realAgain;
    await datasetItemsRepo.remove(orphan.id);
  }
});

test("captions scope=missing only targets items without a caption yet", async () => {
  const workflow = await createWorkflow();
  const [a] = (await uploadBatch(workflow.id, 2)).json().data;
  await authed({ method: "PATCH", url: `/internal/v1/items/${a.id}`, payload: { caption: "sh0t04, already captioned" } });

  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "trigger_only", scope: "missing", overwrite_edited: true },
  });
  assert.equal(response.json().progress.total, 1);
});
