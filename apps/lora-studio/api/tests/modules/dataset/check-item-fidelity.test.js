import assert from "node:assert/strict";
import { test } from "node:test";

import { makeCheckItemFidelity } from "../../../src/modules/dataset/service/check-item-fidelity.js";

// Use-case test with in-memory fakes of the ports (apps/lora-studio/api/CLAUDE.md "Testing the
// rings") — asserts the gate's orchestration: the verdict persisted on the version, and the
// paths where the gate must stand down.

const passingScores = { identity: 0.9, skin_texture: 0.8, physique: 0.8, style: 0.8, reasons: [] };
const driftedScores = { ...passingScores, identity: 0.4, reasons: ["different person"] };

function buildWorld({ versions, scores, geminiError = null, item: itemOverrides = {} } = {}) {
  const item = {
    id: "item-1",
    workflowId: "wf-1",
    sourceReferenceId: "ref-1",
    instruction: "Change the viewpoint to a left profile.",
    status: "generated",
    ...itemOverrides,
  };
  const versionRows = versions ?? [{ id: "v-1", itemId: "item-1", pathname: "items/S01/v1.png" }];
  const world = {
    fidelityWrites: [],
    itemUpdates: [],
    geminiCalls: [],
  };

  const checkItemFidelity = makeCheckItemFidelity({
    datasetItemsRepo: {
      findById: async (id) => (id === item.id ? item : null),
      update: async (id, patch) => {
        world.itemUpdates.push({ id, ...patch });
        return { ...item, status: patch.status ?? item.status };
      },
    },
    itemVersionsRepo: {
      findById: async (id) => versionRows.find((version) => version.id === id) ?? null,
      setFidelity: async (id, fidelity) => {
        world.fidelityWrites.push({ id, fidelity });
        return { id, fidelity };
      },
    },
    referencesRepo: {
      findById: async (id) =>
        id === "ref-1" ? { id: "ref-1", pathname: "references/ref-1.png" } : null,
    },
    storagePort: {
      read: async (pathname) => ({ buffer: Buffer.from(pathname), contentType: "image/png" }),
    },
    settingsRepo: { find: async () => ({ defaults: {} }) },
    geminiPort: {
      generateJson: async (prompt, schema, options) => {
        world.geminiCalls.push({ prompt, schema, options });
        if (geminiError) throw geminiError;
        return scores ?? passingScores;
      },
    },
  });

  return { checkItemFidelity, world };
}

test("a faithful version gets its verdict stored and triggers nothing else", async () => {
  const { checkItemFidelity, world } = buildWorld();
  const verdict = await checkItemFidelity({ itemId: "item-1", versionId: "v-1" });

  assert.equal(verdict.pass, true);
  assert.deepEqual(world.fidelityWrites, [{ id: "v-1", fidelity: verdict }]);
  assert.deepEqual(world.itemUpdates, []);

  // The judge saw both labeled images and the slot's instruction.
  const [{ prompt, options }] = world.geminiCalls;
  assert.deepEqual(
    options.images.map((image) => image.key),
    ["REFERENCE", "CANDIDATE"],
  );
  assert.ok(prompt.includes("Change the viewpoint to a left profile."));
});

test("a drifted version keeps its failing verdict and stays the current image", async () => {
  const { checkItemFidelity, world } = buildWorld({ scores: driftedScores });
  const verdict = await checkItemFidelity({ itemId: "item-1", versionId: "v-1" });

  assert.equal(verdict.pass, false);
  assert.deepEqual(world.fidelityWrites, [{ id: "v-1", fidelity: verdict }]);
  assert.deepEqual(world.itemUpdates, []);
});

test("a judge outage is recorded on the version and never costs the delivered image", async () => {
  const { checkItemFidelity, world } = buildWorld({ geminiError: new Error("gemini is down") });
  const verdict = await checkItemFidelity({ itemId: "item-1", versionId: "v-1" });

  assert.equal(verdict, null);
  assert.deepEqual(world.fidelityWrites, [{ id: "v-1", fidelity: { error: "gemini is down" } }]);
  assert.deepEqual(world.itemUpdates, []);
});

test("upload-mode items are ground truth — the gate stands down without calling the judge", async () => {
  const { checkItemFidelity, world } = buildWorld({ item: { sourceReferenceId: null } });
  const verdict = await checkItemFidelity({ itemId: "item-1", versionId: "v-1" });

  assert.equal(verdict, null);
  assert.deepEqual(world.geminiCalls, []);
  assert.deepEqual(world.fidelityWrites, []);
});
