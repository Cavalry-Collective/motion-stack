import { describe, expect, it } from "vitest";

import { WIZARD_SEGMENTS, routes } from "@/lib/routes";
import type { Plan } from "@/services/workflows";

import {
  derivePhase,
  furthestReachableStage,
  isStageReachable,
  resolveStageSegment,
  stageEntrySegment,
  stageForSegment,
  stageForStep,
  stageSegments,
  stageStatus,
  stagesDone,
} from "./stage-model";

const expand = (currentStep: string) => ({ currentStep, sourceMode: "dataset_expand" as const });
const upload = (currentStep: string) => ({ currentStep, sourceMode: "upload_dataset" as const });

describe("stage of each step", () => {
  it("files every wizard step under one of the five stages", () => {
    const stages = WIZARD_SEGMENTS.map(stageForSegment);
    expect(new Set(stages)).toEqual(new Set(["subject", "dataset", "train", "test", "publish"]));
  });

  it.each([
    ["start", "subject"],
    ["model", "subject"],
    ["references", "subject"],
    ["upload", "subject"],
    ["plan", "dataset"],
    ["review", "dataset"],
    ["captions", "dataset"],
    ["trigger", "dataset"],
    ["targets", "train"],
    ["preview", "test"],
    ["deliver", "publish"],
  ])("puts %s under %s", (step, stage) => {
    expect(stageForStep(step)).toBe(stage);
  });

  it("maps the retired runs step to train and an unknown step to subject", () => {
    expect(stageForStep("runs")).toBe("train");
    expect(stageForStep("nonsense")).toBe("subject");
  });

  it("lists a stage's steps in the order this source reaches them", () => {
    expect(stageSegments("subject", "dataset_expand")).toEqual(["start", "model", "references"]);
    expect(stageSegments("subject", "upload_dataset")).toEqual(["start", "model", "upload"]);
    expect(stageSegments("dataset", "dataset_expand")).toEqual(["plan", "review", "captions", "trigger"]);
    expect(stageSegments("dataset", "upload_dataset")).toEqual(["captions", "trigger"]);
  });
});

describe("reachability and status", () => {
  it("opens every stage up to the one the LoRA has reached, and no further", () => {
    const progress = expand("review");
    expect(furthestReachableStage(progress)).toBe("dataset");
    expect(isStageReachable("subject", progress)).toBe(true);
    expect(isStageReachable("dataset", progress)).toBe(true);
    expect(isStageReachable("train", progress)).toBe(false);
    expect(isStageReachable("publish", progress)).toBe(false);
  });

  it("marks earlier stages done, the reached one current and later ones locked", () => {
    const progress = expand("targets");
    expect(stageStatus("subject", progress)).toBe("done");
    expect(stageStatus("dataset", progress)).toBe("done");
    expect(stageStatus("train", progress)).toBe("current");
    expect(stageStatus("test", progress)).toBe("locked");
    expect(stageStatus("publish", progress)).toBe("locked");
    expect(stagesDone(progress)).toBe(2);
  });

  it("marks Train done once a run succeeded and Publish done once any site has the link", () => {
    expect(stageStatus("train", { ...expand("targets"), trained: true })).toBe("done");
    expect(stageStatus("test", expand("preview"))).toBe("current");
    const published = { ...expand("deliver"), trained: true, publishedOn: ["civitai"] };
    expect(stageStatus("publish", expand("deliver"))).toBe("current");
    expect(stageStatus("publish", published)).toBe("done");
    expect(stagesDone(published)).toBe(5);
  });

  it("treats the legacy source step as references", () => {
    expect(furthestReachableStage(expand("source"))).toBe("subject");
  });
});

describe("which step a stage shows", () => {
  it("opens on the furthest step reached inside the stage", () => {
    expect(stageEntrySegment("dataset", expand("captions"))).toBe("captions");
    expect(stageEntrySegment("subject", expand("captions"))).toBe("references");
    expect(stageEntrySegment("train", upload("deliver"))).toBe("targets");
    expect(stageEntrySegment("test", upload("deliver"))).toBe("preview");
  });

  it("opens an unreached stage on its first step", () => {
    expect(stageEntrySegment("train", expand("plan"))).toBe("targets");
  });

  it("honours a requested step that belongs to the stage and has been reached", () => {
    expect(resolveStageSegment("subject", "model", expand("plan"))).toBe("model");
  });

  it("falls back to the entry step for a step from another stage, an unreached step or junk", () => {
    expect(resolveStageSegment("subject", "plan", expand("plan"))).toBe("references");
    expect(resolveStageSegment("dataset", "captions", expand("plan"))).toBe("plan");
    expect(resolveStageSegment("dataset", "upload", expand("captions"))).toBe("captions");
    expect(resolveStageSegment("dataset", "x", expand("review"))).toBe("review");
    expect(resolveStageSegment("dataset", null, expand("review"))).toBe("review");
  });
});

describe("legacy step addresses", () => {
  it("redirect into the stage with the step carried in ?step=", () => {
    expect(routes.studioStage("wf 1", stageForSegment("captions"), { step: "captions" })).toBe(
      "/w/wf%201/dataset?step=captions",
    );
    expect(routes.studioStage("wf-1", "train")).toBe("/w/wf-1/train");
  });
});

describe("dataset phase", () => {
  const slot = (instruction: string, skipped = false) =>
    ({ instruction, skipped }) as Plan["slots"][number];
  const plan = (slots: Plan["slots"]) => ({ slots }) as Plan;
  const none = { total: 0, captioned: 0, byStatus: {} };

  it("is compose while no slot has an instruction", () => {
    expect(
      derivePhase({ sourceMode: "dataset_expand", plan: plan([slot("")]), itemSummary: none, generating: false }),
    ).toBe("compose");
    expect(derivePhase({ sourceMode: "dataset_expand", plan: null, itemSummary: none, generating: false })).toBe(
      "compose",
    );
  });

  it("is instructions once a kept slot has one, ignoring skipped slots", () => {
    expect(
      derivePhase({
        sourceMode: "dataset_expand",
        plan: plan([slot("turn left", true)]),
        itemSummary: none,
        generating: false,
      }),
    ).toBe("compose");
    expect(
      derivePhase({ sourceMode: "dataset_expand", plan: plan([slot("turn left")]), itemSummary: none, generating: false }),
    ).toBe("instructions");
  });

  it("is generating while a batch runs, and review once items exist", () => {
    const some = { total: 3, captioned: 0, byStatus: { generated: 3 } };
    expect(derivePhase({ sourceMode: "dataset_expand", plan: null, itemSummary: some, generating: true })).toBe(
      "generating",
    );
    expect(derivePhase({ sourceMode: "dataset_expand", plan: null, itemSummary: some, generating: false })).toBe(
      "review",
    );
  });

  it("is always review for an uploaded dataset", () => {
    expect(derivePhase({ sourceMode: "upload_dataset", plan: null, itemSummary: none, generating: false })).toBe(
      "review",
    );
  });
});
