import type { ThumbProps } from "@/components/atoms/Thumb";
import type { MessageKey } from "@/i18n";
import type { Plan, PlanBand, PlanSlot, SlotAttributeField, SlotAttributes } from "@/services/workflows";
import { PLAN_BANDS } from "@/services/workflows";

/**
 * The Plan screen's pure rules for a plan composed by recipe:
 * which attributes a band varies, how a slot is captioned, which figure parts draw it,
 * and when the instructions are owed. No React, no I/O. The backend owns the counts and
 * the slot list (composition.js); this file only reads what it sends.
 */

export const BAND_ORDER: PlanBand[] = [...PLAN_BANDS];

/** Mirrors composition.js BANDS[*].fields, in the order the card shows them. */
export const BAND_FIELDS: Record<PlanBand, SlotAttributeField[]> = {
  close: ["viewpoint", "context", "expression"],
  bust: ["viewpoint", "context", "expression"],
  body: ["pose", "viewpoint", "context"],
};

export const BAND_TITLE_KEY: Record<PlanBand, MessageKey> = {
  close: "composition.band_close",
  bust: "composition.band_bust",
  body: "composition.band_body",
};

export const FIELD_LABEL_KEY: Record<SlotAttributeField, MessageKey> = {
  viewpoint: "composition.field_viewpoint",
  context: "composition.field_context",
  pose: "composition.field_pose",
  expression: "composition.field_expression",
};

/** The frame each band's image is planned in; the Thumb ratios the app already has. */
export const BAND_RATIO: Record<PlanBand, NonNullable<ThumbProps["ratio"]>> = {
  close: "square",
  bust: "portrait",
  body: "portrait",
};

/** The three mini-steps that share the gallery. "images" is the Review screen. */
export type CompositionStep = "composition" | "instructions" | "images";
export const COMPOSITION_STEP_ORDER: CompositionStep[] = ["composition", "instructions", "images"];

export function isCompositionStepParam(value: string | null): value is "composition" | "instructions" {
  return value === "composition" || value === "instructions";
}

/** True when the plan was composed here rather than built from axes. */
export function isComposedPlan(plan: Plan | null): plan is Plan {
  return Boolean(plan?.recipe) && (plan?.slots ?? []).every((slot) => slot.band !== null);
}

/** What the tile says under the figure: the attributes that vary, neutral expression left out. */
export function captionFor(slot: PlanSlot): string {
  if (!slot.band || !slot.attributes) return slot.label;
  const attributes = slot.attributes;
  const parts = BAND_FIELDS[slot.band]
    .filter((field) => field !== "expression" || attributes.expression !== "neutral")
    .map((field) => attributes[field])
    .filter((value): value is string => Boolean(value));
  return parts.join(" · ");
}

export type BandGroup = { band: PlanBand; slots: PlanSlot[] };

/** Slots in band order, each band keeping the plan's own slot order. */
export function groupSlotsByBand(slots: PlanSlot[]): BandGroup[] {
  return BAND_ORDER.map((band) => ({ band, slots: slots.filter((slot) => slot.band === band) }));
}

export function tunedCount(slots: PlanSlot[]): number {
  return slots.filter((slot) => slot.tuned).length;
}

/** Images the plan will render — what the primary action counts. */
export function plannedCount(slots: PlanSlot[]): number {
  return slots.filter((slot) => !slot.skipped).length;
}

/**
 * The planner has to run before Instructions is useful: never yet, or for any slot
 * the composition changed since (tuned, reset, added), which the backend marks as owed.
 */
export function needsInstructions(plan: Plan): boolean {
  if (plan.generatedAt === null) return true;
  return plan.slots.some((slot) => !slot.skipped && slot.needsInstruction);
}

/* ── figure art ──────────────────────────────────────────────────────────────────── */

/**
 * Open Peeps parts (Pablo Stanley, CC0), as symbols in public/figures/peeps.svg. A
 * figure is one body, one head and one face; the head sits on the bust body at a fixed
 * offset and other bodies shift it by their own neck position. The art is drawn in
 * three-quarter view only, so a viewpoint can only pick the side it faces; front,
 * profile, back and over the shoulder share the same figure and the caption carries
 * the difference.
 */
export const FIGURE_SPRITE = "/figures/peeps.svg";

type Part = { w: number; h: number; headShift?: number };
export const FIGURE_PARTS: Record<string, Part> = {
  "peep-face-Calm": { w: 289, h: 293 },
  "peep-face-Smile": { w: 289, h: 293 },
  "peep-face-BigSmile": { w: 289, h: 293 },
  "peep-face-Serious": { w: 289, h: 293 },
  "peep-face-Awe": { w: 289, h: 293 },
  "peep-face-Solemn": { w: 289, h: 293 },
  "peep-head-ShortFour": { w: 474, h: 567 },
  "peep-effigy-Tee": { w: 818, h: 765, headShift: 1 },
  "peep-standing-ShirtColorTee": { w: 1645, h: 2580, headShift: 335 },
  "peep-standing-WalkingColorTee": { w: 1645, h: 2536, headShift: 285 },
  "peep-standing-CrossArmColorTee": { w: 1645, h: 2507, headShift: 276 },
  "peep-standing-EasingColorTee": { w: 1645, h: 2535, headShift: 294 },
  "peep-sitting-OneLegColorTee": { w: 1534, h: 1934, headShift: 161 },
};

export const FIGURE_HEAD = "peep-head-ShortFour";
export const HAIR_AT = { x: 195, y: -449 };
export const FACE_AT = { x: 384, y: -273 };

const EXPRESSION_FACE: Record<string, string> = {
  neutral: "peep-face-Calm",
  smile: "peep-face-Smile",
  laugh: "peep-face-BigSmile",
  serious: "peep-face-Serious",
  surprised: "peep-face-Awe",
  sad: "peep-face-Solemn",
};

const POSE_BODY: Record<string, string> = {
  standing: "peep-standing-ShirtColorTee",
  walking: "peep-standing-WalkingColorTee",
  sitting: "peep-sitting-OneLegColorTee",
  "arms crossed": "peep-standing-CrossArmColorTee",
  "hands in pockets": "peep-standing-EasingColorTee",
};

const MIRRORED_VIEWPOINTS = ["3/4 right", "profile right"];

/** The viewBox each band crops the figure to — head, head and shoulders, whole body. */
export const BAND_CROP: Record<PlanBand, string> = {
  close: "200 -470 640 640",
  bust: "30 -500 940 1175",
  body: "-250 -600 2150 3225",
};

export type FigureSpec = { body: string; face: string; mirrored: boolean; crop: string };

export function figureFor(band: PlanBand, attributes: SlotAttributes): FigureSpec {
  const body = band === "body" ? (POSE_BODY[attributes.pose ?? ""] ?? POSE_BODY.standing) : "peep-effigy-Tee";
  const face = EXPRESSION_FACE[attributes.expression ?? ""] ?? EXPRESSION_FACE.neutral;
  const mirrored = MIRRORED_VIEWPOINTS.includes(attributes.viewpoint ?? "");
  return { body, face, mirrored, crop: BAND_CROP[band] };
}
