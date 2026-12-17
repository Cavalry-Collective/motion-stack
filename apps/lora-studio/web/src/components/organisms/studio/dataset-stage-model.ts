import { t, tCount } from "@/i18n";
import type { DatasetItem } from "@/services/dataset";
import type { Job } from "@/services/jobs";
import type { PlanAxis, PlanBand, PlanSlot, SourceMode } from "@/services/workflows";

import { BAND_ORDER } from "../wizard/composition-model";
import type { ItemCounts } from "../wizard/dataset-model";
import { DATASET_PHASES } from "./stage-model";
import type { DatasetPhase } from "./stage-model";

/** The fewest images training accepts (training/domain/dataset-zip.js `DATASET_TOO_SMALL`). */
export const MIN_TRAINING_IMAGES = 10;

/**
 * How many images Generate makes from a plan: every slot that will render, plus the
 * reference photo, which expand adds unedited when no slot reuses one
 * (expand-workflow.js `REFERENCE_SLOT_ID`).
 */
export function imagesToGenerate(slots: PlanSlot[]): number {
  const rendered = slots.filter((slot) => !slot.skipped && !slot.needsInstruction).length;
  return rendered + (addsReferencePhoto(slots) ? 1 : 0);
}

/** The unedited reference photo joins the set unless a kept slot already reuses it. */
export function addsReferencePhoto(slots: PlanSlot[]): boolean {
  return !slots.some((slot) => !slot.skipped && slot.operation === "reuse");
}

export function isDatasetPhase(value: string | null): value is DatasetPhase {
  return (DATASET_PHASES as readonly string[]).includes(value ?? "");
}

/**
 * The phase the screen shows (contracts/ui-routes.md `?phase=`). The data decides how far
 * the dataset has got; an address may name an earlier phase to look back at it, never a
 * later one. An uploaded dataset is only ever reviewed, and a running generation is what
 * the screen shows until it ends.
 */
export function resolvePhase(
  requested: string | null,
  derived: DatasetPhase,
  sourceMode: SourceMode | null,
): DatasetPhase {
  if (sourceMode === "upload_dataset") return "review";
  if (derived === "generating" || !isDatasetPhase(requested) || requested === "generating") return derived;
  return DATASET_PHASES.indexOf(requested) <= DATASET_PHASES.indexOf(derived) ? requested : derived;
}

export function isWaiting(item: Pick<DatasetItem, "status">): boolean {
  return item.status === "generating" || item.status === "pending";
}

const GENERATION_JOBS = ["dataset_batch", "dataset_item"];

/** What Stop ends: the batch expand submitted and any single image being redone. */
export function runningGeneration(jobs: Job[]): Job[] {
  return jobs.filter(
    (job) => GENERATION_JOBS.includes(job.type) && (job.status === "queued" || job.status === "running"),
  );
}

/**
 * Whether a whole set is being generated. Redoing single images in Review is not: those
 * tiles show their own loading, and the screen stays in Review with captions in view.
 */
export function runningBatch(jobs: Job[]): boolean {
  return runningGeneration(jobs).some((job) => job.type === "dataset_batch");
}

/**
 * Where each running generation job is before its images arrive, so a long RunPod queue
 * or a cold start reads as progress rather than a stalled bar. A job stays `queued`
 * until its worker's first progress post (record-job-progress.js), and the worker posts
 * `load:<component>` while it loads the model (apps/lora-studio/workers/CONTRACTS.md "Progress").
 */
export type RampUp = {
  waiting: number;
  loading: number;
  working: number;
  /** How long the oldest job has waited, once that is long enough to be worth saying. */
  waitingForMs: number | null;
};

/** A wait shorter than this is normal queueing, so the screen does not count it ("0 s"). */
export const WAIT_SHOWN_FROM_MS = 5000;

export function generationRampUp(jobs: Job[], now: number): RampUp {
  const running = runningGeneration(jobs);
  const waiting = running.filter((job) => job.status === "queued");
  const loading = running.filter((job) => job.status === "running" && /^load/.test(job.progress?.phase ?? ""));
  const oldest = Math.min(...waiting.map((job) => Date.parse(job.createdAt)));
  const waitedMs = waiting.length > 0 ? Math.max(0, now - oldest) : 0;
  return {
    waiting: waiting.length,
    loading: loading.length,
    working: running.length - waiting.length - loading.length,
    waitingForMs: waitedMs >= WAIT_SHOWN_FROM_MS ? waitedMs : null,
  };
}

/**
 * One tile of the dataset gallery: a planned image, its render once one exists, or a
 * render with no plan behind it (an uploaded dataset, or a slot the plan later dropped).
 * The key is what `?image=` names.
 */
export type GalleryEntry = { key: string; slot: PlanSlot | null; item: DatasetItem | null };

export function galleryEntries(slots: PlanSlot[], items: DatasetItem[]): GalleryEntry[] {
  const bySlotId = new Map(items.filter((item) => item.slotId).map((item) => [item.slotId, item] as const));
  const placed = new Set<string>();
  // Generating writes an image row for every planned slot at once, so once there are
  // images, a slot without one is an image the creator removed: it is gone from the set,
  // not waiting to be made.
  const generated = items.length > 0;
  const planned = slots
    .filter((slot) => !slot.skipped || bySlotId.has(slot.slotId))
    .filter((slot) => !generated || bySlotId.has(slot.slotId))
    .map((slot) => {
      const item = bySlotId.get(slot.slotId) ?? null;
      if (item) placed.add(item.id);
      return { key: slot.slotId, slot, item };
    });
  const unplanned = items.filter((item) => !placed.has(item.id)).map((item) => ({ key: item.id, slot: null, item }));
  return [...planned, ...unplanned];
}

/** The slot id Generate gives the creator's own photo when it adds it to the set unedited. */
const REFERENCE_SLOT_ID = "R01";

/** True for the creator's own photo in the set, which belongs to no plan slot. */
export function isReferencePhoto(entry: GalleryEntry): boolean {
  return !entry.slot && entry.item?.slotId === REFERENCE_SLOT_ID;
}

/** What a batch item the creator stopped carries as its error (terminate-jobs.js `STOPPED_REASON`). */
const STOPPED_REASON = "stopped";

/** A failed image the creator stopped, rather than one the worker could not make. */
export function isStopped(item: Pick<DatasetItem, "status" | "error"> | null): boolean {
  return item?.status === "failed" && item.error === STOPPED_REASON;
}

/**
 * Where focus goes once tiles are removed: the first tile left after the first one
 * removed, else the last one left before it, else nowhere (null). A removal from outside
 * the gallery, such as the creator's own photo, hands focus to the first tile.
 */
export function focusAfterRemoval(order: readonly string[], removed: ReadonlySet<string>): string | null {
  const first = order.findIndex((key) => removed.has(key));
  const left = order.filter((key) => !removed.has(key));
  if (first < 0) return left[0] ?? null;
  return order.slice(first).find((key) => !removed.has(key)) ?? left.at(-1) ?? null;
}

/** The instruction an image is (re)generated from: the plan's, unless it only has its own. */
export function instructionFor(entry: GalleryEntry): string {
  return entry.slot?.instruction?.trim() || entry.item?.instruction?.trim() || "";
}

/**
 * The likeness check's criteria and pass marks, in the order the drawer lists them
 * (mirrors api dataset/domain/fidelity.js `FIDELITY_THRESHOLDS`).
 */
export const LIKENESS_CRITERIA = [
  { criterion: "identity", threshold: 0.8 },
  { criterion: "skin_texture", threshold: 0.7 },
  { criterion: "physique", threshold: 0.7 },
  { criterion: "style", threshold: 0.7 },
] as const;

export type LikenessCriterion = (typeof LIKENESS_CRITERIA)[number]["criterion"];

export type LikenessCheck =
  | {
      status: "passed" | "drifted";
      /** The identity score, which the tile shows as its likeness. */
      likeness: number;
      criteria: { criterion: LikenessCriterion; score: number; threshold: number; passed: boolean }[];
      reasons: string[];
    }
  | { status: "unavailable" };

/**
 * What the likeness check says about a finished image, or null when it says nothing: the
 * image is still being made, or it was never checked (an uploaded image, or the creator's
 * own photo). A drifted first attempt is re-rolled once by the API, so an image still
 * drifted after that shows as drifted until the creator regenerates it.
 */
export function likenessCheck(item: DatasetItem | null): LikenessCheck | null {
  const fidelity = item?.fidelity;
  if (!item || !fidelity || item.status !== "generated") return null;
  if ("error" in fidelity) return { status: "unavailable" };
  const criteria = LIKENESS_CRITERIA.map(({ criterion, threshold }) => {
    const score = fidelity.scores[criterion] ?? 0;
    return { criterion, score, threshold, passed: score >= threshold };
  });
  return {
    status: fidelity.pass ? "passed" : "drifted",
    likeness: fidelity.scores.identity ?? 0,
    criteria,
    reasons: fidelity.reasons,
  };
}

/** A score as the screen writes it: two decimals, "0.86". */
export function formatScore(score: number): string {
  return score.toFixed(2);
}

export type GenerationProgress = { done: number; failed: number; total: number; remaining: number };

export function generationProgress(items: DatasetItem[]): GenerationProgress {
  const done = items.filter((item) => item.status === "generated").length;
  const failed = items.filter((item) => item.status === "failed").length;
  return { done, failed, total: items.length, remaining: items.length - done - failed };
}

export type BandProgress = { band: PlanBand; done: number; failed: number; total: number };

/**
 * Progress per band of a composed plan, in the bands' order, for the Generating bar's
 * segments. Only images placed in a band count: the unedited reference photo belongs to
 * none, so it counts in the overall total alone. Null when nothing is banded (an axis
 * plan or an uploaded dataset), which keeps one undivided bar.
 */
export function bandProgress(entries: GalleryEntry[]): BandProgress[] | null {
  const groups = BAND_ORDER.map((band) => {
    const items = entries.filter((entry) => entry.slot?.band === band && entry.item).map((entry) => entry.item!);
    return { band, ...generationProgress(items) };
  })
    .filter((group) => group.total > 0)
    .map(({ band, done, failed, total }) => ({ band, done, failed, total }));
  return groups.length > 0 ? groups : null;
}

/**
 * The images an axis plan will hold, before the planner has written any: one per
 * combination of the chosen values, labelled the way the planner labels them, so the
 * gallery shows the count and the coverage while values are being picked.
 */
export function plannedFromAxes(axes: PlanAxis[]): PlanSlot[] {
  const combinations = axes
    .filter((axis) => axis.values.length > 0)
    .reduce<string[][]>((all, axis) => all.flatMap((combo) => axis.values.map((value) => [...combo, value])), [[]]);
  if (combinations.length === 1 && combinations[0].length === 0) return [];
  return combinations.map((combo, index) => ({
    slotId: `S${String(index + 1).padStart(2, "0")}`,
    label: combo.join(" · "),
    instruction: "",
    handEdited: false,
    skipped: false,
    skipReason: null,
    needsInstruction: false,
    skipOverride: null,
    operation: "edit",
    sourceReferenceId: null,
    sourceReferencePosition: null,
    changes: [],
    band: null,
    attributes: null,
    defaults: null,
    tuned: false,
  }));
}

/**
 * A tile's label for display. An axis plan labels each image "viewpoint: front · shot
 * distance: face"; the axis names repeat on every tile and push out the values that tell
 * the images apart, so only the values are shown ("Front · Face").
 */
export function displayLabel(label: string): string {
  return label
    .split(" · ")
    .map((part) => {
      const separator = part.indexOf(": ");
      if (separator < 0) return part;
      const value = part.slice(separator + 2);
      return value.charAt(0).toUpperCase() + value.slice(1);
    })
    .join(" · ");
}

/**
 * What still stops Review moving on to training, as the words the disabled Continue
 * shows, or null when nothing does (the Subject stage's `continueBlocker` pattern).
 * Checked in the order training checks them (dataset-zip.js): every image made, enough
 * of them, and a caption on each, so the first gap is the one named. Images the creator
 * stopped are named as stopped, unless some really failed. Images still being made here
 * are ones redone one by one, so they are counted on their own.
 */
export function reviewBlocker({
  loadFailed,
  counts,
  stopped,
}: {
  loadFailed: boolean;
  counts: ItemCounts;
  /** How many of `counts.failed` the creator stopped. */
  stopped: number;
}): string | null {
  if (loadFailed) return t("dataset.blocker_not_loaded");
  if (counts.failed > 0) return tCount(stopped === counts.failed ? "dataset.fix_stopped" : "dataset.fix_failed", counts.failed);
  if (counts.generating > 0) return tCount("dataset.regenerating", counts.generating);
  if (counts.generated < MIN_TRAINING_IMAGES) return t("dataset.too_few", { minimum: MIN_TRAINING_IMAGES });
  if (counts.missingCaption > 0) return tCount("dataset.caption_first", counts.missingCaption);
  return null;
}
