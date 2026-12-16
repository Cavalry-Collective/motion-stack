import type { PreviewBatch, PreviewResultRender, RatingReason, RenderRating } from "@/services/preview";
import type { Run } from "@/services/training";

import { SWEEP_WEIGHTS } from "../wizard/preview-model";

/**
 * Train's results: the pure rules behind "How does it look?". Which version and checkpoint
 * are shown, which checkpoint and weight are picked, how the training test lays out as
 * prompts by weights, and which saved checkpoint or weight is a free fix for a
 * thumbs-down.
 */

/** The weight a LoRA is picked at until the creator chooses another. */
export const DEFAULT_WEIGHT = 0.8;

/** A finished training run: one version of the LoRA. */
export type LoraVersion = { runId: string; runNumber: number };

/** Finished runs of a target, newest first. */
export function versionsOf(runs: readonly Run[], targetId: string): LoraVersion[] {
  return runs
    .filter((run) => run.targetId === targetId && run.status === "succeeded")
    .sort((a, b) => b.runNumber - a.runNumber)
    .map((run) => ({ runId: run.id, runNumber: run.runNumber }));
}

/** The trainer's own test of a version: the batch it rendered at every saved checkpoint. */
export function trainingTestOf(batches: readonly PreviewBatch[], runId: string): PreviewBatch | null {
  return batches.find((batch) => batch.request.source === "training" && batch.request.run_id === runId) ?? null;
}

/** The checkpoints a training test was rendered at, oldest first. */
export function checkpointEpochs(batch: PreviewBatch | null): number[] {
  const epochs = (batch?.request.renders ?? []).flatMap((render) => (render.epoch ? [render.epoch] : []));
  return [...new Set(epochs)].sort((a, b) => a - b);
}

export type Choice = { epoch: number; weight: number };

/**
 * The checkpoint and weight Publish ships. The creator's own choice wins. Otherwise the
 * rule is the latest checkpoint at weight 0.8.
 *
 * This is the seam for likeness scoring: a scored pick replaces the fallback below, and
 * the creator's choice still wins over it.
 */
export function autoPick({
  epochs,
  chosenEpoch,
  chosenWeight,
}: {
  epochs: readonly number[];
  chosenEpoch: number | null;
  chosenWeight: number | null;
}): Choice & { byCreator: boolean } {
  const last = epochs.at(-1) ?? 0;
  const epoch = chosenEpoch !== null && epochs.includes(chosenEpoch) ? chosenEpoch : last;
  const weight = chosenWeight !== null && (SWEEP_WEIGHTS as readonly number[]).includes(chosenWeight) ? chosenWeight : DEFAULT_WEIGHT;
  // Judged by the result, so a creator who picks what the rule would have picked reads as the rule.
  return { epoch, weight, byCreator: epoch !== last || weight !== DEFAULT_WEIGHT };
}

export type MatrixCell = { weight: number; render: PreviewResultRender | null };

/** One test prompt at one checkpoint: the creator's words, the model's prompt, a render per weight. */
export type MatrixRow = { key: string; words: string; prompt: string; cells: MatrixCell[] };

/**
 * The training test at one checkpoint as prompts by weights. Results line up with the
 * request by position.
 */
export function matrixRows(batch: PreviewBatch | null, epoch: number): MatrixRow[] {
  if (!batch) return [];
  const results = batch.results?.renders ?? [];
  const rows = new Map<string, MatrixRow>();
  batch.request.renders.forEach((render, index) => {
    if (render.epoch !== epoch) return;
    let row = rows.get(render.prompt);
    if (!row) {
      row = {
        key: `${batch.id}:${epoch}:${rows.size}`,
        words: render.description ?? render.prompt,
        prompt: render.prompt,
        cells: SWEEP_WEIGHTS.map((weight) => ({ weight, render: null })),
      };
      rows.set(render.prompt, row);
    }
    const cell = row.cells.find((each) => each.weight === render.lora_weight);
    if (cell) cell.render = results[index] ?? null;
  });
  return [...rows.values()];
}

/** One prompt's render at a checkpoint and weight, if the test made one. */
export function renderAt(batch: PreviewBatch | null, prompt: string, at: Choice): PreviewResultRender | null {
  return matrixRows(batch, at.epoch).find((row) => row.prompt === prompt)?.cells.find((cell) => cell.weight === at.weight)?.render ?? null;
}

/** How many of the picked checkpoint's renders, across every weight, have no thumb yet. */
export function unratedCount(rows: readonly MatrixRow[], ratings: readonly RenderRating[]): { unrated: number; total: number } {
  const rated = new Set(ratings.filter((rating) => rating.rating !== null).map((rating) => rating.pathname));
  const renders = rows.flatMap((row) => row.cells.flatMap((cell) => (cell.render ? [cell.render.pathname] : [])));
  return { unrated: renders.filter((pathname) => !rated.has(pathname)).length, total: renders.length };
}

/**
 * A checkpoint or weight this version already saved that answers a thumbs-down, at no
 * cost. Weak likeness looks later, or stronger; overfitting looks earlier, or weaker;
 * artefacts look weaker, then earlier. A dataset gap has no free fix. A candidate the
 * creator already rated down for the same prompt is skipped.
 */
export function freeFix({
  reason,
  picked,
  epochs,
  ratedDown,
}: {
  reason: RatingReason;
  picked: Choice;
  epochs: readonly number[];
  ratedDown: (at: Choice) => boolean;
}): Choice | null {
  const later = epochs.filter((epoch) => epoch > picked.epoch).map((epoch) => ({ epoch, weight: picked.weight }));
  const earlier = epochs
    .filter((epoch) => epoch < picked.epoch)
    .reverse()
    .map((epoch) => ({ epoch, weight: picked.weight }));
  const stronger = SWEEP_WEIGHTS.filter((weight) => weight > picked.weight).map((weight) => ({ epoch: picked.epoch, weight }));
  const weaker = SWEEP_WEIGHTS.filter((weight) => weight < picked.weight)
    .reverse()
    .map((weight) => ({ epoch: picked.epoch, weight }));
  const order: Record<RatingReason, Choice[]> = {
    likeness: [...later, ...stronger],
    rigid: [...earlier, ...weaker],
    quality: [...weaker, ...earlier],
    angle: [],
  };
  return order[reason].find((candidate) => !ratedDown(candidate)) ?? null;
}

/** The prompts rated down on a version's training test, in the order the test lists them. */
export function ratedDownPrompts(batch: PreviewBatch | null, ratings: readonly RenderRating[]): string[] {
  if (!batch) return [];
  const down = new Set(ratings.filter((rating) => rating.rating === -1).map((rating) => rating.pathname));
  const results = batch.results?.renders ?? [];
  const prompts = batch.request.renders.flatMap((render, index) => (down.has(results[index]?.pathname ?? "") ? [render.prompt] : []));
  return [...new Set(prompts)];
}
