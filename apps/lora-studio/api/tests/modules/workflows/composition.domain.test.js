import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ATTRIBUTE_VALUES,
  BANDS,
  composeSlots,
  compositionFields,
  derivedAxes,
  DATASET_SIZES,
  sizeOfRecipe,
  labelFor,
  removeSlot,
  resetSlot,
  resetTuned,
  shotMix,
  tuneSlot,
} from "../../../src/modules/workflows/domain/composition.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Domain-ring unit tests: pure rules, no database, no HTTP, no planner.

const countsOf = (slots) => ["close", "bust", "body"].map((band) => slots.filter((slot) => slot.band === band).length);

const SIZES = ["low", "standard", "max"];
const tally = (shots, key) =>
  shots.reduce((counts, shot) => ({ ...counts, [shot[key]]: (counts[shot[key]] ?? 0) + 1 }), {});
const allShots = (size) => Object.values(shotMix(size)).flat();

// ── Shot mix: counts add up per size ────────────────────────────────────────────────

test("Low plans 12 images, Standard 16 and Max 24; a plan from before the choice keeps its family's count", () => {
  assert.deepEqual(DATASET_SIZES, { low: 12, standard: 16, max: 24 });
  for (const size of SIZES) {
    assert.equal(allShots(size).length, DATASET_SIZES[size], size);
    assert.equal(composeSlots({ family: "sdxl", size }).length, DATASET_SIZES[size], size);
  }
  assert.equal(sizeOfRecipe({ focus: 50 }, "flux"), "standard");
  assert.equal(sizeOfRecipe({ focus: 50 }, "krea"), "standard");
  assert.equal(sizeOfRecipe({ focus: 50 }, "sdxl"), "max");
  assert.equal(sizeOfRecipe({ focus: 50 }, null), "max");
  assert.equal(sizeOfRecipe({ size: "standard" }, "sdxl"), "standard");
});

test("framing splits 4/5/3 at Low, 6/6/4 at Standard and 9/9/6 at Max", () => {
  const expected = { low: [4, 5, 3], standard: [6, 6, 4], max: [9, 9, 6] };
  for (const size of SIZES) {
    const mix = shotMix(size);
    assert.deepEqual([mix.close.length, mix.bust.length, mix.body.length], expected[size], size);
    assert.deepEqual(countsOf(composeSlots({ family: "flux", size })), expected[size], size);
  }
});

// ── Shot mix: angle distribution matches the table ──────────────────────────────────

test("angles across the set match the table at every size", () => {
  const expected = {
    low: { front: 3, threeQuarter: 4, profile: 2, "high angle": 1, "low angle": 1, back: 1, "over the shoulder": 0 },
    standard: { front: 3, threeQuarter: 6, profile: 3, "high angle": 1, "low angle": 1, back: 1, "over the shoulder": 1 },
    max: { front: 5, threeQuarter: 9, profile: 4, "high angle": 2, "low angle": 1, back: 2, "over the shoulder": 1 },
  };
  for (const size of SIZES) {
    const viewpoints = tally(allShots(size), "viewpoint");
    const count = (value) => viewpoints[value] ?? 0;
    assert.deepEqual(
      {
        front: count("front"),
        threeQuarter: count("3/4 left") + count("3/4 right"),
        profile: count("profile left") + count("profile right"),
        "high angle": count("high angle"),
        "low angle": count("low angle"),
        back: count("back"),
        "over the shoulder": count("over the shoulder"),
      },
      expected[size],
      size,
    );
  }
});

test("three-quarter and profile views are split between left and right", () => {
  for (const size of SIZES) {
    const viewpoints = tally(allShots(size), "viewpoint");
    for (const view of ["3/4", "profile"]) {
      const left = viewpoints[`${view} left`] ?? 0;
      const right = viewpoints[`${view} right`] ?? 0;
      assert.ok(left > 0 && right > 0 && Math.abs(left - right) <= 1, `${size} ${view}: ${left}/${right}`);
    }
  }
});

test("the back view is never a close-up, and a close-up cannot be tuned to it", () => {
  for (const size of SIZES) {
    assert.ok(shotMix(size).close.every((shot) => shot.viewpoint !== "back"), size);
  }
  const [close] = composeSlots({ family: "flux", size: "standard" });
  assert.throws(() => tuneSlot(close, { viewpoint: "back" }), (error) => error instanceof AppError && error.code === "PLAN_ATTRIBUTE_INVALID");
  const bust = composeSlots({ family: "flux", size: "standard" }).find((slot) => slot.band === "bust");
  assert.equal(tuneSlot(bust, { viewpoint: "back" }).attributes.viewpoint, "back");
});

test("expressions are about half neutral, and none is extreme", () => {
  for (const size of SIZES) {
    const mix = shotMix(size);
    const faces = [...mix.close, ...mix.bust];
    const neutral = faces.filter((shot) => shot.expression === "neutral").length;
    assert.ok(Math.abs(neutral - faces.length / 2) <= 1, `${size}: ${neutral} of ${faces.length}`);
    assert.ok(faces.every((shot) => ["neutral", "smile", "serious", "laugh"].includes(shot.expression)), size);
  }
});

// ── Shot mix: contexts vary ─────────────────────────────────────────────────────────

test("every image in a set has its own background, close-ups included", () => {
  for (const size of SIZES) {
    const shots = allShots(size);
    assert.ok(shots.every((shot) => shot.context), size);
    assert.equal(new Set(shots.map((shot) => shot.context)).size, shots.length, size);
  }
  assert.ok(BANDS.close.fields.includes("context"));
  for (const shot of allShots("max")) {
    for (const [field, value] of Object.entries(shot)) assert.ok(ATTRIBUTE_VALUES[field].includes(value), `${field}: ${value}`);
  }
});

// ── Composing slots ─────────────────────────────────────────────────────────────────

test("a fresh composition is numbered in band order and every slot is owed an instruction", () => {
  const slots = composeSlots({ family: "flux" });
  assert.equal(slots.length, 16);
  assert.deepEqual(slots.slice(0, 2).map((slot) => slot.slot_id), ["S01", "S02"]);
  assert.equal(slots.at(-1).slot_id, "S16");
  assert.ok(slots.every((slot) => slot.needs_instruction === true && slot.instruction === ""));
  assert.ok(slots.every((slot) => slot.tuned === false));
  assert.deepEqual(Object.keys(slots[0].attributes).sort(), ["context", "expression", "viewpoint"]);
  assert.deepEqual(Object.keys(slots[6].attributes).sort(), ["context", "expression", "viewpoint"]);
  assert.deepEqual(Object.keys(slots[12].attributes).sort(), ["context", "pose", "viewpoint"]);
  assert.equal(slots[0].label, "shot distance: face · viewpoint: front · context: plain studio backdrop · expression: neutral");
  assert.equal(slots[12].label, "shot distance: full-body · viewpoint: front · context: garden in soft shade · pose: standing");
});

test("a size change keeps the slots the new mix still holds, and their instructions", () => {
  const written = composeSlots({ family: "flux", size: "standard" }).map((slot) => ({
    ...slot,
    instruction: `Write ${slot.slot_id}.`,
    needs_instruction: false,
  }));
  const low = composeSlots({ family: "flux", size: "low", slots: written });
  assert.deepEqual(countsOf(low), [4, 5, 3]);
  // The mix itself, whatever the slots were before.
  assert.deepEqual(
    low.map((slot) => slot.attributes),
    Object.values(shotMix("low")).flat(),
  );
  // The front close-up is the same shot at both sizes, so it keeps its instruction.
  assert.equal(low[0].instruction, "Write S01.");
  assert.equal(low[0].needs_instruction, false);
});

test("a tuned slot survives a size change, and a band holds more than the mix only for tuned slots", () => {
  let slots = composeSlots({ family: "flux", size: "max" });
  slots = slots.map((slot) => (slot.band === "close" ? tuneSlot(slot, { expression: "laugh" }) : slot));
  const smaller = composeSlots({ family: "flux", size: "low", slots });
  assert.deepEqual(countsOf(smaller), [9, 5, 3]);
  const released = composeSlots({ family: "flux", size: "low", slots: resetTuned(smaller) });
  assert.deepEqual(countsOf(released), [4, 5, 3]);
});

test("a plan composed before the fixed mix is refitted to it, keeping its tuned slots", () => {
  const legacy = [
    { slot_id: "S01", band: "close", attributes: { viewpoint: "front", expression: "sad" }, defaults: { viewpoint: "front", expression: "neutral" }, tuned: true, instruction: "", needs_instruction: true },
    { slot_id: "S02", band: "close", attributes: { viewpoint: "3/4 left", expression: "neutral" }, defaults: { viewpoint: "3/4 left", expression: "neutral" }, tuned: false, instruction: "Turn left.", needs_instruction: false },
  ];
  const refitted = composeSlots({ family: "flux", size: "standard", slots: legacy });
  assert.equal(refitted.length, 16);
  const close = refitted.filter((slot) => slot.band === "close");
  assert.equal(close.length, 6);
  assert.equal(close.find((slot) => slot.tuned).attributes.expression, "sad", "the tuned slot stays");
  assert.ok(close.every((slot) => slot.attributes.context || slot.tuned), "the refitted close-ups carry a background");
});

test("tuning relabels the slot and clears what described the old attributes", () => {
  const [slot] = composeSlots({ family: "flux" });
  const written = {
    ...slot,
    instruction: "Turn to face the camera.",
    hand_edited: true,
    needs_instruction: false,
    operation: "reuse",
    source_reference_id: "ref-1",
    changes: [{ axis: "viewpoint", to: "front" }],
  };
  const tuned = tuneSlot(written, { viewpoint: "profile left" });
  assert.equal(tuned.tuned, true);
  assert.equal(tuned.attributes.viewpoint, "profile left");
  assert.equal(tuned.attributes.expression, "neutral", "untouched attributes stay");
  assert.equal(tuned.label, "shot distance: face · viewpoint: profile left · context: plain studio backdrop · expression: neutral");
  assert.equal(tuned.instruction, "");
  assert.equal(tuned.hand_edited, false);
  assert.equal(tuned.needs_instruction, true);
  assert.equal(tuned.operation, "edit");
  assert.equal(tuned.source_reference_id, undefined);
  assert.deepEqual(tuned.defaults, slot.attributes, "the defaults are what reset returns to");

  const reset = resetSlot(tuned);
  assert.equal(reset.tuned, false);
  assert.deepEqual(reset.attributes, slot.attributes);
  assert.equal(reset.label, slot.label);
  assert.equal(reset.needs_instruction, true);
});

test("tuning refuses a field the band cannot vary and a value outside the catalogue", () => {
  const slots = composeSlots({ family: "flux" });
  const close = slots[0];
  assert.throws(() => tuneSlot(close, { pose: "walking" }), (error) => error instanceof AppError && error.code === "PLAN_ATTRIBUTE_INVALID");
  assert.throws(() => tuneSlot(close, { viewpoint: "from above" }), (error) => error instanceof AppError && error.code === "PLAN_ATTRIBUTE_INVALID");
  // Every catalogue value the band does not exclude is accepted for a field it has.
  for (const value of ATTRIBUTE_VALUES.viewpoint.filter((value) => value !== "back")) {
    assert.ok(tuneSlot(close, { viewpoint: value }));
  }
  assert.ok(BANDS.body.fields.includes("pose"));
});

test("removing a slot renumbers the rest and the next recipe move refills the band", () => {
  const slots = composeSlots({ family: "flux" });
  const fewer = removeSlot(slots, "S02");
  assert.equal(fewer.length, 15);
  assert.deepEqual(fewer.slice(0, 2).map((slot) => slot.attributes.viewpoint), ["front", "3/4 right"]);
  assert.deepEqual(fewer.slice(0, 2).map((slot) => slot.slot_id), ["S01", "S02"]);
  const refilled = composeSlots({ family: "flux", slots: fewer });
  assert.equal(refilled.length, 16);
  // The refill is the shot that was removed, so the mix is whole again.
  assert.deepEqual(
    refilled.map((slot) => slot.attributes).sort((a, b) => a.context.localeCompare(b.context)),
    slots.map((slot) => slot.attributes).sort((a, b) => a.context.localeCompare(b.context)),
  );
});

test("the derived axes list every value the composition spans, in catalogue order", () => {
  const slots = composeSlots({ family: "flux" });
  const axes = derivedAxes(slots);
  assert.deepEqual(
    axes.map((axis) => axis.name),
    ["shot distance", "viewpoint", "context", "pose", "expression"],
  );
  assert.deepEqual(axes[0].values, ["face", "bust", "full-body"]);
  assert.ok(axes[1].values.includes("3/4 left"));
  assert.deepEqual(axes[4].values, ["neutral", "smile", "serious", "laugh"]);
});

test("the composition fields a rewrite must carry are exactly band, attributes, defaults and tuned", () => {
  const [slot] = composeSlots({ family: "flux" });
  assert.deepEqual(Object.keys(compositionFields(slot)).sort(), ["attributes", "band", "defaults", "tuned"]);
  assert.deepEqual(compositionFields({ slot_id: "S01", label: "viewpoint: front" }), {});
  assert.equal(labelFor("bust", { viewpoint: "front", context: "studio", expression: "smile" }), "shot distance: bust · viewpoint: front · context: studio · expression: smile");
});
