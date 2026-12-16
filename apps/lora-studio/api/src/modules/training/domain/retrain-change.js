// Pure rules for training a LoRA again — no I/O (apps/lora-studio/api/CLAUDE.md "Domain").
//
// A retrain improves on the last version only when it changes the one thing the creator's
// thumbs-down points at. Each reason maps to one bounded change from the previous run's
// own parameters. The creator sees the change before the run starts, and the train call
// refuses a run that would repeat the last one exactly.

import { STEP_BUDGET, resolveSteps, withBudgetRepeats } from "./training-params.js";

/** The thumbs-down reasons Train turns into a next step (preview/domain/rating-reasons.js). */
export const RETRAIN_REASONS = ["likeness", "rigid", "quality", "angle"];

/** How far one retrain moves the step count. */
export const STEP_CHANGE = 0.2;

/**
 * How often weak likeness repeats the reference images: at least 3 times, and 2 more than
 * the last run, up to 7. A character's first run already repeats them 3 times
 * (dataset-zip.js `REFERENCE_REPEATS`), so its first likeness retrain raises them to 5.
 */
export const PHOTO_REPEATS = 3;
export const PHOTO_REPEATS_STEP = 2;
export const PHOTO_REPEATS_MAX = 7;

/**
 * Learning-rate bounds for every family. SDXL and Flux guides agree on 5e-5 to 5e-4, and
 * Krea trains as Flux does.
 */
export const LR_BOUNDS = { min: 5e-5, max: 5e-4 };

/** How far a learning-rate change moves the rate. */
const LR_RAISE = 1.5;
const LR_LOWER = 0.5;

/**
 * @typedef {{ epochs: number, repeats: number | null, batch_size: number, lr: number, save_every: number }} Params
 * @typedef {{ params: Params, itemCount: number, photoRepeats: number, photoCount?: number | null }} PreviousRun
 * @typedef {{
 *   reason: string,
 *   kind: "retrain" | "dataset" | "exhausted",
 *   params: Params,
 *   photoRepeats: number,
 *   steps: { from: number, to: number },
 *   lr: { from: number, to: number },
 *   capped: boolean,
 *   suggestsDatasetFix: boolean,
 * }} RetrainProposal
 */

/**
 * The one change a retrain makes for a reason, from the previous run's parameters.
 *
 * - `likeness` (underfit): 20% more steps, capped at the step budget's maximum, and the
 *   reference images repeated more often (`PHOTO_REPEATS`) when the LoRA has any. With
 *   neither left to add, the learning rate rises 1.5× instead.
 * - `rigid` (overfit): 20% fewer steps, held at the budget's minimum. At the minimum, the
 *   learning rate halves instead.
 * - `quality` (artefacts): the learning rate halves, and the creator is pointed at the
 *   dataset's drifted images. At the lowest rate, 20% fewer steps instead.
 * - `angle` (dataset gap): no retrain. Only new or fixed dataset images help.
 *
 * `kind` is "exhausted" when the rule has nothing left to change within its bounds.
 *
 * `photoCount` is how many reference images one repeat adds to the next run: each photo,
 * and its face crop for a character. The previous run's own count wins when it recorded
 * one.
 *
 * @param {{ reason: string, previous: PreviousRun, photoCount: number }} input
 * @returns {RetrainProposal}
 */
export function proposeRetrain({ reason, previous: given, photoCount }) {
  const previousImages = imagesOf(given.itemCount, given.photoCount ?? photoCount, given.photoRepeats);
  // The worker received resolved repeats; a run from before they were recorded did not.
  const previous = { ...given, params: withBudgetRepeats(given.params, previousImages) };
  const from = stepsOf(previous.params, previousImages);
  const same = {
    reason,
    params: previous.params,
    photoRepeats: previous.photoRepeats,
    steps: { from, to: from },
    lr: { from: previous.params.lr, to: previous.params.lr },
    capped: false,
    suggestsDatasetFix: false,
  };

  if (reason === "angle") return { ...same, kind: "dataset" };

  if (reason === "likeness") {
    const raised = Math.min(PHOTO_REPEATS_MAX, Math.max(PHOTO_REPEATS, previous.photoRepeats + PHOTO_REPEATS_STEP));
    const photoRepeats = photoCount > 0 ? Math.max(previous.photoRepeats, raised) : previous.photoRepeats;
    const ceiling = Math.max(STEP_BUDGET.max, from);
    const wanted = Math.round(from * (1 + STEP_CHANGE));
    const stepped = withSteps(previous, from, photoCount, photoRepeats, Math.min(wanted, ceiling), { max: ceiling });
    if (stepped.steps.to > from || photoRepeats !== previous.photoRepeats) {
      return { ...same, ...stepped, kind: "retrain", capped: wanted > ceiling };
    }
    return withLr(same, previous.params.lr * LR_RAISE);
  }

  if (reason === "rigid") {
    const floor = Math.min(STEP_BUDGET.min, from);
    const wanted = Math.round(from * (1 - STEP_CHANGE));
    const stepped = withSteps(previous, from, photoCount, previous.photoRepeats, Math.max(wanted, floor), { min: floor });
    if (stepped.steps.to < from) return { ...same, ...stepped, kind: "retrain", capped: wanted < floor };
    return withLr(same, previous.params.lr * LR_LOWER);
  }

  if (reason === "quality") {
    const lowered = withLr(same, previous.params.lr * LR_LOWER);
    if (lowered.kind === "retrain") return { ...lowered, suggestsDatasetFix: true };
    const floor = Math.min(STEP_BUDGET.min, from);
    const stepped = withSteps(previous, from, photoCount, previous.photoRepeats, Math.max(Math.round(from * (1 - STEP_CHANGE)), floor), { min: floor });
    if (stepped.steps.to < from) return { ...same, ...stepped, kind: "retrain", suggestsDatasetFix: true };
    return { ...same, kind: "exhausted", suggestsDatasetFix: true };
  }

  throw new RangeError(`No retrain rule for reason "${reason}".`);
}

/**
 * Whether a run would train exactly what the previous one did: the same parameters, the
 * same dataset and the same seed. An unknown seed is drawn fresh by the worker, so it
 * counts as different. A previous run recorded before datasets were fingerprinted counts
 * as the same dataset, so only a parameter or seed change lets it through.
 *
 * @param {{ params: object, datasetFingerprint: string | null, seed: number | null | undefined }} previous
 * @param {{ params: object, datasetFingerprint: string, seed: number | null | undefined }} next
 */
export function isSameTraining(previous, next) {
  if (!Number.isInteger(next.seed) || next.seed !== previous.seed) return false;
  if (previous.datasetFingerprint && previous.datasetFingerprint !== next.datasetFingerprint) return false;
  return canonical(previous.params) === canonical(next.params);
}

function canonical(params) {
  return JSON.stringify(Object.keys(params).sort().map((key) => [key, params[key]]));
}

function imagesOf(itemCount, photoCount, photoRepeats) {
  return itemCount + photoCount * photoRepeats;
}

function stepsOf(params, imageCount) {
  return resolveSteps({ imageCount, params }).totalSteps;
}

/**
 * Repeats chosen to land as near `target` steps as whole repeats allow, without crossing
 * the budget bound the change was held at.
 */
function withSteps(previous, from, photoCount, photoRepeats, target, bound) {
  const images = imagesOf(previous.itemCount, photoCount, photoRepeats);
  const { epochs, batch_size: batchSize } = previous.params;
  let repeats = Math.max(1, Math.round((target * batchSize) / (images * epochs)));
  const steps = (count) => stepsOf({ ...previous.params, repeats: count }, images);
  if (bound.max !== undefined) while (repeats > 1 && steps(repeats) > bound.max) repeats -= 1;
  if (bound.min !== undefined) while (steps(repeats) < bound.min) repeats += 1;
  return { params: { ...previous.params, repeats }, photoRepeats, steps: { from, to: steps(repeats) } };
}

function withLr(same, wanted) {
  const to = Math.min(LR_BOUNDS.max, Math.max(LR_BOUNDS.min, Number(wanted.toPrecision(3))));
  if (to === same.lr.from) return { ...same, kind: "exhausted" };
  return { ...same, kind: "retrain", params: { ...same.params, lr: to }, lr: { from: same.lr.from, to } };
}
