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

/** How close to the best likeness score a checkpoint may be and still be picked. */
export const LIKENESS_MARGIN = 0.03;

/** One checkpoint's likeness to the creator's photo: the mean over its prompts, per weight. */
export type CheckpointLikeness = { epoch: number; byWeight: Map<number, number>; best: number };

/**
 * Each checkpoint's likeness, oldest first, from the scores kept on the training test.
 * A render with no score (no face in it, or the judge did not answer) is left out of its
 * mean; a checkpoint with no scores at all is left out.
 */
export function checkpointLikeness(batch: PreviewBatch | null): CheckpointLikeness[] {
  const scores = batch?.results?.likeness;
  if (!batch || !scores) return [];
  const results = batch.results?.renders ?? [];
  const sums = new Map<number, Map<number, { total: number; count: number }>>();
  batch.request.renders.forEach((render, index) => {
    const score = scores[results[index]?.pathname ?? ""];
    if (!render.epoch || render.lora_weight === undefined || score === undefined) return;
    const byWeight = sums.get(render.epoch) ?? new Map();
    const sum = byWeight.get(render.lora_weight) ?? { total: 0, count: 0 };
    byWeight.set(render.lora_weight, { total: sum.total + score, count: sum.count + 1 });
    sums.set(render.epoch, byWeight);
  });
  return [...sums.entries()]
    .sort(([a], [b]) => a - b)
    .map(([epoch, byWeight]) => {
      const means = new Map([...byWeight].map(([weight, { total, count }]) => [weight, total / count]));
      return { epoch, byWeight: means, best: Math.max(...means.values()) };
    });
}

/**
 * The checkpoint and weight likeness picks: the earliest checkpoint within
 * `LIKENESS_MARGIN` of the best score, at the lowest weight that stays within it. An
 * earlier checkpoint copies the training images less, and a lower weight leaves more room
 * for the prompt. Null when any saved checkpoint has no score, since an unscored one might
 * be the best.
 */
export function likenessPick(epochs: readonly number[], likeness: readonly CheckpointLikeness[]): Choice | null {
  const byEpoch = new Map(likeness.map((checkpoint) => [checkpoint.epoch, checkpoint]));
  if (epochs.length === 0 || epochs.some((epoch) => !byEpoch.has(epoch))) return null;
  // Rounded to the scores' own two decimals, so 0.90 - 0.03 is 0.87 and not 0.8699….
  const floor = Math.round((Math.max(...likeness.map((checkpoint) => checkpoint.best)) - LIKENESS_MARGIN) * 100) / 100;
  const keeps = (score: number) => Math.round(score * 100) / 100 >= floor;
  const checkpoint = epochs.map((epoch) => byEpoch.get(epoch)!).find((each) => keeps(each.best))!;
  const weight = [...SWEEP_WEIGHTS].sort((a, b) => a - b).find((each) => keeps(checkpoint.byWeight.get(each) ?? -1))!;
  return { epoch: checkpoint.epoch, weight };
}

/**
 * The checkpoint and weight Publish ships. The creator's own choice wins. Otherwise the
 * pick is by likeness (`likenessPick`), and while any checkpoint has no likeness score it
 * is the latest checkpoint at weight 0.8.
 */
export function autoPick({
  epochs,
  likeness = [],
  chosenEpoch,
  chosenWeight,
}: {
  epochs: readonly number[];
  likeness?: readonly CheckpointLikeness[];
  chosenEpoch: number | null;
  chosenWeight: number | null;
}): Choice & { byCreator: boolean; byLikeness: boolean } {
  const scored = likenessPick(epochs, likeness);
  const rule = scored ?? { epoch: epochs.at(-1) ?? 0, weight: DEFAULT_WEIGHT };
  const epoch = chosenEpoch !== null && epochs.includes(chosenEpoch) ? chosenEpoch : rule.epoch;
  const weight = chosenWeight !== null && (SWEEP_WEIGHTS as readonly number[]).includes(chosenWeight) ? chosenWeight : rule.weight;
  // Judged by the result, so a creator who picks what the rule would have picked reads as the rule.
  return { epoch, weight, byCreator: epoch !== rule.epoch || weight !== rule.weight, byLikeness: scored !== null };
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
