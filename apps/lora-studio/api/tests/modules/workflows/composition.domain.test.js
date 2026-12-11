import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ATTRIBUTE_VALUES,
  BANDS,
  allocate,
  composeSlots,
  compositionFields,
  derivedAxes,
  DATASET_SIZES,
  sizeOfRecipe,
  labelFor,
  removeSlot,
  resetSlot,
  resetTuned,
  sharesAt,
  tuneSlot,
} from "../../../src/modules/workflows/domain/composition.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Domain-ring unit tests: pure rules, no database, no HTTP, no planner.

const countsOf = (slots) => ["close", "bust", "body"].map((band) => slots.filter((slot) => slot.band === band).length);

test("Low plans 12 images, Standard 16 and Max 24; a plan from before the choice keeps its family's count", () => {
  assert.equal(composeSlots({ family: "sdxl", size: "low", focus: 50 }).length, DATASET_SIZES.low);
  assert.equal(DATASET_SIZES.low, 12);
  assert.equal(composeSlots({ family: "sdxl", size: "standard", focus: 50 }).length, DATASET_SIZES.standard);
  assert.equal(composeSlots({ family: "flux", size: "max", focus: 50 }).length, DATASET_SIZES.max);
  assert.deepEqual([DATASET_SIZES.standard, DATASET_SIZES.max], [16, 24]);
  assert.equal(sizeOfRecipe({ focus: 50 }, "flux"), "standard");
  assert.equal(sizeOfRecipe({ focus: 50 }, "krea"), "standard");
  assert.equal(sizeOfRecipe({ focus: 50 }, "sdxl"), "max");
  assert.equal(sizeOfRecipe({ focus: 50 }, null), "max");
  assert.equal(sizeOfRecipe({ focus: 50, size: "standard" }, "sdxl"), "standard");
});

test("Focus moves images between faces and bodies through equal thirds", () => {
  const at = (focus) => {
    const shares = sharesAt(focus);
    const counts = allocate(16, shares);
    return [counts.close, counts.bust, counts.body];
  };
  assert.deepEqual(at(50), [6, 5, 5]);
  assert.deepEqual(at(0), [9, 4, 3]);
  assert.deepEqual(at(100), [3, 5, 8]);
  // Between stops the mix is interpolated, so the counts step through every split.
  assert.deepEqual(at(25), [7, 5, 4]);
  assert.deepEqual(at(75), [4, 5, 7]);
});

test("allocate always adds up to the total", () => {
  for (const total of [8, 16, 24, 50]) {
    for (const focus of [0, 13, 50, 77, 100]) {
      const counts = allocate(total, sharesAt(focus));
      assert.equal(counts.close + counts.bust + counts.body, total, `${total} at ${focus}`);
    }
  }
});

test("a fresh composition is numbered in band order and every slot is owed an instruction", () => {
  const slots = composeSlots({ family: "flux", focus: 50 });
  assert.equal(slots.length, 16);
  assert.deepEqual(countsOf(slots), [6, 5, 5]);
  assert.deepEqual(slots.slice(0, 2).map((slot) => slot.slot_id), ["S01", "S02"]);
  assert.equal(slots.at(-1).slot_id, "S16");
  assert.ok(slots.every((slot) => slot.needs_instruction === true && slot.instruction === ""));
  assert.ok(slots.every((slot) => slot.tuned === false));
  // Each band varies what the mockup varies.
  assert.deepEqual(Object.keys(slots[0].attributes).sort(), ["expression", "viewpoint"]);
  assert.deepEqual(Object.keys(slots[6].attributes).sort(), ["context", "expression", "viewpoint"]);
  assert.deepEqual(Object.keys(slots[11].attributes).sort(), ["context", "pose", "viewpoint"]);
  assert.equal(slots[0].label, "shot distance: face · viewpoint: front · expression: neutral");
  assert.equal(slots[11].label, "shot distance: full-body · viewpoint: front · context: studio · pose: standing");
});

test("a recipe move keeps tuned slots and drops untouched ones from the end of the band", () => {
  let slots = composeSlots({ family: "flux", focus: 50 });
  // Tune the last two close-ups — the ones a shrink would otherwise take first.
  slots = slots.map((slot) =>
    slot.slot_id === "S05" || slot.slot_id === "S06" ? tuneSlot(slot, { expression: "smile" }) : slot,
  );
  const moved = composeSlots({ family: "flux", focus: 100, slots });
  // Body asks for 3 close-ups; the two tuned ones survive alongside the first untouched one.
  assert.deepEqual(countsOf(moved), [3, 5, 8]);
  const close = moved.filter((slot) => slot.band === "close");
  assert.deepEqual(
    close.map((slot) => slot.tuned),
    [false, true, true],
  );
  assert.equal(close[0].attributes.viewpoint, "front");
  assert.ok(close.slice(1).every((slot) => slot.attributes.expression === "smile"));
  // Renumbered: the kept close-ups are S01–S03 and the bust band follows at S04.
  assert.deepEqual(close.map((slot) => slot.slot_id), ["S01", "S02", "S03"]);
  assert.equal(moved[3].band, "bust");
  assert.equal(moved[3].slot_id, "S04");
});

test("a band can hold more than its share when every slot in it is tuned", () => {
  let slots = composeSlots({ family: "flux", focus: 0 });
  slots = slots.map((slot) => (slot.band === "close" ? tuneSlot(slot, { expression: "laugh" }) : slot));
  const moved = composeSlots({ family: "flux", focus: 100, slots });
  assert.deepEqual(countsOf(moved), [9, 5, 8]);
  assert.equal(moved.length, 22);
});

test("tuning relabels the slot and clears what described the old attributes", () => {
  const [slot] = composeSlots({ family: "flux", focus: 50 });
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
  assert.equal(tuned.label, "shot distance: face · viewpoint: profile left · expression: neutral");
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
  const slots = composeSlots({ family: "flux", focus: 50 });
  const close = slots[0];
  assert.throws(() => tuneSlot(close, { pose: "walking" }), (error) => error instanceof AppError && error.code === "PLAN_ATTRIBUTE_INVALID");
  assert.throws(() => tuneSlot(close, { viewpoint: "from above" }), (error) => error instanceof AppError && error.code === "PLAN_ATTRIBUTE_INVALID");
  // Every catalogue value is accepted for a field the band has.
  for (const value of ATTRIBUTE_VALUES.viewpoint) assert.ok(tuneSlot(close, { viewpoint: value }));
  assert.ok(BANDS.body.fields.includes("pose"));
});

test("resetting every tuned slot lets the next recipe move trim the band again", () => {
  let slots = composeSlots({ family: "flux", focus: 0 });
  slots = slots.map((slot) => (slot.band === "close" ? tuneSlot(slot, { expression: "sad" }) : slot));
  const held = composeSlots({ family: "flux", focus: 100, slots });
  assert.deepEqual(countsOf(held), [9, 5, 8]);
  const released = composeSlots({ family: "flux", focus: 100, slots: resetTuned(held) });
  assert.deepEqual(countsOf(released), [3, 5, 8]);
});

test("removing a slot renumbers the rest and the next recipe move refills the band", () => {
  const slots = composeSlots({ family: "flux", focus: 50 });
  const fewer = removeSlot(slots, "S02");
  assert.equal(fewer.length, 15);
  assert.deepEqual(fewer.slice(0, 2).map((slot) => slot.attributes.viewpoint), ["front", "3/4 right"]);
  assert.deepEqual(fewer.slice(0, 2).map((slot) => slot.slot_id), ["S01", "S02"]);
  const refilled = composeSlots({ family: "flux", focus: 50, slots: fewer });
  assert.equal(refilled.length, 16);
});

test("the derived axes list every value the composition spans, in catalogue order", () => {
  const slots = composeSlots({ family: "flux", focus: 50 });
  const axes = derivedAxes(slots);
  assert.deepEqual(
    axes.map((axis) => axis.name),
    ["shot distance", "viewpoint", "context", "pose", "expression"],
  );
  assert.deepEqual(axes[0].values, ["face", "bust", "full-body"]);
  assert.ok(axes[1].values.includes("3/4 left"));
  assert.deepEqual(axes[4].values, ["neutral"]);
});

test("the composition fields a rewrite must carry are exactly band, attributes, defaults and tuned", () => {
  const [slot] = composeSlots({ family: "flux", focus: 50 });
  assert.deepEqual(Object.keys(compositionFields(slot)).sort(), ["attributes", "band", "defaults", "tuned"]);
  assert.deepEqual(compositionFields({ slot_id: "S01", label: "viewpoint: front" }), {});
  assert.equal(labelFor("bust", { viewpoint: "front", context: "studio", expression: "smile" }), "shot distance: bust · viewpoint: front · context: studio · expression: smile");
});
