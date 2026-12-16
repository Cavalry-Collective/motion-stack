import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { LR_BOUNDS, isSameTraining, proposeRetrain } from "../../../src/modules/training/domain/retrain-change.js";
import { FAMILY_DEFAULTS } from "../../../src/modules/training/domain/training-params.js";

/** A first run of 16 photos on the house recipe: 10 repeats, 1,600 steps. */
const firstRun = (overrides = {}) => ({
  params: { ...FAMILY_DEFAULTS.sdxl, repeats: 10, ...overrides.params },
  itemCount: overrides.itemCount ?? 16,
  photoRepeats: overrides.photoRepeats ?? 0,
});

describe("weak likeness (underfit) trains longer and repeats the reference images more", () => {
  test("20% more steps and the photo three times", () => {
    const proposal = proposeRetrain({ reason: "likeness", previous: firstRun(), photoCount: 1 });
    assert.equal(proposal.kind, "retrain");
    assert.equal(proposal.photoRepeats, 3);
    assert.deepEqual(proposal.steps, { from: 1600, to: 1900 });
    assert.equal(proposal.capped, false);
    assert.equal(proposal.lr.to, proposal.lr.from);
  });

  test("an uploaded dataset has no photo to repeat, so only the steps change", () => {
    const proposal = proposeRetrain({ reason: "likeness", previous: firstRun(), photoCount: 0 });
    assert.equal(proposal.photoRepeats, 0);
    assert.deepEqual(proposal.steps, { from: 1600, to: 1920 });
    assert.equal(proposal.params.repeats, 12);
  });

  test("the step budget's maximum holds, and the proposal says it was capped", () => {
    const proposal = proposeRetrain({ reason: "likeness", previous: firstRun({ itemCount: 22 }), photoCount: 0 });
    assert.deepEqual(proposal.steps, { from: 2200, to: 2420 });
    assert.equal(proposal.capped, true);
  });

  test("at the maximum with nothing left to add, the learning rate rises instead", () => {
    const proposal = proposeRetrain({ reason: "likeness", previous: firstRun({ itemCount: 25 }), photoCount: 0 });
    assert.equal(proposal.kind, "retrain");
    assert.equal(proposal.steps.to, proposal.steps.from);
    assert.deepEqual(proposal.lr, { from: 1e-4, to: 1.5e-4 });
  });

  test("reference images a first run already repeated three times are repeated five times", () => {
    const proposal = proposeRetrain({ reason: "likeness", previous: firstRun({ photoRepeats: 3 }), photoCount: 2 });
    assert.equal(proposal.kind, "retrain");
    assert.equal(proposal.photoRepeats, 5);
    assert.ok(proposal.steps.to > proposal.steps.from);
  });

  test("at seven repeats the reference images are not counted as a change again", () => {
    const proposal = proposeRetrain({
      reason: "likeness",
      previous: firstRun({ itemCount: 25, photoRepeats: 7 }),
      photoCount: 1,
    });
    assert.equal(proposal.photoRepeats, 7);
    assert.equal(proposal.lr.to, 1.5e-4);
  });

  test("the steps a run trained are counted from the reference images it recorded", () => {
    const proposal = proposeRetrain({
      reason: "likeness",
      previous: { ...firstRun({ photoRepeats: 3 }), photoCount: 1 },
      photoCount: 2,
    });
    assert.equal(proposal.steps.from, 1900);
  });

  test("with the rate at its ceiling as well, nothing is left to change", () => {
    const proposal = proposeRetrain({
      reason: "likeness",
      previous: firstRun({ itemCount: 25, params: { lr: LR_BOUNDS.max } }),
      photoCount: 0,
    });
    assert.equal(proposal.kind, "exhausted");
  });
});

describe("rigid, ignores the prompt (overfit) trains shorter", () => {
  test("20% fewer steps", () => {
    const proposal = proposeRetrain({ reason: "rigid", previous: firstRun({ itemCount: 25 }), photoCount: 1 });
    assert.equal(proposal.kind, "retrain");
    assert.deepEqual(proposal.steps, { from: 2500, to: 2000 });
    assert.equal(proposal.photoRepeats, 0);
  });

  test("the step budget's minimum holds, and at it the learning rate halves instead", () => {
    const proposal = proposeRetrain({ reason: "rigid", previous: firstRun(), photoCount: 0 });
    assert.equal(proposal.steps.to, proposal.steps.from);
    assert.deepEqual(proposal.lr, { from: 1e-4, to: 5e-5 });
  });

  test("a creator's photo repeated on the last run stays repeated", () => {
    const proposal = proposeRetrain({ reason: "rigid", previous: firstRun({ itemCount: 25, photoRepeats: 3 }), photoCount: 1 });
    assert.equal(proposal.photoRepeats, 3);
  });
});

describe("artifacts lower the learning rate and point at the dataset", () => {
  test("the learning rate halves", () => {
    const proposal = proposeRetrain({ reason: "quality", previous: firstRun(), photoCount: 1 });
    assert.equal(proposal.kind, "retrain");
    assert.deepEqual(proposal.lr, { from: 1e-4, to: 5e-5 });
    assert.equal(proposal.steps.to, proposal.steps.from);
    assert.equal(proposal.suggestsDatasetFix, true);
  });

  test("at the lowest rate, the steps drop instead", () => {
    const proposal = proposeRetrain({
      reason: "quality",
      previous: firstRun({ itemCount: 25, params: { lr: LR_BOUNDS.min } }),
      photoCount: 0,
    });
    assert.deepEqual(proposal.steps, { from: 2500, to: 2000 });
    assert.equal(proposal.lr.to, LR_BOUNDS.min);
  });
});

describe("fails at this angle (dataset gap) is a dataset fix, never a retrain", () => {
  test("no training change is proposed", () => {
    const proposal = proposeRetrain({ reason: "angle", previous: firstRun(), photoCount: 1 });
    assert.equal(proposal.kind, "dataset");
    assert.deepEqual(proposal.steps, { from: 1600, to: 1600 });
  });
});

describe("a run identical to the last one is recognised", () => {
  const previous = { params: { lr: 1e-4, repeats: 10 }, datasetFingerprint: "abc", seed: 42 };

  test("the same parameters, dataset and seed are the same training, in any key order", () => {
    assert.equal(isSameTraining(previous, { params: { repeats: 10, lr: 1e-4 }, datasetFingerprint: "abc", seed: 42 }), true);
  });

  test("any one change makes it a different run", () => {
    assert.equal(isSameTraining(previous, { ...previous, params: { lr: 5e-5, repeats: 10 } }), false);
    assert.equal(isSameTraining(previous, { ...previous, datasetFingerprint: "def" }), false);
    assert.equal(isSameTraining(previous, { ...previous, seed: 7 }), false);
  });

  test("a seed the worker will draw fresh is a different run", () => {
    assert.equal(isSameTraining(previous, { ...previous, seed: undefined }), false);
  });

  test("a last run with no recorded dataset is compared on its parameters and seed", () => {
    assert.equal(isSameTraining({ ...previous, datasetFingerprint: null }, { ...previous, datasetFingerprint: "new" }), true);
  });
});
