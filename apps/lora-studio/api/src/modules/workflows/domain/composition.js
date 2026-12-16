// A character dataset planned by composition: a fixed number of images for the LoRA's
// effort, split across three framings and a set of camera angles by one researched mix,
// each image a slot with structured attributes the operator can tune. Pure — no I/O.
//
// This sits beside the axis planner (planner.js), which every other workflow type still
// uses. The two meet at the slot: a composed slot carries the same instruction, skip and
// source-reference fields, plus `band`, `attributes`, `defaults` and `tuned`.

import { badRequest } from "../../../shared/utils/errors.js";

/**
 * Images a character LoRA is trained from: Standard by default, Low for a quicker, cheaper
 * set, Max for extra coverage.
 * A blind test on 2026-12-05 trained one SDXL character on 8, 12, 16 and 25 images: 16
 * scored as well as 25 and trained in two thirds of the time, while 8 missed most often.
 * Flux and Krea already learned a character from 16 (research run, 2026-10-11).
 */
export const DATASET_SIZES = { low: 12, standard: 16, max: 24 };

/**
 * A plan composed before the choice existed carries no size, and keeps the count its
 * family had then: 24 for SDXL, 16 for Flux and Krea.
 */
export function sizeOfRecipe(recipe, family) {
  return recipe?.size ?? (family === "flux" || family === "krea" ? "standard" : "max");
}

export const BAND_ORDER = ["close", "bust", "body"];

/**
 * The backgrounds a composed set moves through, one per image. Each names its light, so a
 * set of 12 or more covers at least three lighting types. A repeated background is learned
 * as part of the subject, so no two images in a set share one.
 */
const BACKGROUNDS = [
  "plain studio backdrop",
  "city street in daylight",
  "café interior",
  "park under trees",
  "living room with lamp light",
  "beach at golden hour",
  "office with window light",
  "rooftop at dusk",
  "kitchen in morning light",
  "forest trail",
  "library",
  "train station",
  "garden in soft shade",
  "art gallery",
  "street at night with shop lights",
  "coloured studio backdrop",
  "bookshop",
  "lakeside on an overcast day",
  "hotel lobby",
  "snowy street",
  "market",
  "bedroom by a window",
  "mountain lookout",
  "rainy sidewalk",
];

/**
 * Every value a tunable attribute can take. The DTO and the figure art both key off these.
 * `studio`, `outdoor` and `indoor` are the contexts plans composed before the fixed mix
 * carry, so their slots still validate and can still be tuned.
 */
export const ATTRIBUTE_VALUES = {
  viewpoint: [
    "front",
    "3/4 left",
    "3/4 right",
    "profile left",
    "profile right",
    "high angle",
    "low angle",
    "back",
    "over the shoulder",
  ],
  context: [...BACKGROUNDS, "studio", "outdoor", "indoor"],
  pose: ["standing", "walking", "sitting", "arms crossed", "hands in pockets"],
  expression: ["neutral", "smile", "laugh", "serious", "surprised", "sad"],
};

/** Label order for the attributes that are present. Matches AXES_CATALOG's axis names. */
const ATTRIBUTE_ORDER = ["viewpoint", "context", "pose", "expression"];

/**
 * The three framings. `fields` is what a slot in the band can vary; `excluded` names values
 * the band refuses. A close-up of the back of a head carries no identity and makes the
 * editor invent it, so a close-up never takes the back view.
 */
export const BANDS = {
  close: { shotDistance: "face", fields: ["viewpoint", "context", "expression"], excluded: { viewpoint: ["back"] } },
  bust: { shotDistance: "bust", fields: ["viewpoint", "context", "expression"], excluded: {} },
  body: { shotDistance: "full-body", fields: ["pose", "viewpoint", "context"], excluded: {} },
};

/**
 * The shot mix for each effort: per band, the viewpoint and expression (or pose) of each
 * image, in slot order. Research: reports/Character LoRA shot mix.md, adjusted by the owner.
 *
 * | Size     | Close | Bust | Body | Front | 3/4 | Profile | High | Low | Back | Over the shoulder |
 * |----------|-------|------|------|-------|-----|---------|------|-----|------|-------------------|
 * | Low      | 4     | 5    | 3    | 3     | 4   | 2       | 1    | 1   | 1    | 0                 |
 * | Standard | 6     | 6    | 4    | 3     | 6   | 3       | 1    | 1   | 1    | 1                 |
 * | Max      | 9     | 9    | 6    | 5     | 9   | 4       | 2    | 1   | 2    | 1                 |
 *
 * The trainer does not flip images, so three-quarter and profile views are split between
 * left and right. Expressions are about half neutral, with nothing extreme.
 */
const MIX = {
  low: {
    close: [
      ["front", "neutral"],
      ["3/4 left", "smile"],
      ["3/4 right", "neutral"],
      ["high angle", "serious"],
    ],
    bust: [
      ["front", "smile"],
      ["3/4 right", "neutral"],
      ["profile left", "neutral"],
      ["low angle", "laugh"],
      ["profile right", "neutral"],
    ],
    body: [
      ["front", "standing"],
      ["3/4 left", "walking"],
      ["back", "standing"],
    ],
  },
  standard: {
    close: [
      ["front", "neutral"],
      ["3/4 left", "smile"],
      ["3/4 right", "neutral"],
      ["profile left", "neutral"],
      ["high angle", "smile"],
      ["3/4 left", "serious"],
    ],
    bust: [
      ["front", "smile"],
      ["3/4 right", "neutral"],
      ["profile right", "neutral"],
      ["low angle", "laugh"],
      ["over the shoulder", "neutral"],
      ["3/4 right", "serious"],
    ],
    body: [
      ["front", "standing"],
      ["3/4 left", "walking"],
      ["back", "standing"],
      ["profile left", "sitting"],
    ],
  },
  max: {
    close: [
      ["front", "neutral"],
      ["3/4 left", "smile"],
      ["3/4 right", "neutral"],
      ["profile left", "neutral"],
      ["high angle", "smile"],
      ["front", "serious"],
      ["3/4 left", "laugh"],
      ["profile right", "neutral"],
      ["3/4 right", "smile"],
    ],
    bust: [
      ["front", "smile"],
      ["3/4 right", "neutral"],
      ["profile right", "neutral"],
      ["low angle", "laugh"],
      ["over the shoulder", "neutral"],
      ["3/4 left", "serious"],
      ["high angle", "neutral"],
      ["front", "smile"],
      ["back", "neutral"],
    ],
    body: [
      ["front", "standing"],
      ["3/4 left", "walking"],
      ["back", "standing"],
      ["profile left", "sitting"],
      ["3/4 right", "hands in pockets"],
      ["3/4 left", "arms crossed"],
    ],
  },
};

/**
 * The attributes of every image the mix plans for a size, per band, in slot order. Each
 * image takes the next background, so no two share one.
 *
 * @param {"low" | "standard" | "max"} size
 * @returns {Record<"close" | "bust" | "body", Record<string, string>[]>}
 */
export function shotMix(size) {
  const mix = MIX[size];
  let next = 0;
  const shots = {};
  for (const band of BAND_ORDER) {
    shots[band] = mix[band].map(([viewpoint, variant]) => {
      const context = BACKGROUNDS[next++];
      return band === "body" ? { pose: variant, viewpoint, context } : { viewpoint, context, expression: variant };
    });
  }
  return shots;
}

/**
 * The planner and the reference scorer read `axis: value` pairs, so a composed slot is
 * labelled the way an axis slot is — the band as the `shot distance` axis, then its
 * attributes in a fixed order.
 */
export function labelFor(band, attributes) {
  const parts = [`shot distance: ${BANDS[band].shotDistance}`];
  for (const field of ATTRIBUTE_ORDER) {
    if (attributes[field] !== undefined) parts.push(`${field}: ${attributes[field]}`);
  }
  return parts.join(" · ");
}

/** Rejects an attribute the band cannot vary, or a value outside the catalogue. */
export function assertAttributes(band, attributes) {
  for (const [field, value] of Object.entries(attributes)) {
    if (!BANDS[band].fields.includes(field)) {
      throw badRequest("PLAN_ATTRIBUTE_INVALID", `A ${band} slot has no ${field} to set.`);
    }
    if (!ATTRIBUTE_VALUES[field].includes(value)) {
      throw badRequest("PLAN_ATTRIBUTE_INVALID", `"${value}" is not a ${field} this plan knows.`);
    }
    if (BANDS[band].excluded[field]?.includes(value)) {
      throw badRequest("PLAN_ATTRIBUTE_INVALID", `A ${band} slot cannot take the ${value} ${field}.`);
    }
  }
}

function freshSlot(band, shot) {
  const attributes = { ...shot };
  return {
    slot_id: "",
    label: labelFor(band, attributes),
    band,
    attributes,
    defaults: { ...attributes },
    tuned: false,
    instruction: "",
    hand_edited: false,
    // Written on the next Instructions visit; nothing has asked the planner yet.
    needs_instruction: true,
    operation: "edit",
    changes: [],
  };
}

/** Slot ids are positional: band order, then order within the band. */
export function renumber(slots) {
  const ordered = BAND_ORDER.flatMap((band) => slots.filter((slot) => slot.band === band));
  return ordered.map((slot, index) => ({ ...slot, slot_id: `S${String(index + 1).padStart(2, "0")}` }));
}

const sameShot = (left, right) =>
  Boolean(left && right) &&
  Object.keys(left).length === Object.keys(right).length &&
  Object.entries(left).every(([field, value]) => right[field] === value);

/**
 * Fits the slots to the shot mix for the size. A slot already planned keeps its place,
 * and its instruction, when the mix still holds the shot it was created as; a tuned slot
 * always stays, since the operator's edits outrank the mix. Every shot of the mix that no
 * slot covers is added as a fresh slot, in the mix's order. A band can then hold more than the mix only when
 * tuned slots fill it, and untouched slots leave from the end first.
 *
 * Plans composed before the fixed mix carry `recipe.focus`; it is ignored, and their slots
 * are matched against the mix like any other.
 *
 * @param {{ family: string | null, size?: "low" | "standard" | "max", slots?: object[] }} input
 */
export function composeSlots({ family, size, slots = [] }) {
  const mix = shotMix(size ?? sizeOfRecipe(null, family));
  const composed = [];
  for (const band of BAND_ORDER) {
    const open = [...mix[band]];
    const claim = (shot) => {
      const index = open.findIndex((candidate) => sameShot(candidate, shot));
      if (index < 0) return false;
      open.splice(index, 1);
      return true;
    };
    const inBand = slots.filter((slot) => slot.band === band);
    for (const slot of inBand) if (slot.tuned) claim(slot.defaults);
    const kept = inBand.filter((slot) => slot.tuned || claim(slot.defaults));
    kept.push(...open.map((shot) => freshSlot(band, shot)));
    // In the mix's order, so a refilled shot goes back to its place; a tuned slot the mix
    // no longer holds goes last.
    const place = (slot) => {
      const index = mix[band].findIndex((shot) => sameShot(shot, slot.defaults));
      return index < 0 ? mix[band].length : index;
    };
    kept.sort((left, right) => place(left) - place(right));
    while (kept.length > mix[band].length && kept.some((slot) => !slot.tuned)) {
      kept.splice(kept.findLastIndex((slot) => !slot.tuned), 1);
    }
    composed.push(...kept);
  }
  return renumber(composed);
}

/** A slot the operator changed: new attributes, relabelled, and its instruction is owed again. */
export function tuneSlot(slot, attributes) {
  assertAttributes(slot.band, attributes);
  const next = { ...slot.attributes, ...attributes };
  return unwritten({ ...slot, attributes: next, label: labelFor(slot.band, next), tuned: true });
}

/** Back to the attributes it was created with. */
export function resetSlot(slot) {
  const attributes = { ...slot.defaults };
  return unwritten({ ...slot, attributes, label: labelFor(slot.band, attributes), tuned: false });
}

/**
 * The instruction described the old attributes, so it goes, along with the hand-edit
 * mark that would otherwise shield stale text from the next regenerate. Reference
 * choice and any planner verdict are cleared for the same reason.
 */
function unwritten(slot) {
  const next = { ...slot, instruction: "", hand_edited: false, needs_instruction: true, operation: "edit", changes: [] };
  for (const field of ["source_reference_id", "source_reference_position", "skipped", "skip_reason"]) delete next[field];
  return next;
}

export function resetTuned(slots) {
  return slots.map((slot) => (slot.tuned ? resetSlot(slot) : slot));
}

export function removeSlot(slots, slotId) {
  return renumber(slots.filter((slot) => slot.slot_id !== slotId));
}

/** True when the plan was built here rather than from axes. */
export function isComposed(plan) {
  return Boolean(plan?.recipe) && (plan.slots ?? []).every((slot) => typeof slot.band === "string");
}

/** Images the composition promises; what Review will hold once instructions are written. */
export function plannedCount(slots) {
  return slots.filter((slot) => slot.skipped !== true).length;
}

/**
 * The axes a composition spans, as the planner prompt and the Captions grouping expect
 * them: one entry per attribute with the distinct values present, in catalogue order.
 */
export function derivedAxes(slots) {
  const values = new Map([["shot distance", new Set()]]);
  for (const field of ATTRIBUTE_ORDER) values.set(field, new Set());
  for (const slot of slots) {
    values.get("shot distance").add(BANDS[slot.band].shotDistance);
    for (const field of ATTRIBUTE_ORDER) {
      if (slot.attributes[field] !== undefined) values.get(field).add(slot.attributes[field]);
    }
  }
  return [...values.entries()]
    .filter(([, set]) => set.size > 0)
    .map(([name, set]) => ({ name, values: [...set] }));
}

/** The fields the planner's normalizer must carry from a previous slot onto its rewrite. */
export function compositionFields(slot) {
  if (!slot || typeof slot.band !== "string") return {};
  return { band: slot.band, attributes: slot.attributes, defaults: slot.defaults, tuned: slot.tuned === true };
}
