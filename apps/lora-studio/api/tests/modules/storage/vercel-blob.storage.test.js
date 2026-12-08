import assert from "node:assert/strict";
import { test } from "node:test";

import { makeVercelBlobStorage } from "../../../src/modules/storage/repo/vercel-blob.storage.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Two locator shapes reach this adapter: the absolute URL its own `put` returns, and the
// bare pathname a *worker* returns (apps/lora-studio/workers/CONTRACTS.md "Files out" — outputs carry
// pathnames only). Both have to come back out of `url()` as something a browser and a
// worker can actually fetch.

const TOKEN = "vercel_blob_rw_store123abc_secretpayload";
const PUBLIC_BASE = "https://store123abc.public.blob.vercel-storage.com";

const storage = (fetchImpl) => makeVercelBlobStorage({ env: { BLOB_READ_WRITE_TOKEN: TOKEN }, fetchImpl });

test("a worker-returned pathname resolves to the store's public URL", () => {
  assert.equal(
    storage().url("workflows/w1/runs/r1/mei_v1_sdxl.safetensors"),
    `${PUBLIC_BASE}/workflows/w1/runs/r1/mei_v1_sdxl.safetensors`,
  );
});

test("a locator this adapter stored is already absolute and is left alone", () => {
  const stored = `${PUBLIC_BASE}/workflows/w1/references/1-face-Ab12Cd.png`;
  assert.equal(storage().url(stored), stored);
});

test("read() fetches the resolved URL, not the raw pathname", async () => {
  const seen = [];
  const fetchImpl = async (requested) => {
    seen.push(requested);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    };
  };

  const file = await storage(fetchImpl).read("workflows/w1/items/S01/v1.png");

  assert.deepEqual(seen, [`${PUBLIC_BASE}/workflows/w1/items/S01/v1.png`]);
  assert.equal(file.contentType, "image/png");
});

test("a token with no store id fails at construction rather than minting broken URLs", () => {
  assert.throws(
    () => makeVercelBlobStorage({ env: { BLOB_READ_WRITE_TOKEN: "not-a-blob-token" } }),
    (error) => error instanceof AppError && error.code === "BLOB_TOKEN_MALFORMED",
  );
});
