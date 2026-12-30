// The planner: type-specific coverage-axis catalogs (research-backed), the prompt
// Gemini fills instructions into, and the normalizer that turns its (or the fixture's)
// reply into a valid slot list. Pure — no I/O; Gemini lives in generate-plan.js.

import { clothingRule } from "./clothing.js";
import { badGateway, badRequest } from "../../../shared/utils/errors.js";
import { DATASET_SIZES, compositionFields } from "./composition.js";

/**
 * Soft target for training-set size (quality over quantity for character-style LoRAs).
 * The product of axis values is the real count; the UI warns above this.
 */
export const RECOMMENDED_DATASET_SIZE = 30;

/**
 * Hard ceiling on the same product. Above RECOMMENDED_DATASET_SIZE the UI argues; here it
 * refuses — Edit values will not advance, and a suggestion is trimmed to fit before it is
 * ever offered. A ceiling rather than another warning because the product grows
 * multiplicatively: one extra value on one axis can double a dataset, and every image in
 * it is a GPU job to generate, caption and train on.
 */
export const MAX_DATASET_SIZE = 50;

/**
 * @typedef {{ name: string, values: string[] }} PlanAxis
 * @typedef {PlanAxis & { recommended?: boolean, defaultValues?: string[] }} CatalogAxis
 */

/**
 * Canonical coverage axes: “What should intentionally vary while the target
 * concept stays constant?” Order = recommend rank; the recommended ones are
 * pre-selected. The six axis-planned types use a researched catalogue; each default set plans 24
 * images, and every value is one concrete thing rather than a category, so the planner
 * never has to invent a person or a place per slot.
 *
 * `values` is the full editable menu; `defaultValues` is the subset a fresh plan starts
 * with. They differ because slots are the *cartesian product* of the selected axes, so
 * pre-selecting every value of three axes would open a workflow on 168 images. Trimming
 * the starting values instead keeps a new plan at RECOMMENDED_DATASET_SIZE while still
 * varying three things rather than two.
 *
 * The third recommended axis is deliberately the scene/lighting/background one for every
 * type. A dataset shot entirely against one backdrop teaches the trigger word that the
 * backdrop is part of the concept, and the likeness then falls apart in a busy scene —
 * the failure mode that shows up whenever a synthetic set is captioned thinly.
 *
 * @type {Record<string, CatalogAxis[]>}
 */
export const AXES_CATALOG = {
  character: [
    // Character defaults start face/upper-body-heavy: video generation frames chest-up,
    // so facial and upper-body fidelity is what the LoRA must nail. A back view carries
    // zero identity signal and forces the editor to invent the face-side entirely —
    // it stays on the menu for operators who need it, but a fresh plan doesn't gamble
    // its identity budget on it.
    {
      name: "viewpoint",
      values: ["front", "3/4", "profile", "back", "high angle", "low angle"],
      defaultValues: ["front", "3/4", "profile"],
      recommended: true,
    },
    {
      name: "shot distance",
      values: ["face", "bust", "half-body", "full-body"],
      defaultValues: ["face", "bust", "half-body"],
      recommended: true,
    },
    {
      name: "pose",
      values: ["standing", "sitting", "walking", "running", "lying", "arms crossed"],
    },
    {
      name: "expression",
      values: ["neutral", "smile", "laugh", "angry", "surprised", "sad"],
    },
    {
      name: "context",
      values: ["studio", "indoor", "outdoor", "urban", "nature", "day", "night"],
      defaultValues: ["studio", "outdoor"],
      recommended: true,
    },
  ],
  clothing: [
    { name: "wearer", values: ["slim woman, East Asian", "athletic man, Black", "plus-size woman, white", "older man, South Asian", "heavyset man, Latino", "older woman, Middle Eastern", "petite woman, Black"], defaultValues: ["slim woman, East Asian", "athletic man, Black", "plus-size woman, white"], recommended: true },
    { name: "viewpoint", values: ["front view", "front-right quarter view", "front-left quarter view", "right side view", "back view", "back-right quarter view"], defaultValues: ["front view", "front-right quarter view"], recommended: true },
    { name: "setting", values: ["plain studio backdrop", "indoor home", "city street", "park or nature", "office", "night street"], defaultValues: ["plain studio backdrop", "city street"], recommended: true },
    { name: "pose", values: ["standing", "walking", "sitting", "arms raised", "turning", "leaning"], defaultValues: ["standing", "walking"], recommended: true },
    { name: "framing", values: ["full body", "three-quarter body", "upper body"] },
  ],
  expression: [
    { name: "identity", values: ["young woman, East Asian, grey knit sweater, plain studio backdrop", "middle-aged man, Black, denim jacket, city street in daylight", "older woman, white, floral blouse, home interior with warm lamp light", "young man, South Asian, white t-shirt, park in daylight", "middle-aged woman, Latina, navy blazer, office", "older man, Middle Eastern, wool coat, overcast street", "young man, white, hoodie, café interior", "middle-aged woman, Black, linen shirt, beach at golden hour"], defaultValues: ["young woman, East Asian, grey knit sweater, plain studio backdrop", "middle-aged man, Black, denim jacket, city street in daylight", "older woman, white, floral blouse, home interior with warm lamp light", "young man, South Asian, white t-shirt, park in daylight", "middle-aged woman, Latina, navy blazer, office", "older man, Middle Eastern, wool coat, overcast street"], recommended: true },
    { name: "viewpoint", values: ["front view", "front-right quarter view", "front-left quarter view", "elevated shot", "low-angle shot", "right side view"], defaultValues: ["front view", "front-right quarter view"], recommended: true },
    { name: "framing", values: ["close-up face", "head and shoulders", "upper body"], defaultValues: ["close-up face", "head and shoulders"], recommended: true },
    { name: "medium", values: ["photo", "3D render", "anime illustration"] },
  ],
  pose: [
    { name: "subject", values: ["slim young woman in jeans and t-shirt", "heavyset middle-aged man in a suit", "plus-size woman in athleisure", "older man in a shirt and chinos", "athletic young man in sportswear", "petite older woman in a cardigan and trousers", "middle-aged woman in work overalls", "woman in a summer dress"], defaultValues: ["slim young woman in jeans and t-shirt", "heavyset middle-aged man in a suit", "plus-size woman in athleisure", "older man in a shirt and chinos", "athletic young man in sportswear", "petite older woman in a cardigan and trousers"], recommended: true },
    { name: "viewpoint", values: ["front view", "front-right quarter view", "right side view", "back view", "elevated shot", "low-angle shot"], defaultValues: ["front view", "front-right quarter view"], recommended: true },
    { name: "setting", values: ["plain studio backdrop, soft light", "indoor home, warm lamp light", "city street, overcast", "park, daylight", "office, overhead light", "beach, golden hour"], defaultValues: ["plain studio backdrop, soft light", "park, daylight"], recommended: true },
  ],
  camera_angle: [
    { name: "subject", values: ["older man in a coat", "young woman in sportswear", "group of three friends", "dog", "bicycle", "coffee mug on a table", "red car", "building facade"], defaultValues: ["older man in a coat", "dog", "bicycle", "coffee mug on a table"], recommended: true },
    { name: "setting", values: ["indoor room", "city street", "nature", "studio backdrop", "large interior hall"], defaultValues: ["indoor room", "city street", "nature"], recommended: true },
    { name: "shot distance", values: ["close-up", "medium shot", "wide shot"], defaultValues: ["medium shot", "wide shot"], recommended: true },
    { name: "lighting", values: ["daylight", "golden hour", "overcast", "night", "studio light"] },
    { name: "subject orientation", values: ["facing camera", "side-on", "facing away"] },
  ],
  object: [
    { name: "viewpoint", values: ["front view", "front-right quarter view", "right side view", "back view", "high-angle shot", "low-angle shot"], defaultValues: ["front view", "front-right quarter view", "right side view"], recommended: true },
    { name: "setting", values: ["plain studio backdrop", "tabletop indoors", "on a shelf", "outdoors", "held in a hand", "in use"], defaultValues: ["plain studio backdrop", "tabletop indoors", "on a shelf", "outdoors"], recommended: true },
    { name: "lighting", values: ["soft diffuse light", "daylight", "hard directional light", "warm indoor", "night"], defaultValues: ["soft diffuse light", "daylight"], recommended: true },
  ],
  location: [
    { name: "camera position", values: ["as in the reference", "turned slightly left", "turned slightly right", "closer, medium shot", "slightly lower, looking up", "slightly higher, looking down", "wider view", "reverse angle", "high vantage"], defaultValues: ["as in the reference", "turned slightly left", "turned slightly right", "closer, medium shot"], recommended: true },
    { name: "time of day", values: ["morning", "midday", "overcast daylight", "golden hour", "blue hour", "night"], defaultValues: ["midday", "golden hour", "night"], recommended: true },
    { name: "occupancy", values: ["empty", "one person", "a few people", "crowded"], defaultValues: ["empty", "a few people"], recommended: true },
    { name: "weather", values: ["clear", "rain", "fog", "snow"] },
    { name: "season", values: ["spring", "summer", "autumn", "winter"] },
  ],
};

// Alpha / experimental types still use the catalog above; this flag remains for UI.
export const EXPERIMENTAL_TYPES = ["clothing", "expression", "pose", "camera_angle", "object"];

/**
 * Full catalog for a workflow type (clone so callers can mutate safely).
 * Pass `catalog` when using studio Settings overrides (defaults.axes_catalog).
 *
 * @param {string} type
 * @param {Record<string, CatalogAxis[]> | null} [catalog]
 * @returns {CatalogAxis[]}
 */
export function catalogAxesForType(type, catalog = null) {
  const source = catalog?.[type] ?? catalog?.character ?? AXES_CATALOG[type] ?? AXES_CATALOG.character;
  return source.map((axis) => ({
    name: axis.name,
    values: [...axis.values],
    recommended: axis.recommended === true,
    ...(Array.isArray(axis.defaultValues) ? { defaultValues: [...axis.defaultValues] } : {}),
  }));
}

/**
 * Pre-selected axes for a new plan: every recommended catalog entry, each narrowed to its
 * `defaultValues` where it declares them (see AXES_CATALOG on why the starting values are
 * a subset). A studio-authored catalog that declares none simply starts on every value.
 *
 * @param {string} type
 * @param {Record<string, CatalogAxis[]> | null} [catalog]
 * @returns {PlanAxis[]}
 */
export function defaultAxesForType(type, catalog = null) {
  return catalogAxesForType(type, catalog)
    .filter((axis) => axis.recommended)
    .map(({ name, values, defaultValues }) => ({
      name,
      values: [...(defaultValues?.length ? defaultValues : values)],
    }));
}

/**
 * How many images the selected axes produce (cartesian product size).
 * @param {{ name: string, values: string[] }[]} axes
 */
export function productImageCount(axes) {
  if (!axes?.length) return 0;
  return axes.reduce((product, axis) => {
    const n = axis.values?.filter((value) => String(value).trim()).length ?? 0;
    return product * Math.max(n, 0);
  }, 1);
}

/** Reject a plan before it can turn one instruction request into an unbounded batch. */
export function assertDatasetSizeWithinLimit(axes) {
  const count = productImageCount(axes);
  if (count > MAX_DATASET_SIZE) {
    throw badRequest(
      "PLAN_DATASET_TOO_LARGE",
      `These axes produce ${count} images; a plan can contain at most ${MAX_DATASET_SIZE}. Remove values before generating instructions.`,
    );
  }
}

/** Cartesian product of every axis's values, each combo an ordered [{axis, value}]. */
function crossProduct(axes) {
  return axes.reduce(
    (combos, axis) =>
      combos.flatMap((combo) =>
        axis.values
          .filter((value) => String(value).trim())
          .map((value) => [...combo, { axis: axis.name, value }]),
      ),
    [[]],
  );
}

/**
 * How many images an axis plan makes: the LoRA's effort, or every combination when the
 * axes offer fewer.
 *
 * @param {{ name: string, values: string[] }[]} axes
 * @param {keyof typeof DATASET_SIZES | null | undefined} effort
 */
export function plannedImageCount(axes, effort) {
  const product = productImageCount(axes);
  return effort ? Math.min(product, DATASET_SIZES[effort]) : product;
}

/**
 * Picks `size` combinations that spread every value, and every pair of values across two
 * axes, as evenly as the count allows. Greedy and deterministic: the next pick is the
 * combination whose values and pairs have been used least so far, the earliest on a tie,
 * so the same axes and effort always plan the same images.
 */
function balancedCombos(combos, size) {
  const valueUses = new Map();
  const pairUses = new Map();
  const keysOf = (combo) => {
    const values = combo.map((entry) => `${entry.axis}\u0000${entry.value}`);
    const pairs = values.flatMap((first, index) => values.slice(index + 1).map((second) => `${first}\u0001${second}`));
    return { values, pairs };
  };
  const keyed = combos.map((combo, index) => ({ index, ...keysOf(combo) }));
  const chosen = [];
  const remaining = new Set(keyed);
  while (chosen.length < size) {
    let best = null;
    let bestScore = null;
    for (const candidate of remaining) {
      const score = [
        candidate.values.reduce((total, key) => total + (valueUses.get(key) ?? 0), 0),
        candidate.pairs.reduce((total, key) => total + (pairUses.get(key) ?? 0), 0),
      ];
      if (!best || score[0] < bestScore[0] || (score[0] === bestScore[0] && score[1] < bestScore[1])) {
        best = candidate;
        bestScore = score;
      }
    }
    remaining.delete(best);
    chosen.push(best.index);
    for (const key of best.values) valueUses.set(key, (valueUses.get(key) ?? 0) + 1);
    for (const key of best.pairs) pairUses.set(key, (pairUses.get(key) ?? 0) + 1);
  }
  return chosen.sort((first, second) => first - second).map((index) => combos[index]);
}

/**
 * One slot per planned axis combination: every combination, or a balanced `effort`-sized
 * share of them when the axes offer more.
 *
 * @param {{ axes: { name: string, values: string[] }[], effort?: keyof typeof DATASET_SIZES | null }} input
 */
export function buildSlotSkeleton({ axes, effort = null }) {
  const active = (axes ?? []).filter(
    (axis) => axis?.name && Array.isArray(axis.values) && axis.values.some((v) => String(v).trim()),
  );
  if (active.length === 0) return [];
  const product = crossProduct(active);
  const size = plannedImageCount(active, effort);
  const combos = size < product.length ? balancedCombos(product, size) : product;
  return combos.map((combo, index) => ({
    slotId: `S${String(index + 1).padStart(2, "0")}`,
    // Axis name + value so Review/Captions show coverage, not a bare token like "running".
    label: combo.map((entry) => `${entry.axis}: ${entry.value}`).join(" · "),
  }));
}

/**
 * Structured-output schema for Gemini. Uses OpenAPI-style `nullable` rather than
 * JSON Schema union types (`type: ["string","null"]`), which Gemini rejects with 400.
 * Empty string is allowed for reuse slots; the normalizer treats "" like null.
 */
export const PLANNER_SCHEMA = {
  title: "PlannerSlots",
  type: "object",
  properties: {
    references: {
      type: "array",
      items: {
        type: "object",
        properties: {
          reference_key: { type: "string" },
          observations: {
            type: "array",
            items: {
              type: "object",
              properties: {
                axis: { type: "string" },
                value: { type: "string" },
                confidence: { type: "number" },
              },
              required: ["axis", "value"],
            },
          },
        },
        required: ["reference_key", "observations"],
      },
    },
    slots: {
      type: "array",
      items: {
        type: "object",
        properties: {
          slot_id: { type: "string" },
          // Empty string when operation is "reuse"; non-empty Change…/Keep… text when "edit".
          instruction: { type: "string", nullable: true },
          reference_key: { type: "string" },
          operation: { type: "string", enum: ["edit", "reuse"] },
          // The cartesian product happily produces "viewpoint: back · expression: laugh".
          // The planner marks a combination it cannot render, and says why in one line so
          // the Plan screen can show what was dropped rather than silently shrinking.
          skip: { type: "boolean" },
          skip_reason: { type: "string", nullable: true },
          changes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                axis: { type: "string" },
                from: { type: "string" },
                to: { type: "string" },
              },
              required: ["axis", "to"],
            },
          },
        },
        // Strict structured output only guarantees the properties named here. With just
        // slot_id required, the model was free to answer `{slot_id}` and nothing else —
        // measured at 48 of 60 slots on one run, which failed the whole regenerate.
        // `instruction` is nullable so a skipped slot can still satisfy it.
        required: ["slot_id", "instruction", "operation", "skip"],
      },
    },
  },
  required: ["slots"],
};

/**
 * Shared planner shell (not creative captions). Compiles Qwen Image Edit operations:
 * Change… sentences + one Keep… sentence. Type-specific preservation is injected via
 * {@link DEFAULT_PLANNER_TYPE_GUIDANCE} / `{{type_guidance}}`.
 *
 * Placeholders: `{{type_guidance}}`, `{{count}}`, `{{type}}`, `{{name}}`,
 * `{{trigger_word}}`, `{{description}}`, `{{axes}}`, `{{references}}`, `{{slots}}`.
 */
export const DEFAULT_PLANNER_PROMPT = `You generate edit instructions for Qwen Image Edit.
The workflow provides one or more reference images (up to five) of the same subject.
Analyze every labeled reference image before planning any slot.
For each planned slot, choose the reference image requiring the fewest necessary edits.
If a reference already satisfies every requested axis, return operation "reuse", a null instruction, and no changes.
Your goal is to generate diverse training images while preserving the LoRA concept for this workflow type.

Instruction format
Produce exactly one instruction for each slot.
Each instruction must contain:
1. One or more "Change..." sentences — only for the axis values in that slot's label.
2. One final "Keep..." sentence — every visible attribute not explicitly changed.

Examples of GOOD instructions:
- "Change the viewpoint to a left profile. Keep the person's identity, facial features, skin texture, body proportions, hairstyle, clothing and background unchanged."
- "Change the framing to a bust shot. Keep identity, skin texture, body proportions, pose, clothing and background unchanged."
- "Change the viewpoint to a three-quarter left view. Change the background to a city street in daylight. Keep identity, facial structure, expression, skin texture, hairstyle and clothing unchanged."

Examples of BAD instructions (never write these):
- "A full body shot of the character standing in a forest at sunset smiling."
- "Character sitting at a café wearing casual clothes."
- "Side profile with studio lighting, outdoor park."
Those rewrite the whole image and destroy the concept.

Rules
- Produce exactly one instruction for every slot.
- Only modify the axis values specified by that slot.
- Write one "Change..." sentence for each requested axis.
- Make the smallest edits necessary.
- Do not write a Change sentence for an axis the selected reference already satisfies.
- Preserve every visible attribute not explicitly changed.
- Preserve the exact camera distance, crop, framing, body proportions, pose, lighting, shadows, and background unless that axis is explicitly requested.
- Every Keep sentence must explicitly name identity, skin texture, and body proportions.
- Preserve the reference's rendering style, realism level, and level of detail exactly — never beautify, smooth skin, retouch, or make the image more photorealistic or more stylised than the reference.
- For viewpoint edits, rotate or reorient the subject only; do not recompose, zoom, recenter, or change the body pose.
- Never add or remove body parts, props, clothing, or background elements to satisfy a viewpoint target.
- Return the selected reference as reference_key (R1 to R5). The backend routes that image; do not write "Use Reference..." in instruction.
- Use operation "reuse" and instruction null when no edit is required. Never send a no-op through Qwen.
- Use concise imperative language ("Change…", "Keep…").
- Never add artistic styles or quality words.
- Never rewrite as a text-to-image caption.

{{type_guidance}}

Workflow type: {{type}}
Name: {{name}}
Trigger word: {{trigger_word}}
Description: {{description}}
Coverage axes (allowed values):
{{axes}}
Reference images (the image parts are labeled with these keys):
{{references}}
For each slot below, the text in parentheses is the axis combination. Produce exactly one instruction per slot id.
{{slots}}
Return JSON only.
{
  "references": [
    {"reference_key": "R1", "observations": [{"axis": "viewpoint", "value": "front", "confidence": 0.9}]}
  ],
  "slots": [
    {
      "slot_id": "...",
      "instruction": "..."
    }
  ]
}`;

/**
 * Per-LoRA-type preservation block. Injected into {@link DEFAULT_PLANNER_PROMPT} as
 * `{{type_guidance}}`. Settings can override each entry via `planner_type_<type>`.
 *
 * @type {Record<string, string>}
 */
export const DEFAULT_PLANNER_TYPE_GUIDANCE = {
  character: `Preserve the LoRA concept
The character identity is the learned concept.
Always preserve:
- identity
- facial structure and bone structure
- face shape and facial proportions
- hairstyle and hair colour
- eye colour
- skin texture, pores, and complexion — at the reference's own level of detail
- body proportions and size
- musculature and body tone
- shoulder, neck, chest, and arm shape
- skin tone
- permanent marks
- clothing design (unless a Change sentence targets clothing)
- accessories (unless a Change sentence targets them)
Only change when requested by the slot:
- viewpoint
- framing / shot distance
- pose
- lighting
- background / context
Do not change the expression unless the slot label names one. The expression in the reference is part of the face.
Never invent a different person or redesign the character.
Never beautify, smooth, or de-age the person; the reference's exact realism level and
texture are part of the concept, even when the reference is stylized or imperfect.`,

  clothing: `Preserve the LoRA concept
The garment is the learned concept.
Always preserve:
- garment design
- colours
- materials
- patterns
- logos
- stitching
- buttons
- zippers
- garment proportions
Never replace the garment with another design.
The wearer, pose, viewpoint, framing, lighting and background may change only when requested.`,

  expression: `Preserve the LoRA concept
The facial expression is the learned concept, so it has to appear on many different people.
Always preserve:
- the facial expression, exactly as the reference shows it
- its intensity
- viewpoint and framing, unless the slot changes them
Always change, as each slot asks:
- the person: a different identity, age and build from the reference
- clothing
- setting and background
- lighting
Never keep the reference's identity: a dataset of one person teaches the trigger word
that person rather than the facial expression.`,

  pose: `Preserve the LoRA concept
The body pose is the learned concept, so it has to appear on many different people.
Always preserve:
- the body pose and every limb position, exactly as the reference shows them
- body orientation
- full-body framing with uncropped limbs
Always change, as each slot asks:
- the person: a different identity, age and build from the reference
- clothing
- setting and background
- lighting
Never keep the reference's identity: a dataset of one person teaches the trigger word
that person rather than the body pose.`,

  camera_angle: `Preserve the LoRA concept
The camera angle is the learned concept, so it has to appear on many different subjects:
people, animals, objects and vehicles, as each slot names.
Always preserve:
- the camera angle and height relative to the subject
- the perspective and lens feel
- shot distance, unless the slot changes it
Always change, as each slot asks:
- the subject: the one the slot names, never the reference's; a person differs in
  identity, age and build
- clothing, when the subject is a person
- setting and background
- lighting
Never keep the reference's identity: a dataset of one subject teaches the trigger word
that subject rather than the camera angle.`,

  object: `Preserve the LoRA concept
The object is the learned concept.
Always preserve:
- object identity
- geometry
- proportions
- materials
- colours
- textures
- defining details
Only change:
- viewpoint
- scale
- lighting
- context
Never replace the object.`,

  location: `Preserve the LoRA concept
The location is the learned concept.
Always preserve:
- place
- architecture
- layout
- landmarks
- structural details
Only change:
- viewpoint
- framing
- lighting
- time of day
- weather
- season
- occupancy
Never replace the location with a different place.`,
};

/** Settings keys for per-type planner guidance. */
export const PLANNER_TYPE_PROMPT_KEYS = {
  character: "planner_type_character",
  clothing: "planner_type_clothing",
  expression: "planner_type_expression",
  pose: "planner_type_pose",
  camera_angle: "planner_type_camera_angle",
  object: "planner_type_object",
  location: "planner_type_location",
};

/**
 * @param {string} type
 * @param {Record<string, unknown> | null | undefined} [defaults]
 */
export function plannerTypeGuidance(type, defaults = null) {
  const key = PLANNER_TYPE_PROMPT_KEYS[type];
  const override = key && defaults && typeof defaults[key] === "string" ? defaults[key].trim() : "";
  if (override) return override;
  return DEFAULT_PLANNER_TYPE_GUIDANCE[type] ?? DEFAULT_PLANNER_TYPE_GUIDANCE.character;
}

/**
 * Picks the lowest-cost reference from Gemini's constrained observations. The model may
 * suggest a key, but the backend owns this deterministic policy. Unknown observations
 * are penalized more than a known mismatch so an uncertain exact match cannot become a
 * no-op by accident.
 *
 * @param {{ references?: { reference_key: string, observations?: { axis: string, value: string, confidence?: number }[] }[], preferredKey?: string, label: string }} input
 */
export function chooseReferenceKey({ references = [], preferredKey = null, label }) {
  const targets = new Map(
    label.split(" · ").map((entry) => {
      const separator = entry.indexOf(": ");
      return separator === -1 ? [entry, ""] : [entry.slice(0, separator), entry.slice(separator + 2)];
    }),
  );
  const candidates = references
    .filter((reference) => reference && typeof reference.reference_key === "string")
    .map((reference, index) => {
      const observations = new Map(
        (reference.observations ?? [])
          .filter((observation) => observation && typeof observation.axis === "string")
          .map((observation) => [observation.axis, observation]),
      );
      let cost = 0;
      let exact = true;
      for (const [axis, target] of targets) {
        const observation = observations.get(axis);
        const confidence = Number(observation?.confidence ?? 0);
        if (!observation || observation.value === "not_visible" || confidence < 0.8) {
          cost += 2;
          exact = false;
        } else if (observation.value !== target) {
          cost += 1;
          exact = false;
        }
      }
      return { key: reference.reference_key, cost, exact, index };
    });

  if (candidates.length === 0) return { key: preferredKey, exact: false };
  candidates.sort((left, right) => left.cost - right.cost || left.index - right.index);
  return candidates[0];
}

/**
 * @param {{
 *   workflow: { type: string, name: string, triggerWord: string | null, description: string | null },
 *   axes: { name: string, values: string[] }[],
 *   slotSkeleton: { slotId: string, label: string }[],
 *   guidance?: string | null,
 *   template?: string | null,
 *   typeGuidance?: string | null,
 *   defaults?: Record<string, unknown> | null,
 * }} input
 */
export function buildPlannerPrompt({
  workflow,
  axes,
  slotSkeleton,
  guidance,
  template,
  typeGuidance,
  defaults,
  references = [],
}) {
  const body = (template && template.trim()) || DEFAULT_PLANNER_PROMPT;
  const typeBlock =
    (typeGuidance && typeGuidance.trim()) ||
    plannerTypeGuidance(workflow.type, defaults);
  const slotsBlock = slotSkeleton.map((slot) => `- ${slot.slotId} (${slot.label})`).join("\n");
  const axesBlock = axes.map((axis) => `${axis.name} (${axis.values.join(", ")})`).join("; ");
  const referencesBlock = references.length
    ? references
        .map((reference) => `- R${reference.position} (position ${reference.position}${reference.label ? `, ${reference.label}` : ""})`)
        .join("\n")
    : "(no reference images supplied; use the legacy text-only planner behavior)";

  // Appended after substitution, never inside the template: `planner_prompt` is editable
  // in Settings, and a customised one that lost this rule would go back to emitting an
  // instruction for every incoherent combination.
  const pruneRule = [
    "",
    "PRUNING. The slot list is the full cartesian product of the axes, so some combinations",
    "cannot physically exist — a facial expression on a back view, eye contact in profile.",
    "For each of those set \"skip\": true and give a one-line \"skip_reason\" naming the axes",
    "that conflict. Skip only genuine impossibilities, never combinations that are merely",
    "uncommon or harder to render, and never every slot of an axis value that has some",
    "workable pairing. A skipped slot needs no instruction.",
  ].join("\n");

  const clothing = clothingRule(workflow);
  const owner = ownerGuidanceRule(guidance);
  const shots = composedShotRule(slotSkeleton);

  return body
    .replaceAll("{{type_guidance}}", typeBlock)
    .replaceAll("{{count}}", String(slotSkeleton.length))
    .replaceAll("{{type}}", workflow.type)
    .replaceAll("{{name}}", workflow.name)
    .replaceAll("{{trigger_word}}", workflow.triggerWord ?? "(none)")
    .replaceAll("{{description}}", workflow.description ?? "(none)")
    .replaceAll("{{axes}}", axesBlock || "(default axes)")
    .replaceAll("{{references}}", referencesBlock)
    .replaceAll("{{slots}}", slotsBlock)
    // Templates saved before guidance moved out of the shell still carry this placeholder.
    .replaceAll("{{tweak}}", "")
    .trim()
    .concat("\n", pruneRule, shots ? `\n\n${shots}` : "", clothing ? `\n\n${clothing}` : "", owner ? `\n\n${owner}` : "");
}

/**
 * How to read a composed slot (composition.js). Appended after substitution, like the
 * prune rule, so a customised template cannot drop it. Every composed slot names its own
 * background, close-ups included: the edit model keeps the reference background unless
 * told otherwise, and a background every image shares is learned as part of the subject.
 *
 * @param {{ label: string }[]} slotSkeleton
 * @returns {string | null}
 */
export function composedShotRule(slotSkeleton) {
  if (!slotSkeleton.some((slot) => slot.label.startsWith("shot distance:"))) return null;
  return [
    "SHOTS. Each slot names its framing (shot distance), viewpoint and context.",
    "For every slot that names a context, close-ups included, write a Change sentence that sets the background to that context and the light it implies.",
    "\"over the shoulder\": the camera is behind one of the subject's shoulders and the subject turns their head back towards it, so part of the face shows.",
    "\"back\": the camera sees the subject from behind. Show hair and clothing from behind; do not invent a face.",
    "\"high angle\" looks down at the subject from above eye level; \"low angle\" looks up from below it.",
  ].join("\n");
}

/**
 * The owner's steering for one write (Write with guidance on the Dataset stage). It is
 * appended after substitution, like the prune and clothing rules, so a customised
 * template cannot drop it. It is worded as subordinate to every rule before it: the
 * guidance shapes what each instruction asks for, never the output format, the slot list
 * or the reference choice.
 *
 * @param {string | null | undefined} guidance
 * @returns {string | null}
 */
export function ownerGuidanceRule(guidance) {
  const text = guidance?.trim();
  if (!text) return null;
  return [
    "OWNER'S GUIDANCE. The owner asked for these instructions to follow this direction:",
    `"${text}"`,
    "Apply it to every instruction where the slot's axis values allow it.",
    "It never changes the output format, the number of slots, the slot ids, the reference choice or any rule above.",
    "Where it conflicts with those, follow the rules and ignore that part of the guidance.",
  ].join("\n");
}

/**
 * Merges Gemini's (or the fixture's) instructions onto the skeleton.
 * Full regenerate replaces prior hand edits by default (explicit "Regenerate
 * instructions" should not keep old custom text). Pass preserveHandEdited: true
 * only when a partial regen must keep marked slots.
 *
 * @param {{
 *   raw: unknown,
 *   skeleton: { slotId: string, label: string }[],
 *   previousSlots?: { slot_id: string, instruction: string, hand_edited: boolean }[],
 *   preserveHandEdited?: boolean,
 * }} input
 */
export function normalizePlannerResponse({
  raw,
  skeleton,
  previousSlots = [],
  preserveHandEdited = false,
}) {
  if (!raw || !Array.isArray(raw.slots)) {
    throw badGateway(
      "PLANNER_INVALID_RESPONSE",
      "The planner did not return a usable slot list.",
    );
  }

  const bySlotId = new Map(
    raw.slots.filter((slot) => slot && typeof slot.slot_id === "string").map((slot) => [slot.slot_id, slot]),
  );
  const previousBySlotId = new Map(previousSlots.map((slot) => [slot.slot_id, slot]));

  // A composed slot's band and attributes are what the planner was asked about, so they
  // ride along whatever it answered (composition.js). Axis slots carry none.
  return skeleton.map((entry) => ({
    ...compositionFields(previousBySlotId.get(entry.slotId)),
    ...normalizeSlot(entry),
  }));

  function normalizeSlot({ slotId, label }) {
    const previous = previousBySlotId.get(slotId);
    // A skip the reviewer set by hand outranks the planner and survives every later
    // regenerate — unlike instruction text, which "Regenerate instructions" is expected
    // to replace. Losing it would silently reinstate a slot they deliberately dropped.
    const override = previous?.skip_override ?? null;
    const keepOverride = override ? { skip_override: override } : {};

    if (preserveHandEdited && previous?.hand_edited) {
      return {
        slot_id: slotId,
        label,
        instruction: previous.instruction,
        hand_edited: true,
        ...keepOverride,
        ...(override === "skip" ? { skipped: true, skip_reason: previous.skip_reason ?? null } : {}),
        ...(previous.source_reference_id ? { source_reference_id: previous.source_reference_id } : {}),
        ...(previous.operation ? { operation: previous.operation } : {}),
        ...(previous.changes ? { changes: previous.changes } : {}),
      };
    }

    if (override === "skip") {
      return {
        slot_id: slotId,
        label,
        instruction: "",
        hand_edited: false,
        skipped: true,
        skip_reason: previous?.skip_reason ?? null,
        ...keepOverride,
      };
    }

    const candidate = bySlotId.get(slotId);

    // A pruned combination keeps its row so the Plan screen can show what was dropped and
    // why; it carries no instruction, and the service excludes it from the image count.
    // `keep` is the reviewer overruling that verdict, so the prune is ignored and the slot
    // falls through to need an instruction like any other.
    if (candidate?.skip === true && override !== "keep") {
      const reason =
        typeof candidate.skip_reason === "string" && candidate.skip_reason.trim()
          ? candidate.skip_reason.trim()
          : null;
      return { slot_id: slotId, label, instruction: "", hand_edited: false, skipped: true, skip_reason: reason, ...keepOverride };
    }

    const rawInstruction =
      typeof candidate?.instruction === "string" ? candidate.instruction.trim() : "";
    // Gemini may send null/empty for reuse; treat both as no instruction. A `reuse` slot
    // that arrives *with* instruction text has it dropped: expand copies the reference
    // and never sends it, so keeping the words would only show the Plan screen an edit
    // for a tile that is not going to be edited. The fast planner writes them; the
    // reasoning one leaves them null.
    const instruction = candidate?.operation === "reuse" ? "" : rawInstruction;
    // A slot the planner answered incompletely is the slot's problem, not the plan's:
    // one dropped instruction used to reject all 60. It is marked for the repair pass,
    // and anything still unanswered after that is regenerable on its own from the Plan
    // screen. `reuse` legitimately carries no instruction.
    if (!instruction && candidate?.operation !== "reuse") {
      return { slot_id: slotId, label, instruction: "", hand_edited: false, needs_instruction: true, ...keepOverride };
    }
    const normalized = { slot_id: slotId, label, instruction, hand_edited: false, ...keepOverride };
    if (candidate?.reference_key) normalized.reference_key = candidate.reference_key;
    if (candidate?.operation) normalized.operation = candidate.operation;
    if (Array.isArray(candidate?.changes)) normalized.changes = candidate.changes;
    return normalized;
  }
}
