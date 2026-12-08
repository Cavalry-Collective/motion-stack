import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPlannerPrompt, buildSlotSkeleton, defaultAxesForType, PLANNER_SCHEMA } from "../../../src/modules/workflows/domain/planner.js";
import { ITEM_CAPTION_SCHEMA } from "../../../src/modules/dataset/domain/captions.js";
import { makeFixtureGemini } from "../../../src/modules/gemini/repo/fixture-gemini.js";
import { AppError } from "../../../src/shared/utils/errors.js";

test("the fixture answers a planner prompt with one instruction per listed slot", async () => {
  const axes = defaultAxesForType("character");
  const skeleton = buildSlotSkeleton({ axes });
  const prompt = buildPlannerPrompt({
    workflow: { type: "character", name: "Mei", triggerWord: "me1char", description: null },
    axes,
    slotSkeleton: skeleton,
  });

  const raw = await makeFixtureGemini().generateJson(prompt, PLANNER_SCHEMA);

  assert.equal(raw.slots.length, skeleton.length);
  assert.deepEqual(
    raw.slots.map((slot) => slot.slot_id),
    skeleton.map((slot) => slot.slotId),
  );
  for (const slot of raw.slots) {
    assert.ok(slot.instruction.length > 0);
  }
});

test("the fixture answers an item-caption prompt with a description and tags", async () => {
  const raw = await makeFixtureGemini().generateJson(
    'Caption image slot "three-quarter" for a LoRA training dataset.\nRespond with one natural-language sentence...',
    ITEM_CAPTION_SCHEMA,
  );

  assert.match(raw.description, /three-quarter/);
  assert.ok(Array.isArray(raw.tags) && raw.tags.length > 0);
});

test("an unregistered schema title is a clear 502, not a silent empty object", async () => {
  await assert.rejects(
    async () => makeFixtureGemini().generateJson("anything", { title: "Unknown" }),
    (error) => error instanceof AppError && error.statusCode === 502 && error.code === "GEMINI_FIXTURE_UNKNOWN_SCHEMA",
  );
});
