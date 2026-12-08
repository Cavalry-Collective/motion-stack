import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { makeLocalDirStorage } from "../../../src/modules/storage/repo/local-dir.storage.js";
import { deriveFileSigKey, signPathname } from "../../../src/shared/utils/file-sig.js";
import { AppError } from "../../../src/shared/utils/errors.js";

const SESSION_SECRET = "storage-test-session-secret-32-chars-min";

let baseDir;
let storage;

before(async () => {
  baseDir = await mkdtemp(join(tmpdir(), "lora-studio-storage-test-"));
  storage = makeLocalDirStorage({ env: { LOCAL_STORAGE_DIR: baseDir, SESSION_SECRET } });
});

after(() => rm(baseDir, { recursive: true, force: true }));

test("a stored file round-trips its bytes and content type", async () => {
  const buffer = Buffer.from("hello world");
  const stored = await storage.put({ pathname: "workflows/w1/references/1-face.png", buffer, contentType: "image/png" });

  assert.equal(stored.locator, "workflows/w1/references/1-face.png");
  assert.equal(stored.url, "/internal/v1/files/workflows/w1/references/1-face.png");

  const read = await storage.read(stored.locator);
  assert.deepEqual(read.buffer, buffer);
  assert.equal(read.contentType, "image/png");
});

test("url() reconstructs the same path without touching disk", () => {
  assert.equal(storage.url("workflows/w1/references/1-face.png"), "/internal/v1/files/workflows/w1/references/1-face.png");
});

test("reading a locator that was never written returns null, not an error", async () => {
  assert.equal(await storage.read("nope/never-written.png"), null);
});

test("remove() is idempotent — removing twice is not an error", async () => {
  const { locator } = await storage.put({ pathname: "to-delete.png", buffer: Buffer.from("x"), contentType: "image/png" });
  await storage.remove(locator);
  await storage.remove(locator);
  assert.equal(await storage.read(locator), null);
});

test("a locator that tries to escape the base directory is rejected", async () => {
  await assert.rejects(
    () => storage.put({ pathname: "../../etc/passwd", buffer: Buffer.from("x"), contentType: "text/plain" }),
    (error) => error instanceof AppError && error.code === "INVALID_STORAGE_LOCATOR",
  );
});

// Signed URLs are what lets a session-less RunPod worker or publish destination download
// a job input (../../../src/modules/storage/controller/routes.js accepts either a session
// or this sig for the exact pathname requested).

test("url({ signed: true }) appends an HMAC sig over the pathname; the default stays untouched", () => {
  const pathname = "workflows/w1/references/1-face.png";
  const key = deriveFileSigKey(SESSION_SECRET);
  const expectedSig = signPathname(key, pathname);

  assert.equal(storage.url(pathname, { signed: true }), `/internal/v1/files/${pathname}?sig=${expectedSig}`);
  // Every existing (session-authenticated, frontend-facing) call site is unaffected.
  assert.equal(storage.url(pathname), `/internal/v1/files/${pathname}`);
});

test("url({ signed: true }) resolves against APP_BASE_URL when it is set, so a tunnel URL propagates", () => {
  const pathname = "workflows/w1/dataset/dataset.zip";
  const tunnelStorage = makeLocalDirStorage({
    env: { LOCAL_STORAGE_DIR: baseDir, SESSION_SECRET, APP_BASE_URL: "https://tunnel.example.com" },
  });
  const key = deriveFileSigKey(SESSION_SECRET);
  const expectedSig = signPathname(key, pathname);

  assert.equal(
    tunnelStorage.url(pathname, { signed: true }),
    `https://tunnel.example.com/internal/v1/files/${pathname}?sig=${expectedSig}`,
  );
  // Unsigned calls on the same adapter stay relative — only `signed: true` goes absolute.
  assert.equal(tunnelStorage.url(pathname), `/internal/v1/files/${pathname}`);
});
