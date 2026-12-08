import assert from "node:assert/strict";
import { test } from "node:test";

import { makeGenerateItemThumbnail } from "../../../src/modules/dataset/service/generate-item-thumbnail.js";

// Use-case test with in-memory fakes of the ports (apps/lora-studio/api/CLAUDE.md "Testing the
// rings") — asserts the resize's orchestration and its best-effort contract: nothing
// here may ever throw in a way that could cost the delivered image (see the webhook's
// own `.catch(() => null)` around this call).

// A real 1x1 PNG (stub-runpod.js PLACEHOLDER_PNG) so sharp genuinely decodes and
// re-encodes it, rather than asserting against a mocked image library.
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function buildWorld({ version, image = { buffer: ONE_PIXEL_PNG, contentType: "image/png" } } = {}) {
  const item = { id: "item-1", workflowId: "wf-1" };
  const versionRow = version ?? { id: "v-1", itemId: "item-1", pathname: "workflows/wf-1/items/v1.png" };
  const world = { puts: [], thumbnailWrites: [] };

  const generateItemThumbnail = makeGenerateItemThumbnail({
    datasetItemsRepo: {
      findById: async (id) => (id === item.id ? item : null),
    },
    itemVersionsRepo: {
      findById: async (id) => (id === versionRow.id ? versionRow : null),
      setThumbnail: async (id, thumbnailPathname) => {
        world.thumbnailWrites.push({ id, thumbnailPathname });
        return { ...versionRow, thumbnailPathname };
      },
    },
    storagePort: {
      read: async (pathname) => (pathname === versionRow.pathname ? image : null),
      put: async ({ pathname, buffer, contentType }) => {
        world.puts.push({ pathname, buffer, contentType });
        return { locator: pathname, url: `https://cdn.test/${pathname}` };
      },
    },
  });

  return { generateItemThumbnail, world };
}

test("a generated version's image is resized, stored, and pointed at from the version", async () => {
  const { generateItemThumbnail, world } = buildWorld();
  const result = await generateItemThumbnail({ itemId: "item-1", versionId: "v-1" });

  assert.equal(world.puts.length, 1);
  const [stored] = world.puts;
  assert.match(stored.pathname, /^workflows\/wf-1\/items\//);
  assert.equal(stored.contentType, "image/webp");
  assert.ok(stored.buffer.length > 0);

  assert.deepEqual(world.thumbnailWrites, [{ id: "v-1", thumbnailPathname: stored.pathname }]);
  assert.equal(result.thumbnailPathname, stored.pathname);
});

test("a missing item stands down without touching storage", async () => {
  const { generateItemThumbnail, world } = buildWorld();
  const result = await generateItemThumbnail({ itemId: "no-such-item", versionId: "v-1" });

  assert.equal(result, null);
  assert.deepEqual(world.puts, []);
});

test("a missing version stands down without touching storage", async () => {
  const { generateItemThumbnail, world } = buildWorld();
  const result = await generateItemThumbnail({ itemId: "item-1", versionId: "no-such-version" });

  assert.equal(result, null);
  assert.deepEqual(world.puts, []);
});

test("a version whose image bytes are gone stands down without touching storage", async () => {
  const { generateItemThumbnail, world } = buildWorld({ image: null });
  const result = await generateItemThumbnail({ itemId: "item-1", versionId: "v-1" });

  assert.equal(result, null);
  assert.deepEqual(world.puts, []);
});

test("an undecodable image stands down without touching storage", async () => {
  const { generateItemThumbnail, world } = buildWorld({
    image: { buffer: Buffer.from("not an image"), contentType: "image/png" },
  });

  const result = await generateItemThumbnail({ itemId: "item-1", versionId: "v-1" });

  assert.equal(result, null);
  assert.deepEqual(world.puts, []);
  assert.deepEqual(world.thumbnailWrites, []);
});
