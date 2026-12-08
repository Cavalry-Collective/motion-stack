import assert from "node:assert/strict";
import { test } from "node:test";

import { clothingRule, dressedInstruction, referenceClothingInstruction } from "../../../src/modules/workflows/domain/clothing.js";

test("a character keeps the photos' clothing by default; the base layer is skin-toned athletic wear that stays on", () => {
  assert.equal(clothingRule({ type: "character" }), null);
  const rule = clothingRule({ type: "character", clothingMode: "plain_fitted" });
  assert.match(rule, /Change the clothing to plain, opaque, fitted athletic wear matching the subject's skin tone/);
  assert.match(rule, /close-ups and head shots included/);
  assert.match(rule, /stay on and opaque in every image/);
});

test("custom clothing uses the creator's words, and falls back to the base layer when there are none", () => {
  const rule = clothingRule({ type: "character", clothingMode: "custom", clothingDescription: " a red sari " });
  assert.match(rule, /Change the clothing to a red sari\./);
  assert.doesNotMatch(rule, /athletic wear/);
  assert.match(clothingRule({ type: "character", clothingMode: "custom", clothingDescription: "" }), /athletic wear/);
});

test("kept clothing and every other type leave the reference's clothing alone", () => {
  assert.equal(clothingRule({ type: "character", clothingMode: "keep" }), null);
  // Elsewhere clothing is the concept or part of the scene.
  assert.equal(clothingRule({ type: "clothing" }), null);
  assert.equal(clothingRule({ type: "object" }), null);
});

test("the reference photo gets a clothing-only edit, or none when the clothing stays", () => {
  assert.equal(referenceClothingInstruction({ type: "character" }), null);
  const instruction = referenceClothingInstruction({ type: "character", clothingMode: "plain_fitted" });
  assert.match(instruction, /^Change the clothing to plain, opaque, fitted athletic wear/);
  assert.match(instruction, /Keep the person's identity, .*pose, framing, lighting and background unchanged\.$/);
  assert.equal(referenceClothingInstruction({ type: "character", clothingMode: "keep" }), null);
  assert.equal(referenceClothingInstruction({ type: "location" }), null);
});

test("every edit instruction wears the current clothing exactly once", () => {
  const custom = { type: "character", clothingMode: "custom", clothingDescription: "a black wetsuit" };
  assert.equal(
    dressedInstruction(custom, "High angle, looking up. Keep the face unchanged."),
    "Change the clothing to a black wetsuit. High angle, looking up. Keep the face unchanged.",
  );
  // Already dressed: unchanged. Dressed for an older choice: the old clothing is replaced.
  const dressed = dressedInstruction(custom, "High angle.");
  assert.equal(dressedInstruction(custom, dressed), dressed);
  const fromBaseLayer = dressedInstruction({ type: "character", clothingMode: "plain_fitted" }, "High angle.");
  assert.equal(dressedInstruction(custom, fromBaseLayer), dressed);
  // Keeping the photos' clothing drops a stale clothing sentence; other types are left alone.
  assert.equal(dressedInstruction({ type: "character", clothingMode: "keep" }, dressed), "High angle.");
  assert.equal(dressedInstruction({ type: "location" }, "Change the clothing to x. Dusk."), "Change the clothing to x. Dusk.");
});
