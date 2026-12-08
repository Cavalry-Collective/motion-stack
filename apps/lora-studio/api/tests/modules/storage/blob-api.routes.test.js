import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { asValue } from "awilix";

import { buildApp } from "../../../src/app.js";
import { makeLocalDirUploadTokens } from "../../../src/modules/storage/repo/local-dir.upload-tokens.js";
import { buildTestApp, localUploadToken, TEST_PASSWORD, testEnv } from "../../helpers/harness.js";

// The backend's own mount of the Vercel Blob client-upload protocol, exercised the way
// apps/lora-studio/workers/common/lorastudio_common/blob.py drives it: no session, a bearer token this
// backend minted for the job, `?pathname=`, and `x-mpu-*` headers. A deployment with a
// real Blob store never serves these routes at all.

const APP_BASE_URL = "https://studio.test";

const app = await buildTestApp({ envOverrides: { APP_BASE_URL } });
after(() => app.close());

const cradle = () => app.container.cradle;
const JOB_ID = randomUUID();
// Unique per run: LOCAL_STORAGE_DIR is a real directory that outlives the suite, and
// "nothing is stored yet" is only an assertion if nothing was stored last time either.
const PREFIX = `workflows/${randomUUID()}/runs/r1`;
const token = () => localUploadToken(app, { jobId: JOB_ID, prefix: PREFIX });

/** blob.py's single-PUT call: `PUT {api}/?pathname=<urlencoded>` with the raw bytes. */
function put({ pathname, body, bearer = token(), contentType = "image/png" }) {
  return app.inject({
    method: "PUT",
    url: `/internal/v1/blob/?pathname=${encodeURIComponent(pathname)}`,
    headers: {
      authorization: `Bearer ${bearer}`,
      "x-api-version": "12",
      "x-vercel-blob-store-id": "local",
      "x-content-type": contentType,
      "x-vercel-blob-access": "public",
    },
    payload: body,
  });
}

/** blob.py's multipart call: `POST {api}/mpu?pathname=…` with `x-mpu-action`. */
function mpu({ pathname, action, body, headers = {}, bearer = token() }) {
  return app.inject({
    method: "POST",
    url: `/internal/v1/blob/mpu?pathname=${encodeURIComponent(pathname)}`,
    headers: {
      authorization: `Bearer ${bearer}`,
      "x-api-version": "12",
      "x-content-type": "application/octet-stream",
      "x-mpu-action": action,
      ...headers,
    },
    payload: body,
  });
}

test("local-dir mints a prefix-scoped token and points the worker at this backend", async () => {
  const tokens = makeLocalDirUploadTokens({
    env: { SESSION_SECRET: "x".repeat(32), APP_BASE_URL },
  });

  const minted = tokens.mintJobToken({ jobId: JOB_ID, prefix: PREFIX });
  assert.equal(minted.apiUrl, `${APP_BASE_URL}/internal/v1/blob`);
  // blob.py reads the store id as the token's fourth `_`-separated segment and refuses
  // anything that has none, so the shape matters even with no store behind it.
  assert.equal(minted.token.split("_")[3], "local");
  // The token_url exchange hands back the very same token — one credential per job.
  assert.equal(await tokens.mint({ jobId: JOB_ID, prefix: PREFIX }), minted.token);

  // Determinism: a requeue replaying a stored payload must produce the identical input.
  assert.equal(tokens.mintJobToken({ jobId: JOB_ID, prefix: PREFIX }).token, minted.token);
  assert.notEqual(tokens.mintJobToken({ jobId: JOB_ID, prefix: "other/prefix" }).token, minted.token);
});

test("a single PUT stores the bytes and answers in the shape the SDK does", async () => {
  const pathname = `${PREFIX}/sample.png`;
  const bytes = Buffer.from("pixels-and-then-some");

  const response = await put({ pathname, body: bytes });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().pathname, pathname);
  assert.match(response.json().url, /^https:\/\/studio\.test\/internal\/v1\/files\//);

  const stored = await cradle().storagePort.read(pathname);
  assert.deepEqual(stored.buffer, bytes);
  assert.equal(stored.contentType, "image/png", "x-content-type is what the file is served as");
});

test("a PUT is refused without a valid token, or outside the token's prefix", async () => {
  const bytes = Buffer.from("pixels");

  const noToken = await app.inject({
    method: "PUT",
    url: `/internal/v1/blob/?pathname=${encodeURIComponent(`${PREFIX}/nope.png`)}`,
    payload: bytes,
  });
  assert.equal(noToken.statusCode, 401);
  assert.equal(noToken.json().error.code, "UPLOAD_NOT_AUTHORISED");

  // A token signed with a different key: the signature is the whole credential.
  const forged = await put({
    pathname: `${PREFIX}/nope.png`,
    body: bytes,
    bearer: `${token().slice(0, -1)}${token().endsWith("a") ? "b" : "a"}`,
  });
  assert.equal(forged.statusCode, 401);

  // A valid token for *another* job cannot be aimed at this prefix.
  const otherJob = await put({
    pathname: `${PREFIX}/nope.png`,
    body: bytes,
    bearer: localUploadToken(app, { jobId: randomUUID(), prefix: "workflows/w9/runs/r9" }),
  });
  assert.equal(otherJob.statusCode, 400);
  assert.equal(otherJob.json().error.code, "UPLOAD_PATHNAME_NOT_ALLOWED");

  // …and neither can a pathname that only looks like it starts with the prefix, or that
  // tries to climb back out of it.
  for (const pathname of [`${PREFIX}-evil/nope.png`, `${PREFIX}/../../evil.png`]) {
    const escape = await put({ pathname, body: bytes });
    assert.equal(escape.statusCode, 400, pathname);
    assert.equal(escape.json().error.code, "UPLOAD_PATHNAME_NOT_ALLOWED", pathname);
  }

  assert.equal(await cradle().storagePort.read(`${PREFIX}/nope.png`), null);
});

test("a multipart upload reassembles byte-identically through create/upload/complete", async () => {
  const pathname = `${PREFIX}/mei.safetensors`;
  const first = Buffer.alloc(1024, 0x11);
  const second = Buffer.from("the tail of the file");

  const created = await mpu({ pathname, action: "create" });
  assert.equal(created.statusCode, 200);
  const { key, uploadId } = created.json();
  assert.equal(key, pathname, "blob.py echoes `key` back as x-mpu-key");
  assert.ok(uploadId);

  const partHeaders = (partNumber) => ({
    "x-mpu-key": encodeURIComponent(key),
    "x-mpu-upload-id": uploadId,
    "x-mpu-part-number": String(partNumber),
  });

  const parts = [];
  for (const [index, chunk] of [first, second].entries()) {
    const uploaded = await mpu({
      pathname,
      action: "upload",
      body: chunk,
      headers: partHeaders(index + 1),
    });
    assert.equal(uploaded.statusCode, 200);
    parts.push({ partNumber: index + 1, etag: uploaded.json().etag });
  }
  assert.equal(new Set(parts.map((part) => part.etag)).size, 2, "etags are per-part");

  // Nothing is stored until complete — parts are staged, not written.
  assert.equal(await cradle().storagePort.read(pathname), null);

  const completed = await mpu({
    pathname,
    action: "complete",
    body: JSON.stringify(parts),
    headers: { ...partHeaders(2), "content-type": "application/json" },
  });
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.json().pathname, pathname);

  const stored = await cradle().storagePort.read(pathname);
  assert.deepEqual(stored.buffer, Buffer.concat([first, second]));

  // The staged upload is gone: completing twice is not a second write.
  const replay = await mpu({
    pathname,
    action: "complete",
    body: JSON.stringify(parts),
    headers: { ...partHeaders(2), "content-type": "application/json" },
  });
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json().error.code, "UPLOAD_NOT_STARTED");
});

test("a part cannot be uploaded against an unknown upload id, or a different pathname", async () => {
  const pathname = `${PREFIX}/other.safetensors`;
  const { uploadId } = (await mpu({ pathname, action: "create" })).json();

  const unknown = await mpu({
    pathname,
    action: "upload",
    body: Buffer.from("x"),
    headers: { "x-mpu-upload-id": randomUUID(), "x-mpu-part-number": "1" },
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error.code, "UPLOAD_NOT_STARTED");

  const wrongPathname = await mpu({
    pathname: `${PREFIX}/elsewhere.safetensors`,
    action: "upload",
    body: Buffer.from("x"),
    headers: { "x-mpu-upload-id": uploadId, "x-mpu-part-number": "1" },
  });
  assert.equal(wrongPathname.statusCode, 400);
  assert.equal(wrongPathname.json().error.code, "UPLOAD_NOT_STARTED");
});

test("a deployment with a Blob store does not serve the protocol at all", async () => {
  const blobApp = await buildApp({
    env: testEnv({ APP_BASE_URL }),
    // A vercel-blob-shaped port: `mint` only, no `mintJobToken`.
    overrides: { uploadTokenPort: asValue({ mint: async () => "vercel_blob_client_st0re_x" }) },
  });
  await blobApp.ready();

  const response = await blobApp.inject({
    method: "PUT",
    url: `/internal/v1/blob/?pathname=${encodeURIComponent(`${PREFIX}/x.png`)}`,
    headers: { authorization: `Bearer ${token()}` },
    payload: Buffer.from("pixels"),
  });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error.code, "BLOB_API_NOT_ENABLED");

  // The password login still parses JSON: the raw body parser on these two routes is
  // encapsulated to them and replaces nothing app-wide.
  const login = await blobApp.inject({
    method: "POST",
    url: "/internal/v1/auth/login",
    payload: { password: TEST_PASSWORD },
  });
  assert.equal(login.statusCode, 200);

  await blobApp.close();
});
