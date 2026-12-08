import { describe, expect, it } from "vitest";

import type { Plan, PlanSlot } from "@/services/workflows";

import {
  captionFor,
  figureFor,
  groupSlotsByBand,
  isComposedPlan,
  needsInstructions,
  plannedCount,
  tunedCount,
} from "./composition-model";

const slot = (overrides: Partial<PlanSlot> = {}): PlanSlot => ({
  slotId: "S01",
  label: "shot distance: face · viewpoint: front · expression: neutral",
  instruction: "",
  handEdited: false,
  skipped: false,
  skipReason: null,
  needsInstruction: true,
  skipOverride: null,
  operation: "edit",
  sourceReferenceId: null,
  sourceReferencePosition: null,
  changes: [],
  band: "close",
  attributes: { viewpoint: "front", expression: "neutral" },
  defaults: { viewpoint: "front", expression: "neutral" },
  tuned: false,
  ...overrides,
});

const plan = (overrides: Partial<Plan> = {}): Plan => ({
  id: "plan-1",
  plannerPrompt: null,
  plannerPromptDefault: null,
  workflowId: "wf-1",
  model: null,
  axes: [],
  imageCount: 1,
  slots: [slot()],
  recipe: { focus: 50 },
  generatedAt: null,
  createdAt: "2026-10-11T00:00:00.000Z",
  updatedAt: "2026-10-11T00:00:00.000Z",
  ...overrides,
});

describe("captionFor", () => {
  it("names what the band varies and leaves a neutral expression unsaid", () => {
    expect(captionFor(slot())).toBe("front");
    expect(captionFor(slot({ attributes: { viewpoint: "3/4 left", expression: "smile" } }))).toBe("3/4 left · smile");
    expect(
      captionFor(slot({ band: "bust", attributes: { viewpoint: "profile left", context: "indoor", expression: "neutral" } })),
    ).toBe("profile left · indoor");
    expect(
      captionFor(slot({ band: "body", attributes: { pose: "walking", viewpoint: "3/4 right", context: "studio" } })),
    ).toBe("walking · 3/4 right · studio");
  });

  it("falls back to the stored label for an axis slot", () => {
    expect(captionFor(slot({ band: null, attributes: null, label: "viewpoint: front" }))).toBe("viewpoint: front");
  });
});

describe("figureFor", () => {
  it("picks the body from the pose, the face from the expression, and mirrors right-facing views", () => {
    expect(figureFor("close", { viewpoint: "front", expression: "neutral" })).toMatchObject({
      body: "peep-effigy-Tee",
      face: "peep-face-Calm",
      mirrored: false,
    });
    expect(figureFor("body", { pose: "sitting", viewpoint: "3/4 right", context: "studio" })).toMatchObject({
      body: "peep-sitting-OneLegColorTee",
      mirrored: true,
    });
    expect(figureFor("bust", { viewpoint: "profile right", expression: "laugh" })).toMatchObject({
      face: "peep-face-BigSmile",
      mirrored: true,
    });
    // An unknown value draws the default part rather than nothing.
    expect(figureFor("body", { pose: "levitating" }).body).toBe("peep-standing-ShirtColorTee");
  });
});

describe("grouping and counts", () => {
  it("groups in band order and counts tuned and planned slots", () => {
    const slots = [
      slot({ slotId: "S03", band: "body", tuned: true }),
      slot({ slotId: "S01" }),
      slot({ slotId: "S02", band: "bust", skipped: true }),
    ];
    expect(groupSlotsByBand(slots).map((group) => [group.band, group.slots.map((s) => s.slotId)])).toEqual([
      ["close", ["S01"]],
      ["bust", ["S02"]],
      ["body", ["S03"]],
    ]);
    expect(tunedCount(slots)).toBe(1);
    expect(plannedCount(slots)).toBe(2);
  });
});

describe("needsInstructions", () => {
  it("is owed until the planner has run, and again for any slot the composition changed", () => {
    expect(needsInstructions(plan())).toBe(true);
    const written = plan({
      generatedAt: "2026-10-11T01:00:00.000Z",
      slots: [slot({ instruction: "Face the camera.", needsInstruction: false })],
    });
    expect(needsInstructions(written)).toBe(false);
    expect(needsInstructions({ ...written, slots: [...written.slots, slot({ slotId: "S02" })] })).toBe(true);
    // A skipped slot owes nothing.
    expect(needsInstructions({ ...written, slots: [...written.slots, slot({ slotId: "S02", skipped: true })] })).toBe(false);
  });
});

describe("isComposedPlan", () => {
  it("needs a recipe and a band on every slot", () => {
    expect(isComposedPlan(plan())).toBe(true);
    expect(isComposedPlan(plan({ recipe: null }))).toBe(false);
    expect(isComposedPlan(plan({ slots: [slot({ band: null })] }))).toBe(false);
    expect(isComposedPlan(null)).toBe(false);
  });
});
