import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildStageLine,
  furthestStep,
  isStepReachable,
  stepsForSourceMode,
  tabIndex,
  TOTAL_TABS,
} from "../../../src/modules/workflows/domain/workflow.js";

test("every dataset sub-step maps to tab 2 of 5", () => {
  for (const step of ["source", "references", "plan", "review", "upload", "captions"]) {
    assert.equal(tabIndex(step), 2, step);
  }
  assert.equal(TOTAL_TABS, 5);
});

test("start, targets, preview and deliver map to their own tabs", () => {
  assert.equal(tabIndex("start"), 1);
  assert.equal(tabIndex("targets"), 3);
  assert.equal(tabIndex("preview"), 4);
  assert.equal(tabIndex("deliver"), 5);
});

test("the stage line falls back to the tab and step label with no detail", () => {
  assert.equal(buildStageLine({ currentStep: "targets" }), "Train · Targets");
  assert.equal(buildStageLine({ currentStep: "start" }), "Start · Start");
});

test("a supplied detail replaces the step label", () => {
  assert.equal(
    buildStageLine({ currentStep: "captions", detail: "39 of 42 captioned" }),
    "Dataset · 39 of 42 captioned",
  );
});

test("a workflow's path holds only its own source mode's steps", () => {
  // `model` (which architecture to train) sits between Start and any dataset work — the
  // captions are written in that architecture's form (specs/005-choose-training-family).
  assert.deepEqual(stepsForSourceMode("upload_dataset"), [
    "start", "model", "upload", "captions", "trigger", "targets", "preview", "deliver",
  ]);
  assert.deepEqual(stepsForSourceMode("dataset_expand"), [
    "start", "model", "references", "plan", "review", "captions", "trigger", "targets", "preview", "deliver",
  ]);
  // Nothing chosen yet — the longer path, so no step is called unreachable too early.
  assert.deepEqual(stepsForSourceMode(null), stepsForSourceMode("dataset_expand"));
});

test("furthestStep advances on a forward move", () => {
  assert.equal(
    furthestStep({ currentStep: "references", requestedStep: "plan", sourceMode: "dataset_expand" }),
    "plan",
  );
});

test("furthestStep refuses to rewind — Next on a revisited earlier step keeps the progress", () => {
  assert.equal(
    furthestStep({ currentStep: "captions", requestedStep: "references", sourceMode: "dataset_expand" }),
    "captions",
  );
  assert.equal(
    furthestStep({ currentStep: "deliver", requestedStep: "start", sourceMode: "upload_dataset" }),
    "deliver",
  );
});

test("furthestStep ignores a step from the other source mode's path", () => {
  assert.equal(
    furthestStep({ currentStep: "upload", requestedStep: "plan", sourceMode: "upload_dataset" }),
    "upload",
  );
});

test("furthestStep treats a workflow with no recorded step as being at the start", () => {
  assert.equal(
    furthestStep({ currentStep: null, requestedStep: "references", sourceMode: null }),
    "references",
  );
});

test("every step up to the furthest reached is open, and nothing past it", () => {
  const reached = { currentStep: "review", sourceMode: "dataset_expand" };
  for (const step of ["start", "references", "plan", "review"]) {
    assert.equal(isStepReachable({ step, ...reached }), true, step);
  }
  for (const step of ["captions", "trigger", "targets", "runs", "preview", "deliver"]) {
    assert.equal(isStepReachable({ step, ...reached }), false, step);
  }
});

test("a step belonging to the other source mode is never reachable", () => {
  assert.equal(
    isStepReachable({ step: "upload", currentStep: "review", sourceMode: "dataset_expand" }),
    false,
  );
});
