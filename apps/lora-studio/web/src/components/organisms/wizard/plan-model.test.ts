import { describe, expect, it } from "vitest";

import type { PlanSlot } from "@/services/workflows";

import {
  BUILTIN_AXES_CATALOG,
  catalogAxesForType,
  defaultAxesForType,
  estimateJobMinutes,
  groupSlotsByAxis,
  handEditedCount,
  initialAxesDraft,
  initialPlanStep,
  plannedImageCount,
  productImageCount,
  RECOMMENDED_DATASET_SIZE,
} from "./plan-model";

const slot = (slotId: string, label: string, handEdited = false): PlanSlot => ({
  slotId,
  label,
  instruction: `do ${slotId}`,
  handEdited,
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
});

describe("catalogAxesForType / defaultAxesForType", () => {
  it("preselects the three recommended axes for character", () => {
    const axes = defaultAxesForType("character");
    expect(axes.map((a) => a.name)).toEqual(["viewpoint", "shot distance", "context"]);
    // 3 viewpoints × 3 shot distances × 2 contexts, as the backend plans it
    expect(productImageCount(axes)).toBe(18);
    // Effort sizes the plan; axes that offer fewer combinations keep them all.
    expect(plannedImageCount(axes, "low")).toBe(12);
    expect(plannedImageCount(axes, "standard")).toBe(16);
    expect(plannedImageCount(axes, "max")).toBe(18);
    expect(plannedImageCount(axes, null)).toBe(18);
  });

  it("starts every type on a scene axis, within the recommended dataset size", () => {
    for (const type of [
      "character",
      "clothing",
      "expression",
      "pose",
      "camera_angle",
      "object",
      "location",
    ] as const) {
      // Every recommended axis is on, and every one of them varies.
      const axes = defaultAxesForType(type);
      expect(axes.length).toBe(catalogAxesForType(type).filter((axis) => axis.recommended).length);
      for (const axis of axes) expect(axis.values.length).toBeGreaterThanOrEqual(2);
      expect(productImageCount(axes)).toBeLessThanOrEqual(RECOMMENDED_DATASET_SIZE);
    }
  });

  it("narrows an axis to its starting values, not the whole menu", () => {
    const [viewpoint] = catalogAxesForType("character");
    const [selected] = defaultAxesForType("character");
    expect(viewpoint.values).toContain("high angle");
    expect(selected.values).not.toContain("high angle");
    expect(viewpoint.values).toEqual(expect.arrayContaining(selected.values));
  });

  it("exposes a 3–5 axis catalog per type", () => {
    for (const type of [
      "character",
      "clothing",
      "expression",
      "pose",
      "camera_angle",
      "object",
      "location",
    ] as const) {
      const catalog = catalogAxesForType(type);
      expect(catalog.length).toBeGreaterThanOrEqual(3);
      expect(catalog.length).toBeLessThanOrEqual(5);
      expect(catalog.filter((a) => a.recommended).length).toBeGreaterThanOrEqual(3);
      expect(catalog.filter((a) => a.recommended).length).toBeLessThanOrEqual(4);
    }
  });

  it("uses Settings overrides when a catalog is provided", () => {
    const override = {
      character: [
        { name: "viewpoint", values: ["front"], recommended: true },
        { name: "mood", values: ["calm", "wild"], recommended: true },
      ],
    };
    const axes = defaultAxesForType("character", override);
    expect(axes.map((a) => a.name)).toEqual(["viewpoint", "mood"]);
    expect(productImageCount(axes)).toBe(2);
  });
});

describe("productImageCount", () => {
  it("multiplies value counts", () => {
    expect(
      productImageCount([
        { name: "a", values: ["1", "2"] },
        { name: "b", values: ["x", "y", "z"] },
      ]),
    ).toBe(6);
  });

  it("is zero with no axes", () => {
    expect(productImageCount([])).toBe(0);
  });
});

describe("initialPlanStep / initialAxesDraft", () => {
  it("starts on axes with catalog defaults when empty", () => {
    expect(initialPlanStep(null)).toBe("axes");
    expect(initialAxesDraft(null, "character").map((a) => a.name)).toEqual([
      "viewpoint",
      "shot distance",
      "context",
    ]);
  });

  it("resumes on review when slots exist", () => {
    expect(
      initialPlanStep({
        axes: [{ name: "viewpoint", values: ["front"] }],
        slots: [slot("S01", "front")],
      }),
    ).toBe("review");
  });
});

describe("groupSlotsByAxis", () => {
  it("groups a two-axis plan by its leading axis value, keeping plan order", () => {
    const groups = groupSlotsByAxis([
      slot("S01", "Front · neutral"),
      slot("S02", "Front · smile"),
      slot("S03", "Three-quarter left · neutral"),
      slot("S04", "Three-quarter left · smile"),
    ]);

    expect(groups.map((group) => group.heading)).toEqual(["Front", "Three-quarter left"]);
    expect(groups[0].slots.map((entry) => entry.slotId)).toEqual(["S01", "S02"]);
    expect(groups[1].slots.map((entry) => entry.slotId)).toEqual(["S03", "S04"]);
  });

  it("keeps a single-axis plan as one unlabelled group", () => {
    const groups = groupSlotsByAxis([slot("S01", "Variation 1"), slot("S02", "Variation 2")]);
    expect(groups).toHaveLength(1);
    expect(groups[0].heading).toBeNull();
  });

  it("has nothing to group before a plan exists", () => {
    expect(groupSlotsByAxis([])).toEqual([]);
  });
});

describe("handEditedCount", () => {
  it("counts only the slots a regenerate would preserve", () => {
    expect(
      handEditedCount([
        slot("S01", "Front · neutral", true),
        slot("S02", "Front · smile"),
        slot("S03", "Front · serious", true),
      ]),
    ).toBe(2);
  });
});

describe("estimateJobMinutes", () => {
  it("scales with the job count and never rounds down to zero", () => {
    expect(estimateJobMinutes(30)).toBe(11);
    expect(estimateJobMinutes(1)).toBe(1);
  });
});

describe("RECOMMENDED_DATASET_SIZE", () => {
  it("is the soft quality target", () => {
    expect(RECOMMENDED_DATASET_SIZE).toBe(30);
  });
});

describe("the built-in axes catalogue", () => {
  const axisTypes = ["clothing", "expression", "pose", "camera_angle", "object", "location"] as const;

  it("opens every axis-planned type on 24 images", () => {
    for (const type of axisTypes) {
      expect(productImageCount(defaultAxesForType(type)), type).toBe(24);
    }
  });

  it("matches the backend's catalogue, which plans what this screen shows", async () => {
    // A variable path keeps TypeScript from resolving a plain JS module outside this app.
    const plannerPath = "../../../../../api/src/modules/workflows/domain/planner.js";
    const { AXES_CATALOG } = (await import(/* @vite-ignore */ plannerPath)) as {
      AXES_CATALOG: typeof BUILTIN_AXES_CATALOG;
    };
    expect(BUILTIN_AXES_CATALOG).toEqual(AXES_CATALOG);
  });
});
