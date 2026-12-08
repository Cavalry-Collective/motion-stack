import { describe, expect, it } from "vitest";

import {
  backendStepForSegment,
  isSegmentReachable,
  isSegmentReadOnly,
  resolveWizardSegment,
  segmentStatus,
  tabEntrySegment,
  subStepsFor,
  tabForSegment,
  tabIndex,
  tabStatus,
  wizardPath,
} from "./wizard-model";

describe("tabForSegment / tabIndex", () => {
  it("groups every Dataset sub-step under tab 2", () => {
    for (const segment of ["source", "references", "plan", "review", "upload", "captions"] as const) {
      expect(tabForSegment(segment)).toBe("dataset");
      expect(tabIndex(segment)).toBe(2);
    }
  });

  it("puts Targets alone under tab 3 (Train) — the Runs sub-step is retired", () => {
    expect(tabForSegment("targets")).toBe("train");
    expect(tabIndex("targets")).toBe(3);
  });

  it("places Start/Preview/Deliver at their own single-step tabs", () => {
    expect(tabIndex("start")).toBe(1);
    expect(tabIndex("preview")).toBe(4);
    expect(tabIndex("deliver")).toBe(5);
  });
});

describe("subStepsFor", () => {
  it("lists References → Generate dataset → Caption → Trigger for dataset_expand", () => {
    // Image review is step 4 inside Generate dataset, not its own rail entry.
    const expanded = ["references", "plan", "captions", "trigger"];
    expect(subStepsFor("dataset", "dataset_expand")).toEqual(expanded);
    expect(subStepsFor("dataset", null)).toEqual(expanded);
  });

  it("lists Upload → Captions → Trigger for upload_dataset", () => {
    expect(subStepsFor("dataset", "upload_dataset")).toEqual(["upload", "captions", "trigger"]);
  });

  it("lists Targets alone for the Train tab, regardless of source mode", () => {
    expect(subStepsFor("train", "dataset_expand")).toEqual(["targets"]);
    expect(subStepsFor("train", "upload_dataset")).toEqual(["targets"]);
  });

  it("answers with a list of one for the single-step tabs, never an empty list", () => {
    // Start has two: the LoRA's type, then the architecture it trains on.
    expect(subStepsFor("start", null)).toEqual(["start", "model"]);
    expect(subStepsFor("preview", null)).toEqual(["preview"]);
    expect(subStepsFor("deliver", null)).toEqual(["deliver"]);
  });
});

describe("backendStepForSegment", () => {
  it("passes every other segment straight through", () => {
    expect(backendStepForSegment("references")).toBe("references");
    expect(backendStepForSegment("deliver")).toBe("deliver");
  });
});

describe("resolveWizardSegment — the one step guard", () => {
  it("never redirects Start or the single-step tabs", () => {
    expect(resolveWizardSegment("start", { sourceMode: null })).toBe("start");
    expect(resolveWizardSegment("preview", { sourceMode: null })).toBe("preview");
    expect(resolveWizardSegment("deliver", { sourceMode: null })).toBe("deliver");
  });

  it("redirects Source to References (Source is no longer a product step)", () => {
    expect(resolveWizardSegment("source", { sourceMode: null })).toBe("references");
    expect(resolveWizardSegment("source", { sourceMode: "dataset_expand" })).toBe("references");
  });

  it("lands Dataset sub-steps on References when source_mode isn't set", () => {
    expect(resolveWizardSegment("references", { sourceMode: null })).toBe("references");
    expect(resolveWizardSegment("plan", { sourceMode: null })).toBe("references");
    expect(resolveWizardSegment("upload", { sourceMode: null })).toBe("references");
  });

  it("sends a dataset_expand-only sub-step to Upload when the mode is upload_dataset", () => {
    expect(resolveWizardSegment("references", { sourceMode: "upload_dataset" })).toBe("upload");
    expect(resolveWizardSegment("review", { sourceMode: "upload_dataset" })).toBe("upload");
  });

  it("sends an upload-only sub-step to References when the mode is dataset_expand", () => {
    expect(resolveWizardSegment("upload", { sourceMode: "dataset_expand" })).toBe("references");
  });

  it("lets Caption through on the expand path as its own step", () => {
    expect(resolveWizardSegment("captions", { sourceMode: "dataset_expand" })).toBe("captions");
    expect(resolveWizardSegment("captions", { sourceMode: "upload_dataset" })).toBe("captions");
  });

  it("passes a sub-step straight through once its prerequisite is satisfied", () => {
    expect(resolveWizardSegment("references", { sourceMode: "dataset_expand" })).toBe("references");
    expect(resolveWizardSegment("captions", { sourceMode: "upload_dataset" })).toBe("captions");
  });

  it("never redirects a Train sub-step (no source-mode prerequisite)", () => {
    expect(resolveWizardSegment("targets", { sourceMode: null })).toBe("targets");
  });
});

describe("progress along a workflow's own path", () => {
  const expand = (currentStep: string) => ({ currentStep, sourceMode: "dataset_expand" as const });
  const upload = (currentStep: string) => ({ currentStep, sourceMode: "upload_dataset" as const });

  it("rail path folds image review into Generate dataset", () => {
    expect(wizardPath("upload_dataset")).toEqual([
      "start",
      "model",
      "upload",
      "captions",
      "trigger",
      "targets",
      "preview",
      "deliver",
    ]);
    expect(wizardPath("dataset_expand")).toEqual([
      "start",
      "model",
      "references",
      "plan",
      "captions",
      "trigger",
      "targets",
      "preview",
      "deliver",
    ]);
  });

  it("calls everything before the reached step done, and everything after it locked", () => {
    const progress = expand("plan");
    expect(segmentStatus("references", progress)).toBe("done");
    expect(segmentStatus("plan", progress)).toBe("current");
    expect(segmentStatus("captions", progress)).toBe("locked");
    expect(segmentStatus("preview", progress)).toBe("locked");
  });

  it("keeps Generate dataset current while image review is open", () => {
    expect(segmentStatus("plan", expand("review"))).toBe("current");
    expect(segmentStatus("captions", expand("review"))).toBe("locked");
  });

  it("keeps a finished step done however far the workflow later gets", () => {
    expect(segmentStatus("start", expand("deliver"))).toBe("done");
    expect(segmentStatus("references", expand("deliver"))).toBe("done");
  });

  it("locks the other source mode's steps outright", () => {
    expect(segmentStatus("upload", expand("deliver"))).toBe("locked");
    expect(segmentStatus("plan", upload("deliver"))).toBe("locked");
  });

  it("treats a workflow left on the retired `runs` step as being on Targets", () => {
    expect(segmentStatus("targets", expand("runs"))).toBe("current");
  });

  it("reports a tab done only once every one of its steps is behind the workflow", () => {
    expect(tabStatus("dataset", expand("review"))).toBe("current");
    expect(tabStatus("dataset", expand("trigger"))).toBe("current");
    expect(tabStatus("dataset", expand("captions"))).toBe("current");
    expect(tabStatus("dataset", expand("targets"))).toBe("done");
    expect(tabStatus("train", expand("targets"))).toBe("current");
    expect(tabStatus("preview", expand("targets"))).toBe("locked");
  });

  it("lands a tab on the furthest step inside it, not that tab's first", () => {
    expect(tabEntrySegment("dataset", expand("review"))).toBe("review");
    expect(tabEntrySegment("dataset", expand("captions"))).toBe("captions");
    expect(tabEntrySegment("dataset", expand("trigger"))).toBe("trigger");
    expect(tabEntrySegment("dataset", expand("preview"))).toBe("trigger");
    expect(tabEntrySegment("train", expand("targets"))).toBe("targets");
  });

  it("falls back to a tab's first step while the workflow is still short of it", () => {
    expect(tabEntrySegment("preview", expand("source"))).toBe("preview");
    expect(tabEntrySegment("train", expand("source"))).toBe("targets");
  });

  it("opens exactly the steps up to the one reached", () => {
    expect(isSegmentReachable("trigger", expand("review"))).toBe(false);
    expect(isSegmentReachable("captions", expand("review"))).toBe(false);
    expect(isSegmentReachable("review", expand("review"))).toBe(true);
    expect(isSegmentReachable("start", expand("review"))).toBe(true);
    expect(isSegmentReachable("captions", expand("captions"))).toBe(true);
  });
});

describe("isSegmentReadOnly", () => {
  const expand = (currentStep: string) => ({ currentStep, sourceMode: "dataset_expand" as const });
  const upload = (currentStep: string) => ({ currentStep, sourceMode: "upload_dataset" as const });

  it("closes a step the workflow has moved past", () => {
    expect(isSegmentReadOnly("start", expand("captions"))).toBe(true);
    expect(isSegmentReadOnly("references", expand("captions"))).toBe(true);
    expect(isSegmentReadOnly("trigger", expand("targets"))).toBe(true);
  });

  it("leaves the step the workflow is on open", () => {
    expect(isSegmentReadOnly("captions", expand("captions"))).toBe(false);
    expect(isSegmentReadOnly("targets", expand("targets"))).toBe(false);
  });

  it("keeps Generate dataset editable however far the workflow has gone", () => {
    // The axes are worth changing whenever a different dataset is wanted, so plan and
    // the image review inside it never close.
    for (const step of ["captions", "trigger", "targets", "preview", "deliver"] as const) {
      expect(isSegmentReadOnly("plan", expand(step))).toBe(false);
      expect(isSegmentReadOnly("review", expand(step))).toBe(false);
    }
  });

  it("keeps captions editable, since every training run reads them fresh", () => {
    expect(isSegmentReadOnly("captions", expand("deliver"))).toBe(false);
  });

  it("closes a step that does not exist in this source mode at all", () => {
    expect(isSegmentReadOnly("plan", upload("captions"))).toBe(true);
    expect(isSegmentReadOnly("upload", expand("captions"))).toBe(true);
  });
});
