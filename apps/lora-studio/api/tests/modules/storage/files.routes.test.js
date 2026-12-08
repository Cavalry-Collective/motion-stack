import assert from "node:assert/strict";
import { after, test } from "node:test";

import { deriveFileSigKey, signPathname } from "../../../src/shared/utils/file-sig.js";
import { buildTestApp, uploadFile, signIn } from "../../helpers/harness.js";

// Route-level contract for GET /internal/v1/files/* (../../../src/modules/storage/
// controller/routes.js): a session-less RunPod worker or publish destination must be able
// to reach a job input file on the strength of a valid `sig` alone, exactly as
// local-dir.storage.test.js proves the URL builder mints one
// (../../../src/modules/storage/repo/local-dir.storage.js).

const app = await buildTestApp();
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Uploads one reference and returns its storage pathname. */
async function seedReference() {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Sig test workflow", type: "object" },
    })
  ).json();
  const reference = (
    await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
      field: "file",
      filename: "ref.png",
      contentType: "image/png",
      data: png,
    })
  ).json();
  return reference.pathname;
}

function sigFor(pathname) {
  const key = deriveFileSigKey(app.container.cradle.env.SESSION_SECRET);
  return signPathname(key, pathname);
}

test("a valid sig serves the file with no session at all", async () => {
  const pathname = await seedReference();

  const response = await app.inject({ method: "GET", url: `/internal/v1/files/${pathname}?sig=${sigFor(pathname)}` });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "image/png");
  assert.deepEqual(response.rawPayload, png);
});

test("a wrong sig is rejected exactly like a missing one", async () => {
  const pathname = await seedReference();

  const response = await app.inject({
    method: "GET",
    url: `/internal/v1/files/${pathname}?sig=${"0".repeat(64)}`,
  });

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("a sig minted for a different pathname does not carry over", async () => {
  const pathname = await seedReference();
  const otherPathname = await seedReference();

  const response = await app.inject({
    method: "GET",
    url: `/internal/v1/files/${pathname}?sig=${sigFor(otherPathname)}`,
  });

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});

test("a session still serves the file with no sig at all, exactly as before this feature", async () => {
  const pathname = await seedReference();

  const response = await authed({ method: "GET", url: `/internal/v1/files/${pathname}` });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.rawPayload, png);
});

test("a served file is cacheable by the browser for a long time — a locator is never rewritten", async () => {
  const pathname = await seedReference();

  const response = await authed({ method: "GET", url: `/internal/v1/files/${pathname}` });

  assert.equal(response.headers["cache-control"], "private, max-age=31536000, immutable");
});

test("neither a session nor a sig is a 401, as today", async () => {
  const pathname = await seedReference();

  const response = await app.inject({ method: "GET", url: `/internal/v1/files/${pathname}` });

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "NOT_AUTHENTICATED");
});
