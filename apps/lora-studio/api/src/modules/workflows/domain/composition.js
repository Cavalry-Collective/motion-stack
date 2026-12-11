// A character dataset planned by composition: a fixed number
// of images for the training family, split across three framings by one Focus position,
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
export const DEFAULT_SIZE = "standard";

/**
 * A plan composed before the choice existed carries no size, and keeps the count its
 * family had then: 24 for SDXL, 16 for Flux and Krea.
 */
export function sizeOfRecipe(recipe, family) {
  return recipe?.size ?? (family === "flux" || family === "krea" ? "standard" : "max");
}

export const BAND_ORDER = ["close", "bust", "body"];

/** Every value a tunable attribute can take. The DTO and the figure art both key off these. */
export const ATTRIBUTE_VALUES = {
  viewpoint: ["front", "3/4 left", "3/4 right", "profile left", "profile right", "high angle", "low angle", "back"],
  context: ["studio", "outdoor", "indoor"],
  pose: ["standing", "walking", "sitting", "arms crossed", "hands in pockets"],
  expression: ["neutral", "smile", "laugh", "serious", "surprised", "sad"],
};

/** Label order for the attributes that are present. Matches AXES_CATALOG's axis names. */
const ATTRIBUTE_ORDER = ["viewpoint", "context", "pose", "expression"];

/**
 * The three framings. `fields` is what a slot in the band can vary; `defaults` is the
 * cycle a fresh slot takes its attributes from, by its position in the band. The cycles
 * are the mockup's: viewpoint always moves, scene moves on bust and body, pose only on
 * body. Expression starts neutral except where a cycle names one — the research thins it
 * into instructions.
 */
export const BANDS = {
  close: {
    shotDistance: "face",
    fields: ["viewpoint", "expression"],
    defaults: [
      { viewpoint: "front" },
      { viewpoint: "3/4 left" },
      { viewpoint: "3/4 right" },
      { viewpoint: "profile left" },
      { viewpoint: "profile right" },
      { viewpoint: "high angle" },
      { viewpoint: "low angle" },
      // Not "back": a back-of-head close-up carries no identity and makes the editor
      // invent it. A second front view earns its slot with a different expression.
      { viewpoint: "front", expression: "smile" },
    ].map((entry) => ({ expression: "neutral", ...entry })),
  },
  bust: {
    shotDistance: "bust",
    fields: ["viewpoint", "context", "expression"],
    defaults: [
      { viewpoint: "front", context: "studio" },
      { viewpoint: "3/4 left", context: "outdoor" },
      { viewpoint: "profile left", context: "indoor" },
      { viewpoint: "3/4 right", context: "studio" },
      { viewpoint: "front", context: "outdoor" },
      { viewpoint: "3/4 left", context: "indoor" },
      { viewpoint: "profile right", context: "outdoor" },
      { viewpoint: "3/4 right", context: "indoor" },
    ].map((entry) => ({ ...entry, expression: "neutral" })),
  },
  body: {
    shotDistance: "full-body",
    fields: ["pose", "viewpoint", "context"],
    defaults: [
      { pose: "standing", viewpoint: "front", context: "studio" },
      { pose: "standing", viewpoint: "3/4 left", context: "outdoor" },
      { pose: "walking", viewpoint: "3/4 right", context: "studio" },
      { pose: "sitting", viewpoint: "front", context: "indoor" },
      { pose: "standing", viewpoint: "profile left", context: "studio" },
      { pose: "arms crossed", viewpoint: "front", context: "outdoor" },
      { pose: "hands in pockets", viewpoint: "front", context: "studio" },
      { pose: "walking", viewpoint: "3/4 left", context: "outdoor" },
      { pose: "sitting", viewpoint: "3/4 left", context: "studio" },
      { pose: "standing", viewpoint: "back", context: "outdoor" },
      { pose: "standing", viewpoint: "3/4 right", context: "indoor" },
      { pose: "standing", viewpoint: "profile right", context: "indoor" },
    ],
  },
};

/**
 * Focus runs 0 (Face) to 100 (Body) through 50 (Balanced). Equal thirds is the safe
 * default: the research found framing variety matters more than a face-heavy split.
 * Shares between stops are interpolated, so every position is a valid mix.
 */
export const DEFAULT_FOCUS = 50;
const FOCUS_STOPS = [
  { at: 0, shares: { close: 0.55, bust: 0.25, body: 0.2 } },
  { at: 50, shares: { close: 1 / 3, bust: 1 / 3, body: 1 / 3 } },
  { at: 100, shares: { close: 0.2, bust: 0.3, body: 0.5 } },
];

/** @param {number} focus 0–100 */
export function sharesAt(focus) {
  const upper = FOCUS_STOPS.find((stop) => stop.at >= focus) ?? FOCUS_STOPS.at(-1);
  const lower = [...FOCUS_STOPS].reverse().find((stop) => stop.at <= focus) ?? FOCUS_STOPS[0];
  const t = upper.at === lower.at ? 0 : (focus - lower.at) / (upper.at - lower.at);
  return Object.fromEntries(
    BAND_ORDER.map((band) => [band, lower.shares[band] + (upper.shares[band] - lower.shares[band]) * t]),
  );
}

/**
 * Largest remainder, so the band counts always add up to the total.
 * @returns {Record<"close" | "bust" | "body", number>}
 */
export function allocate(total, shares) {
  const exact = BAND_ORDER.map((band) => total * shares[band]);
  const counts = exact.map(Math.floor);
  let left = total - counts.reduce((sum, count) => sum + count, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; left > 0; i += 1, left -= 1) counts[byRemainder[i % byRemainder.length].index] += 1;
  return Object.fromEntries(BAND_ORDER.map((band, index) => [band, counts[index]]));
}

/** The attributes a fresh slot at `position` in `band` starts with. */
export function defaultAttributes(band, position) {
  const { defaults } = BANDS[band];
  return { ...defaults[position % defaults.length] };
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
  }
}

function freshSlot(band, position) {
  const attributes = defaultAttributes(band, position);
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

/**
 * Fits the slots to the recipe. A band over its count loses untouched slots from the
 * end, never a tuned one — the operator's edits outrank the slider, so a band can hold
 * more than its share. A band under its count gains fresh default slots.
 *
 * @param {{ family: string | null, size?: "low" | "standard" | "max", focus: number, slots?: object[] }} input
 */
export function composeSlots({ family, size, focus, slots = [] }) {
  const counts = allocate(DATASET_SIZES[size ?? sizeOfRecipe(null, family)], sharesAt(focus));
  const composed = [];
  for (const band of BAND_ORDER) {
    const kept = slots.filter((slot) => slot.band === band);
    while (kept.length > counts[band] && kept.some((slot) => !slot.tuned)) {
      kept.splice(kept.findLastIndex((slot) => !slot.tuned), 1);
    }
    while (kept.length < counts[band]) kept.push(freshSlot(band, kept.length));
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
