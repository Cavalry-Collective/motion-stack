import type { DatasetSize, PlanAxis, PlanSlot, WorkflowType } from "@/services/workflows";
import { WORKFLOW_TYPES } from "@/services/workflows";
import type { AxesCatalog, CatalogAxisSetting } from "@/services/settings";

/**
 * The Plan screen's pure rules — catalog, product count, grouping — with no React
 * and no I/O so they can be tested directly (apps/lora-studio/web/CLAUDE.md "Testing").
 *
 * Built-in catalog mirrors apps/lora-studio/api/src/modules/workflows/domain/planner.js
 * AXES_CATALOG. Studio Settings can override via defaults.axes_catalog.
 */

/**
 * `values` is the full editable menu; `defaultValues` is the subset a fresh plan starts
 * on. They differ because slots are the cartesian product of the selected axes, so
 * pre-selecting every value of three axes would open a workflow on 168 images.
 */
export type CatalogAxis = PlanAxis & { recommended?: boolean; defaultValues?: string[] };

/** Soft quality target (20–30 diverse images). Soft-warn in the UI when product exceeds this. */
export const RECOMMENDED_DATASET_SIZE = 30;

/**
 * Hard ceiling on the same product (planner.js MAX_DATASET_SIZE — keep in step). Above
 * RECOMMENDED_DATASET_SIZE Edit values argues; above this it refuses to advance.
 */
export const MAX_DATASET_SIZE = 50;

/**
 * Rough wall-clock for expand jobs on a warm RunPod worker.
 * An estimate, not a promise: cold starts and queueing move it.
 */
const SECONDS_PER_JOB = 22;

export function estimateJobMinutes(jobCount: number): number {
  return Math.max(1, Math.round((jobCount * SECONDS_PER_JOB) / 60));
}

/** A copy of apps/lora-studio/api/.../planner.js AXES_CATALOG; plan-model.test.ts fails if they drift. */
export const BUILTIN_AXES_CATALOG: Record<WorkflowType, CatalogAxis[]> = {
  character: [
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
    {
      name: "wearer",
      values: ["slim woman, East Asian", "athletic man, Black", "plus-size woman, white", "older man, South Asian", "heavyset man, Latino", "older woman, Middle Eastern", "petite woman, Black"],
      defaultValues: ["slim woman, East Asian", "athletic man, Black", "plus-size woman, white"],
      recommended: true,
    },
    {
      name: "viewpoint",
      values: ["front view", "front-right quarter view", "front-left quarter view", "right side view", "back view", "back-right quarter view"],
      defaultValues: ["front view", "front-right quarter view"],
      recommended: true,
    },
    {
      name: "setting",
      values: ["plain studio backdrop", "indoor home", "city street", "park or nature", "office", "night street"],
      defaultValues: ["plain studio backdrop", "city street"],
      recommended: true,
    },
    {
      name: "pose",
      values: ["standing", "walking", "sitting", "arms raised", "turning", "leaning"],
      defaultValues: ["standing", "walking"],
      recommended: true,
    },
    {
      name: "framing",
      values: ["full body", "three-quarter body", "upper body"],
    },
  ],
  expression: [
    {
      name: "identity",
      values: ["young woman, East Asian, grey knit sweater, plain studio backdrop", "middle-aged man, Black, denim jacket, city street in daylight", "older woman, white, floral blouse, home interior with warm lamp light", "young man, South Asian, white t-shirt, park in daylight", "middle-aged woman, Latina, navy blazer, office", "older man, Middle Eastern, wool coat, overcast street", "young man, white, hoodie, café interior", "middle-aged woman, Black, linen shirt, beach at golden hour"],
      defaultValues: ["young woman, East Asian, grey knit sweater, plain studio backdrop", "middle-aged man, Black, denim jacket, city street in daylight", "older woman, white, floral blouse, home interior with warm lamp light", "young man, South Asian, white t-shirt, park in daylight", "middle-aged woman, Latina, navy blazer, office", "older man, Middle Eastern, wool coat, overcast street"],
      recommended: true,
    },
    {
      name: "viewpoint",
      values: ["front view", "front-right quarter view", "front-left quarter view", "elevated shot", "low-angle shot", "right side view"],
      defaultValues: ["front view", "front-right quarter view"],
      recommended: true,
    },
    {
      name: "framing",
      values: ["close-up face", "head and shoulders", "upper body"],
      defaultValues: ["close-up face", "head and shoulders"],
      recommended: true,
    },
    {
      name: "medium",
      values: ["photo", "3D render", "anime illustration"],
    },
  ],
  pose: [
    {
      name: "subject",
      values: ["slim young woman in jeans and t-shirt", "heavyset middle-aged man in a suit", "plus-size woman in athleisure", "older man in a shirt and chinos", "athletic young man in sportswear", "petite older woman in a cardigan and trousers", "middle-aged woman in work overalls", "woman in a summer dress"],
      defaultValues: ["slim young woman in jeans and t-shirt", "heavyset middle-aged man in a suit", "plus-size woman in athleisure", "older man in a shirt and chinos", "athletic young man in sportswear", "petite older woman in a cardigan and trousers"],
      recommended: true,
    },
    {
      name: "viewpoint",
      values: ["front view", "front-right quarter view", "right side view", "back view", "elevated shot", "low-angle shot"],
      defaultValues: ["front view", "front-right quarter view"],
      recommended: true,
    },
    {
      name: "setting",
      values: ["plain studio backdrop, soft light", "indoor home, warm lamp light", "city street, overcast", "park, daylight", "office, overhead light", "beach, golden hour"],
      defaultValues: ["plain studio backdrop, soft light", "park, daylight"],
      recommended: true,
    },
  ],
  camera_angle: [
    {
      name: "subject",
      values: ["older man in a coat", "young woman in sportswear", "group of three friends", "dog", "bicycle", "coffee mug on a table", "red car", "building facade"],
      defaultValues: ["older man in a coat", "dog", "bicycle", "coffee mug on a table"],
      recommended: true,
    },
    {
      name: "setting",
      values: ["indoor room", "city street", "nature", "studio backdrop", "large interior hall"],
      defaultValues: ["indoor room", "city street", "nature"],
      recommended: true,
    },
    {
      name: "shot distance",
      values: ["close-up", "medium shot", "wide shot"],
      defaultValues: ["medium shot", "wide shot"],
      recommended: true,
    },
    {
      name: "lighting",
      values: ["daylight", "golden hour", "overcast", "night", "studio light"],
    },
    {
      name: "subject orientation",
      values: ["facing camera", "side-on", "facing away"],
    },
  ],
  object: [
    {
      name: "viewpoint",
      values: ["front view", "front-right quarter view", "right side view", "back view", "high-angle shot", "low-angle shot"],
      defaultValues: ["front view", "front-right quarter view", "right side view"],
      recommended: true,
    },
    {
      name: "setting",
      values: ["plain studio backdrop", "tabletop indoors", "on a shelf", "outdoors", "held in a hand", "in use"],
      defaultValues: ["plain studio backdrop", "tabletop indoors", "on a shelf", "outdoors"],
      recommended: true,
    },
    {
      name: "lighting",
      values: ["soft diffuse light", "daylight", "hard directional light", "warm indoor", "night"],
      defaultValues: ["soft diffuse light", "daylight"],
      recommended: true,
    },
  ],
  location: [
    {
      name: "camera position",
      values: ["as in the reference", "turned slightly left", "turned slightly right", "closer, medium shot", "slightly lower, looking up", "slightly higher, looking down", "wider view", "reverse angle", "high vantage"],
      defaultValues: ["as in the reference", "turned slightly left", "turned slightly right", "closer, medium shot"],
      recommended: true,
    },
    {
      name: "time of day",
      values: ["morning", "midday", "overcast daylight", "golden hour", "blue hour", "night"],
      defaultValues: ["midday", "golden hour", "night"],
      recommended: true,
    },
    {
      name: "occupancy",
      values: ["empty", "one person", "a few people", "crowded"],
      defaultValues: ["empty", "a few people"],
      recommended: true,
    },
    {
      name: "weather",
      values: ["clear", "rain", "fog", "snow"],
    },
    {
      name: "season",
      values: ["spring", "summer", "autumn", "winter"],
    },
  ],
};

function cloneCatalogAxis(axis: CatalogAxis | CatalogAxisSetting): CatalogAxis {
  const defaultValues = Array.isArray(axis.defaultValues)
    ? axis.defaultValues.filter((value) => axis.values.includes(value))
    : [];
  return {
    name: axis.name,
    values: [...axis.values],
    recommended: axis.recommended === true,
    ...(defaultValues.length ? { defaultValues } : {}),
  };
}

/** Deep clone of the built-in catalog (Settings seed / Reset). */
export function builtinAxesCatalog(): AxesCatalog {
  return Object.fromEntries(
    WORKFLOW_TYPES.map((type) => [
      type,
      BUILTIN_AXES_CATALOG[type].map((axis) => cloneCatalogAxis(axis)),
    ]),
  ) as AxesCatalog;
}

/**
 * Normalize Settings `defaults.axes_catalog` (or any partial map) against the
 * built-in research lists so every workflow type is present.
 */
export function normalizeAxesCatalog(raw: unknown): AxesCatalog {
  const base = builtinAxesCatalog();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;

  const source = raw as Record<string, unknown>;
  for (const type of WORKFLOW_TYPES) {
    const list = source[type];
    if (!Array.isArray(list) || list.length === 0) continue;
    const axes: CatalogAxis[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const name = typeof row.name === "string" ? row.name.trim() : "";
      if (!name) continue;
      const values = Array.isArray(row.values)
        ? row.values.map((value) => String(value).trim()).filter(Boolean)
        : [];
      // The backend keeps the subset a fresh plan starts on (settings/domain/axes-catalog.js);
      // dropping it here lost a studio's saved default selection on its next save.
      const defaultValues = Array.isArray(row.defaultValues)
        ? row.defaultValues.map((value) => String(value).trim()).filter((value) => values.includes(value))
        : [];
      axes.push({
        name,
        values,
        recommended: row.recommended === true,
        ...(defaultValues.length > 0 ? { defaultValues } : {}),
      });
    }
    if (axes.length > 0) base[type] = axes;
  }
  return base;
}

export function catalogAxesForType(
  type: WorkflowType,
  catalog: AxesCatalog | null = null,
): CatalogAxis[] {
  const source =
    catalog?.[type] ?? catalog?.character ?? BUILTIN_AXES_CATALOG[type] ?? BUILTIN_AXES_CATALOG.character;
  return source.map((axis) => cloneCatalogAxis(axis));
}

/**
 * The recommended axes for a type, each narrowed to its starting values (pre-selected on
 * first visit). Mirrors planner.js `defaultAxesForType`.
 */
export function defaultAxesForType(
  type: WorkflowType,
  catalog: AxesCatalog | null = null,
): PlanAxis[] {
  return catalogAxesForType(type, catalog)
    .filter((axis) => axis.recommended)
    .map(({ name, values, defaultValues }) => ({
      name,
      values: [...(defaultValues?.length ? defaultValues : values)],
    }));
}

/** Cartesian product size: how many combinations the axes offer. */
export function productImageCount(axes: PlanAxis[]): number {
  if (axes.length === 0) return 0;
  return axes.reduce((product, axis) => {
    const n = axis.values.filter((value) => value.trim()).length;
    return product * n;
  }, 1);
}

/** Images per effort; mirrors composition.js DATASET_SIZES. */
const EFFORT_IMAGE_COUNT: Record<DatasetSize, number> = { low: 12, standard: 16, max: 24 };

/**
 * How many images an axis plan makes (planner.js plannedImageCount): the LoRA's effort,
 * or every combination when the axes offer fewer.
 */
export function plannedImageCount(axes: PlanAxis[], effort: DatasetSize | null): number {
  const product = productImageCount(axes);
  return effort ? Math.min(product, EFFORT_IMAGE_COUNT[effort]) : product;
}

/**
 * Coverage labels for each slot id from the plan axes — same shape as the backend
 * planner skeleton (`axis: value · …`). Used when stored item labels are still bare
 * values from older expands.
 */
export function coverageLabelsBySlotId(axes: PlanAxis[]): Map<string, string> {
  const active = axes
    .map((axis) => ({
      name: axis.name.trim(),
      values: axis.values.map((value) => value.trim()).filter(Boolean),
    }))
    .filter((axis) => axis.name && axis.values.length > 0);

  const map = new Map<string, string>();
  if (active.length === 0) return map;

  let combos: { axis: string; value: string }[][] = [[]];
  for (const axis of active) {
    combos = combos.flatMap((combo) =>
      axis.values.map((value) => [...combo, { axis: axis.name, value }]),
    );
  }

  combos.forEach((combo, index) => {
    const slotId = `S${String(index + 1).padStart(2, "0")}`;
    map.set(slotId, combo.map((entry) => `${entry.axis}: ${entry.value}`).join(" · "));
  });
  return map;
}

/** Prefer axes-derived label, then stored plan/item label, then slot id. */
export function coverageLabelForItem(
  item: { slotId: string | null; label: string | null },
  labelsBySlotId: Map<string, string>,
): string | null {
  if (item.slotId && labelsBySlotId.has(item.slotId)) {
    return labelsBySlotId.get(item.slotId) ?? null;
  }
  const stored = item.label?.trim();
  return stored || item.slotId || null;
}

/** Which sub-step of Generate dataset the user is on. No Gemini intro step. */
export type PlanStep = "axes" | "review";

/**
 * Resume from persisted plan: slots → review; else axes (seed defaults if empty).
 */
export function initialPlanStep(plan: { axes: PlanAxis[]; slots: PlanSlot[] } | null): PlanStep {
  if (plan?.slots?.length) return "review";
  return "axes";
}

export function initialAxesDraft(
  plan: { axes: PlanAxis[] } | null,
  type: WorkflowType,
  catalog: AxesCatalog | null = null,
): PlanAxis[] {
  if (plan?.axes?.length) return plan.axes.map((axis) => ({ ...axis, values: [...axis.values] }));
  return defaultAxesForType(type, catalog);
}

const LABEL_SEPARATOR = " · ";

export type SlotGroup = {
  heading: string | null;
  slots: PlanSlot[];
};

export function groupSlotsByAxis(slots: PlanSlot[]): SlotGroup[] {
  const multiAxis = slots.some((slot) => slot.label.includes(LABEL_SEPARATOR));
  if (!multiAxis) return slots.length === 0 ? [] : [{ heading: null, slots }];

  const groups: SlotGroup[] = [];
  for (const slot of slots) {
    const heading = slot.label.split(LABEL_SEPARATOR)[0];
    const current = groups.at(-1);
    if (current?.heading === heading) current.slots.push(slot);
    else groups.push({ heading, slots: [slot] });
  }
  return groups;
}

export function handEditedCount(slots: PlanSlot[]): number {
  return slots.filter((slot) => slot.handEdited).length;
}
