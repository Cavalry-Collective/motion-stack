import { describe, expect, it } from "vitest";

import type { PreviewBatch } from "@/services/preview";

import { autoPick, checkpointLikeness, freeFix, matrixRows, ratedDownPrompts, unratedCount } from "./train-results-model";
import type { Choice } from "./train-results-model";

const EPOCHS = [2, 4, 6, 8, 10];

function trainingTest(ratings: PreviewBatch["ratings"] = []): PreviewBatch {
  const renders = [8, 10].flatMap((epoch) =>
    ["portrait", "night market"].flatMap((words) =>
      [0.6, 0.8, 1.0].map((weight) => ({ prompt: `ava, ${words}`, description: words, lora_weight: weight, epoch })),
    ),
  );
  return {
    id: "batch-1",
    workflowId: "wf-1",
    targetId: "target-1",
    request: { renders, run_id: "run-1", source: "training" },
    results: { renders: renders.map((render, index) => ({ pathname: `r${index}.png`, lora_weight: render.lora_weight, url: `/r${index}.png` })) },
    status: "succeeded",
    jobId: null,
    listed: [],
    ratings,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

/** A training test at every checkpoint, two prompts each, with a likeness score for every render. */
function scoredTest(score: (epoch: number, weight: number, prompt: number) => number | undefined): PreviewBatch {
  const renders = EPOCHS.flatMap((epoch) =>
    [0, 1].flatMap((prompt) => [0.6, 0.8, 1.0].map((weight) => ({ prompt: `ava, ${prompt}`, lora_weight: weight, epoch }))),
  );
  const likeness: Record<string, number> = {};
  renders.forEach((render, index) => {
    const value = score(render.epoch, render.lora_weight, Number(render.prompt.slice(-1)));
    if (value !== undefined) likeness[`r${index}.png`] = value;
  });
  return {
    ...trainingTest(),
    request: { renders, run_id: "run-1", source: "training" },
    results: { renders: renders.map((render, index) => ({ pathname: `r${index}.png`, lora_weight: render.lora_weight, url: "" })), likeness },
  };
}

/** Likeness that levels off at epoch 6 and is a little lower at lower weights. */
const plateau = (epoch: number, weight: number) => Math.round((Math.min(0.9, 0.6 + 0.05 * epoch) - (1 - weight) * 0.1) * 100) / 100;

describe("the auto-pick", () => {
  it("is the latest checkpoint at weight 0.8 while the checkpoints have no likeness scores", () => {
    expect(autoPick({ epochs: EPOCHS, chosenEpoch: null, chosenWeight: null })).toEqual({ epoch: 10, weight: 0.8, byCreator: false, byLikeness: false });
  });

  it("is the earliest checkpoint within 0.03 of the best likeness, at the lowest weight that keeps it", () => {
    const likeness = checkpointLikeness(scoredTest(plateau));
    expect(likeness.map(({ epoch, best }) => [epoch, best])).toEqual([
      [2, 0.7],
      [4, 0.8],
      [6, 0.9],
      [8, 0.9],
      [10, 0.9],
    ]);
    // Epoch 6 reaches 0.90; at 0.6 it scores 0.86, under the 0.87 floor, so 0.8 is the lowest that keeps it.
    expect(autoPick({ epochs: EPOCHS, likeness, chosenEpoch: null, chosenWeight: null })).toEqual({ epoch: 6, weight: 0.8, byCreator: false, byLikeness: true });
    // An earlier checkpoint just inside the margin wins over a later, slightly better one.
    const close = checkpointLikeness(scoredTest((epoch) => (epoch === 4 ? 0.85 : epoch === 10 ? 0.87 : 0.5)));
    expect(autoPick({ epochs: EPOCHS, likeness: close, chosenEpoch: null, chosenWeight: null })).toMatchObject({ epoch: 4, weight: 0.6 });
  });

  it("averages a checkpoint over its prompts, and leaves out a render with no score", () => {
    const likeness = checkpointLikeness(scoredTest((epoch, weight, prompt) => (prompt === 1 && epoch === 2 ? undefined : prompt === 0 ? 0.8 : 0.6)));
    expect(likeness[0].byWeight.get(1.0)).toBe(0.8);
    expect(likeness[1].byWeight.get(1.0)).toBeCloseTo(0.7);
  });

  it("falls back to the latest checkpoint at 0.8 when any checkpoint has no score", () => {
    const likeness = checkpointLikeness(scoredTest((epoch, weight) => (epoch === 8 ? undefined : plateau(epoch, weight))));
    expect(likeness.map(({ epoch }) => epoch)).toEqual([2, 4, 6, 10]);
    expect(autoPick({ epochs: EPOCHS, likeness, chosenEpoch: null, chosenWeight: null })).toMatchObject({ epoch: 10, weight: 0.8, byLikeness: false });
    expect(checkpointLikeness(trainingTest())).toEqual([]);
  });

  it("keeps the creator's checkpoint and weight, and reads the rule's own pick as the rule", () => {
    const likeness = checkpointLikeness(scoredTest(plateau));
    expect(autoPick({ epochs: EPOCHS, likeness, chosenEpoch: 10, chosenWeight: 1.0 })).toMatchObject({ epoch: 10, weight: 1.0, byCreator: true });
    expect(autoPick({ epochs: EPOCHS, likeness, chosenEpoch: 6, chosenWeight: 0.8 })).toMatchObject({ epoch: 6, weight: 0.8, byCreator: false });
    expect(autoPick({ epochs: EPOCHS, chosenEpoch: 6, chosenWeight: 1.0 })).toMatchObject({ epoch: 6, weight: 1.0, byCreator: true });
  });

  it("ignores a checkpoint or weight the version never saved", () => {
    expect(autoPick({ epochs: EPOCHS, chosenEpoch: 7, chosenWeight: 0.7 })).toEqual({ epoch: 10, weight: 0.8, byCreator: false, byLikeness: false });
  });
});

describe("the free fix for a thumbs-down", () => {
  const picked: Choice = { epoch: 6, weight: 0.8 };
  const none = () => false;

  it("tries a later checkpoint for weak likeness, then a higher weight", () => {
    expect(freeFix({ reason: "likeness", picked, epochs: EPOCHS, ratedDown: none })).toEqual({ epoch: 8, weight: 0.8 });
    expect(freeFix({ reason: "likeness", picked: { epoch: 10, weight: 0.8 }, epochs: EPOCHS, ratedDown: none })).toEqual({ epoch: 10, weight: 1.0 });
  });

  it("tries an earlier checkpoint for overfitting, then a lower weight", () => {
    expect(freeFix({ reason: "rigid", picked, epochs: EPOCHS, ratedDown: none })).toEqual({ epoch: 4, weight: 0.8 });
    expect(freeFix({ reason: "rigid", picked: { epoch: 2, weight: 0.8 }, epochs: EPOCHS, ratedDown: none })).toEqual({ epoch: 2, weight: 0.6 });
  });

  it("tries a lower weight for artifacts, then an earlier checkpoint", () => {
    expect(freeFix({ reason: "quality", picked, epochs: EPOCHS, ratedDown: none })).toEqual({ epoch: 6, weight: 0.6 });
    expect(freeFix({ reason: "quality", picked: { epoch: 6, weight: 0.6 }, epochs: EPOCHS, ratedDown: none })).toEqual({ epoch: 4, weight: 0.6 });
  });

  it("has none for a dataset gap", () => {
    expect(freeFix({ reason: "angle", picked, epochs: EPOCHS, ratedDown: none })).toBe(null);
  });

  it("skips what the creator already rated down, and has none once every option is", () => {
    const ratedDown = (at: Choice) => at.epoch === 8;
    expect(freeFix({ reason: "likeness", picked, epochs: EPOCHS, ratedDown })).toEqual({ epoch: 10, weight: 0.8 });
    expect(freeFix({ reason: "likeness", picked: { epoch: 10, weight: 1.0 }, epochs: EPOCHS, ratedDown: none })).toBe(null);
  });
});

describe("the results grid", () => {
  it("lays one checkpoint out as prompts by weights, captioned in the creator's words", () => {
    const rows = matrixRows(trainingTest(), 10);
    expect(rows.map((row) => row.words)).toEqual(["portrait", "night market"]);
    expect(rows[0].cells.map((cell) => [cell.weight, cell.render?.pathname])).toEqual([
      [0.6, "r6.png"],
      [0.8, "r7.png"],
      [1.0, "r8.png"],
    ]);
  });

  it("counts the picked checkpoint's renders with no thumb", () => {
    const rows = matrixRows(trainingTest(), 10);
    const ratings = [
      { pathname: "r6.png", rating: 1 as const, reason: null, feedback: null },
      { pathname: "r7.png", rating: null, reason: null, feedback: "a note alone is not a rating" },
      { pathname: "r0.png", rating: -1 as const, reason: null, feedback: null },
    ];
    expect(unratedCount(rows, ratings)).toEqual({ unrated: 5, total: 6 });
  });

  it("lists each prompt rated down once, in the test's order", () => {
    const batch = trainingTest([
      { pathname: "r10.png", rating: -1, reason: "likeness", feedback: null },
      { pathname: "r9.png", rating: -1, reason: null, feedback: null },
      { pathname: "r1.png", rating: 1, reason: null, feedback: null },
    ]);
    expect(ratedDownPrompts(batch, batch.ratings)).toEqual(["ava, night market"]);
  });
});
