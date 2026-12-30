import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildPlannerPrompt,
  buildSlotSkeleton,
  chooseReferenceKey,
  catalogAxesForType,
  defaultAxesForType,
  DEFAULT_PLANNER_TYPE_GUIDANCE,
  EXPERIMENTAL_TYPES,
  normalizePlannerResponse,
  plannedImageCount,
  productImageCount,
  PLANNER_SCHEMA,
  RECOMMENDED_DATASET_SIZE,
} from "../../../src/modules/workflows/domain/planner.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Domain-ring unit tests: pure rules, no database, no HTTP, no Gemini.

test("character preselects viewpoint × shot distance × context", () => {
  const axes = defaultAxesForType("character");
  assert.equal(axes.length, 3);
  assert.deepEqual(
    axes.map((axis) => axis.name),
    ["viewpoint", "shot distance", "context"],
  );
  // 3 viewpoints × 3 shot distances × 2 contexts — face/upper-body-first: the back view
  // and full-body defaults were traded for identity fidelity (AXES_CATALOG comment).
  assert.equal(productImageCount(axes), 18);
  assert.ok(!axes[0].values.includes("back"), "a fresh plan never spends a slot on a faceless view");
  assert.ok(axes[1].values.includes("half-body"));

  const skeleton = buildSlotSkeleton({ axes });
  assert.equal(skeleton.length, 18);
  assert.equal(skeleton[0].slotId, "S01");
  assert.equal(skeleton[0].label, "viewpoint: front · shot distance: face · context: studio");
});

test("a fresh plan always varies the scene, not just the camera", () => {
  // The whole point of the third axis: a set shot entirely on one backdrop teaches the
  // trigger word the backdrop.
  for (const [type, sceneAxis] of [
    ["character", "context"],
    ["clothing", "setting"],
    // Expression folds the scene into each identity, so every face comes with its own.
    ["expression", "identity"],
    ["pose", "setting"],
    ["camera_angle", "setting"],
    ["object", "setting"],
    ["location", "time of day"],
  ]) {
    const axes = defaultAxesForType(type);
    assert.ok(axes.length >= 3 && axes.length <= 4, `${type} axis count`);
    const scene = axes.find((axis) => axis.name === sceneAxis);
    assert.ok(scene, `${type} opens with ${sceneAxis} among its axes`);
    assert.ok(scene.values.length >= 2, `${type} scene axis actually varies`);
  }
});

test("no type opens on more images than the recommended dataset size", () => {
  for (const type of [
    "character",
    "clothing",
    "expression",
    "pose",
    "camera_angle",
    "object",
    "location",
  ]) {
    const count = productImageCount(defaultAxesForType(type));
    assert.ok(count > 0 && count <= RECOMMENDED_DATASET_SIZE, `${type} opens on ${count} images`);
  }
});

test("each type has a 3–5 axis research catalog, and a fresh plan starts on every recommended axis", () => {
  for (const type of [
    "character",
    "clothing",
    "expression",
    "pose",
    "camera_angle",
    "object",
    "location",
  ]) {
    const catalog = catalogAxesForType(type);
    assert.ok(catalog.length >= 3 && catalog.length <= 5, `${type} catalog size`);
    const recommended = catalog.filter((a) => a.recommended).length;
    assert.ok(recommended >= 3 && recommended <= 4, `${type} recommended count`);
    assert.equal(defaultAxesForType(type).length, recommended);
  }
});

test("starting values are a subset of the full editable menu, never an invention", () => {
  for (const type of ["character", "clothing", "expression", "pose", "camera_angle", "object", "location"]) {
    for (const axis of catalogAxesForType(type)) {
      if (!axis.defaultValues) continue;
      assert.ok(axis.defaultValues.length > 0, `${type}/${axis.name} declares an empty default`);
      for (const value of axis.defaultValues) {
        assert.ok(axis.values.includes(value), `${type}/${axis.name}: "${value}" is not on the axis`);
      }
    }
  }
});

test("an axis with no declared starting values opens on all of them", () => {
  const axes = defaultAxesForType("character", {
    character: [{ name: "angle", values: ["front", "side"], recommended: true }],
  });
  assert.deepEqual(axes, [{ name: "angle", values: ["front", "side"] }]);
});

test("experimental types are still flagged for the UI", () => {
  assert.ok(EXPERIMENTAL_TYPES.includes("clothing"));
  assert.ok(!EXPERIMENTAL_TYPES.includes("character"));
});

test("effort sets an axis plan's size, as a balanced share of the combinations", () => {
  // 4 × 3 × 2 = 24 combinations.
  const axes = [
    { name: "subject", values: ["a", "b", "c", "d"] },
    { name: "setting", values: ["indoor", "street", "park"] },
    { name: "light", values: ["day", "night"] },
  ];
  assert.equal(productImageCount(axes), 24);
  assert.deepEqual(["low", "standard", "max"].map((effort) => plannedImageCount(axes, effort)), [12, 16, 24]);
  assert.equal(buildSlotSkeleton({ axes, effort: "max" }).length, 24);

  const low = buildSlotSkeleton({ axes, effort: "low" });
  assert.equal(low.length, 12);
  assert.deepEqual(low.map((slot) => slot.slotId), Array.from({ length: 12 }, (_, index) => `S${String(index + 1).padStart(2, "0")}`));
  // Every value appears, and as evenly as 12 allows: 3 each of 4 subjects, 4 each of 3 settings, 6 each of 2 lights.
  const uses = (axis, value) => low.filter((slot) => slot.label.includes(`${axis}: ${value}`)).length;
  assert.deepEqual(["a", "b", "c", "d"].map((value) => uses("subject", value)), [3, 3, 3, 3]);
  assert.deepEqual(["indoor", "street", "park"].map((value) => uses("setting", value)), [4, 4, 4]);
  assert.deepEqual(["day", "night"].map((value) => uses("light", value)), [6, 6]);
  // No combination twice, and the same axes always plan the same images.
  assert.equal(new Set(low.map((slot) => slot.label)).size, 12);
  assert.deepEqual(buildSlotSkeleton({ axes, effort: "low" }), low);

  // Axes that offer fewer than the effort keep every combination; with no effort, all of them.
  const few = [{ name: "angle", values: ["front", "left", "right"] }];
  assert.equal(plannedImageCount(few, "max"), 3);
  assert.equal(buildSlotSkeleton({ axes: few, effort: "max" }).length, 3);
  assert.equal(buildSlotSkeleton({ axes }).length, 24);
});

test("empty axes produce no slots", () => {
  assert.equal(buildSlotSkeleton({ axes: [] }).length, 0);
  assert.equal(productImageCount([]), 0);
});

test("the prompt lists every slot id and label, and folds in the owner's guidance", () => {
  const axes = defaultAxesForType("character");
  const skeleton = buildSlotSkeleton({ axes });
  const prompt = buildPlannerPrompt({
    workflow: { type: "character", name: "Mei", triggerWord: "me1char", description: null },
    axes,
    slotSkeleton: skeleton,
    guidance: "Make the expressions subtler.",
  });

  assert.match(prompt, /- S01 \(viewpoint: front · shot distance: face · context: studio\)/);
  assert.match(prompt, new RegExp(`- S0?${skeleton.length} \\(`));
  assert.match(prompt, /Make the expressions subtler\./);
  assert.match(prompt, /me1char/);
  assert.match(prompt, /generate edit instructions for Qwen Image Edit/);
  assert.match(prompt, /character identity is the learned concept/i);
  assert.match(prompt, /Do not change the expression unless the slot label names one/);
  assert.match(prompt, /Change\.\.\./);
});

test("each LoRA type injects its own preservation block into the shared shell", () => {
  const axes = [{ name: "viewpoint", values: ["front"] }];
  const skeleton = buildSlotSkeleton({ axes });
  const cases = [
    ["character", /character identity is the learned concept/i],
    ["clothing", /The garment is the learned concept/],
    ["expression", /The facial expression is the learned concept/],
    ["pose", /The body pose is the learned concept/],
    ["camera_angle", /The camera angle is the learned concept/],
    ["object", /The object is the learned concept/],
    ["location", /The location is the learned concept/],
  ];

  for (const [type, concept] of cases) {
    const prompt = buildPlannerPrompt({
      workflow: { type, name: "x", triggerWord: null, description: null },
      axes,
      slotSkeleton: skeleton,
    });
    assert.match(prompt, concept, `${type} concept`);
    assert.match(prompt, /Always preserve:/);
    assert.match(prompt, /generate edit instructions for Qwen Image Edit/);
    // Shared shell must not leave the type_guidance placeholder unexpanded.
    assert.doesNotMatch(prompt, /\{\{type_guidance\}\}/);
  }
});

test("settings can override a type's preservation block via planner_type_*", () => {
  const axes = [{ name: "viewpoint", values: ["front"] }];
  const skeleton = buildSlotSkeleton({ axes });
  const prompt = buildPlannerPrompt({
    workflow: { type: "clothing", name: "Coat", triggerWord: null, description: null },
    axes,
    slotSkeleton: skeleton,
    defaults: { planner_type_clothing: "CUSTOM CLOTHING RULES ONLY" },
  });
  assert.match(prompt, /CUSTOM CLOTHING RULES ONLY/);
  assert.doesNotMatch(prompt, /The garment is the learned concept/);
});

test("normalizing a well-formed response fills every slot", () => {
  const skeleton = [
    { slotId: "S01", label: "front · face" },
    { slotId: "S02", label: "front · bust" },
  ];
  const raw = {
    slots: [
      { slot_id: "S01", instruction: "face the camera straight on" },
      { slot_id: "S02", instruction: "frame as a bust shot" },
    ],
  };

  const slots = normalizePlannerResponse({ raw, skeleton });
  assert.deepEqual(slots, [
    {
      slot_id: "S01",
      label: "front · face",
      instruction: "face the camera straight on",
      hand_edited: false,
    },
    {
      slot_id: "S02",
      label: "front · bust",
      instruction: "frame as a bust shot",
      hand_edited: false,
    },
  ]);
});

test("hand-edited slots are replaced on a full regenerate by default", () => {
  const skeleton = [{ slotId: "S01", label: "front · face" }];
  const raw = { slots: [{ slot_id: "S01", instruction: "a fresh Gemini instruction" }] };
  const previousSlots = [
    { slot_id: "S01", instruction: "my hand-edited instruction", hand_edited: true },
  ];

  const slots = normalizePlannerResponse({ raw, skeleton, previousSlots });
  assert.equal(slots[0].instruction, "a fresh Gemini instruction");
  assert.equal(slots[0].hand_edited, false);
});

test("hand-edited slots survive only when preserveHandEdited is true", () => {
  const skeleton = [{ slotId: "S01", label: "front · face" }];
  const raw = { slots: [{ slot_id: "S01", instruction: "a fresh Gemini instruction" }] };
  const previousSlots = [
    { slot_id: "S01", instruction: "my hand-edited instruction", hand_edited: true },
  ];

  const slots = normalizePlannerResponse({
    raw,
    skeleton,
    previousSlots,
    preserveHandEdited: true,
  });
  assert.equal(slots[0].instruction, "my hand-edited instruction");
  assert.equal(slots[0].hand_edited, true);
});

test("a skipped slot keeps its row and its reason, and is not required to carry an instruction", () => {
  const skeleton = [
    { slotId: "S01", label: "viewpoint: front · expression: laugh" },
    { slotId: "S02", label: "viewpoint: back · expression: laugh" },
  ];
  const raw = {
    slots: [
      { slot_id: "S01", instruction: "Change the expression to a laugh.", operation: "edit" },
      { slot_id: "S02", skip: true, skip_reason: "A laugh is not visible from behind." },
    ],
  };

  const slots = normalizePlannerResponse({ raw, skeleton });

  assert.equal(slots.length, 2, "a pruned combination stays in the plan so the screen can show it");
  assert.equal(slots[1].skipped, true);
  assert.equal(slots[1].skip_reason, "A laugh is not visible from behind.");
  assert.equal(slots[1].instruction, "");
  assert.equal(slots[0].skipped, undefined, "an ordinary slot is untouched by pruning");
});

test("a skipped slot with no reason still prunes, so a terse planner cannot force a bad image", () => {
  const slots = normalizePlannerResponse({
    raw: { slots: [{ slot_id: "S01", skip: true }] },
    skeleton: [{ slotId: "S01", label: "viewpoint: back · expression: smile" }],
  });

  assert.equal(slots[0].skipped, true);
  assert.equal(slots[0].skip_reason, null);
});

test("a hand-edited slot survives pruning when it is being preserved", () => {
  const slots = normalizePlannerResponse({
    raw: { slots: [{ slot_id: "S01", skip: true, skip_reason: "nope" }] },
    skeleton: [{ slotId: "S01", label: "viewpoint: back · expression: smile" }],
    previousSlots: [{ slot_id: "S01", instruction: "mine", hand_edited: true }],
    preserveHandEdited: true,
  });

  assert.equal(slots[0].instruction, "mine", "an instruction the user wrote outranks the planner's prune");
  assert.equal(slots[0].skipped, undefined);
});

test("the prune rule reaches the model even when Settings replaced the whole template", () => {
  const prompt = buildPlannerPrompt({
    workflow: { type: "character", name: "x", triggerWord: "t", description: null },
    axes: [{ name: "viewpoint", values: ["front", "back"] }],
    slotSkeleton: [{ slotId: "S01", label: "viewpoint: front" }],
    template: "a totally custom prompt with no pruning guidance",
  });

  assert.match(prompt, /PRUNING\./);
  assert.match(prompt, /"skip": true/);
  // An axis plan gets no shot rule; a composed one does, under any template, and it
  // asks for every slot's background, close-ups included, and defines the new angles.
  assert.doesNotMatch(prompt, /SHOTS\./);
  const composed = buildPlannerPrompt({
    workflow: { type: "character", name: "x", triggerWord: "t", description: null },
    axes: [{ name: "viewpoint", values: ["over the shoulder"] }],
    slotSkeleton: [{ slotId: "S01", label: "shot distance: face · viewpoint: front · context: library · expression: neutral" }],
    template: "a totally custom prompt",
  });
  assert.match(composed, /SHOTS\./);
  assert.match(composed, /close-ups included/);
  assert.match(composed, /"over the shoulder"/);
});

test("a response missing the slots array is rejected as a bad gateway", () => {
  assert.throws(
    () =>
      normalizePlannerResponse({
        raw: { oops: true },
        skeleton: [{ slotId: "S01", label: "x" }],
      }),
    (error) =>
      error instanceof AppError &&
      error.statusCode === 502 &&
      error.code === "PLANNER_INVALID_RESPONSE",
  );
});

test("a slot the planner left unanswered is flagged, not thrown — one gap must not reject the plan", () => {
  const skeleton = [
    { slotId: "S01", label: "a" },
    { slotId: "S02", label: "b" },
  ];
  const raw = { slots: [{ slot_id: "S01", instruction: "ok" }] };

  const slots = normalizePlannerResponse({ raw, skeleton });

  assert.equal(slots[0].instruction, "ok");
  assert.ok(!slots[0].needs_instruction);
  assert.equal(slots[1].needs_instruction, true, "the missing one is marked for repair");
  assert.equal(slots[1].instruction, "");
});

test("an empty-string instruction is treated the same as a missing one", () => {
  const skeleton = [{ slotId: "S01", label: "a" }];
  const raw = { slots: [{ slot_id: "S01", instruction: "   " }] };

  assert.equal(normalizePlannerResponse({ raw, skeleton })[0].needs_instruction, true);
});

test("a reviewer's skip decision outranks the planner on both sides", () => {
  const skeleton = [
    { slotId: "S01", label: "back · laugh" },
    { slotId: "S02", label: "front · smile" },
  ];
  const raw = {
    slots: [
      { slot_id: "S01", skip: true, skip_reason: "planner says no" },
      { slot_id: "S02", instruction: "smile at the camera", operation: "edit" },
    ],
  };
  const previousSlots = [
    { slot_id: "S01", skip_override: "keep" },
    { slot_id: "S02", skip_override: "skip" },
  ];

  const slots = normalizePlannerResponse({ raw, skeleton, previousSlots });

  assert.ok(!slots[0].skipped, "the reviewer overruled the prune, so the slot stays");
  assert.equal(slots[0].needs_instruction, true, "and it now needs an instruction");
  assert.equal(slots[1].skipped, true, "a manual skip wins over a perfectly good instruction");
  assert.equal(slots[1].instruction, "");
  assert.equal(slots[1].skip_override, "skip", "the decision persists for the next regenerate");
});

test("the planner schema carries the fixture-lookup title", () => {
  assert.equal(PLANNER_SCHEMA.title, "PlannerSlots");
});

test("recommended dataset size is the soft quality target", () => {
  assert.equal(RECOMMENDED_DATASET_SIZE, 30);
});

test("reference selection prefers an exact high-confidence match and penalizes uncertainty", () => {
  const choice = chooseReferenceKey({
    label: "viewpoint: profile · expression: smile",
    references: [
      {
        reference_key: "R1",
        observations: [
          { axis: "viewpoint", value: "front", confidence: 0.99 },
          { axis: "expression", value: "smile", confidence: 0.99 },
        ],
      },
      {
        reference_key: "R2",
        observations: [
          { axis: "viewpoint", value: "profile", confidence: 0.99 },
          { axis: "expression", value: "smile", confidence: 0.95 },
        ],
      },
    ],
    preferredKey: "R1",
  });

  assert.equal(choice.key, "R2");
  assert.equal(choice.exact, true);
});

test("a reuse slot keeps no instruction, even when the planner writes one", () => {
  // Expand copies the reference for a reuse slot and never sends the text, so keeping it
  // would show the Plan screen an edit for a tile that is not going to be edited. The
  // fast planner writes them; the reasoning one leaves them null.
  const skeleton = [
    { slotId: "S01", label: "front · face" },
    { slotId: "S02", label: "front · bust" },
  ];
  const raw = {
    slots: [
      { slot_id: "S01", operation: "reuse", reference_key: "R1", instruction: "Keep identity, skin texture…" },
      { slot_id: "S02", operation: "edit", reference_key: "R1", instruction: "frame as a bust shot" },
    ],
  };

  const slots = normalizePlannerResponse({ raw, skeleton });

  assert.equal(slots[0].instruction, "");
  assert.equal(slots[0].operation, "reuse");
  assert.notEqual(slots[0].needs_instruction, true, "a reuse slot is complete without one");
  assert.equal(slots[1].instruction, "frame as a bust shot");
});

// The researched catalogue for the six axis-planned types.
const AXIS_TYPES = ["clothing", "expression", "pose", "camera_angle", "object", "location"];

test("every axis-planned type opens on a 24-image plan", () => {
  for (const type of AXIS_TYPES) {
    assert.equal(productImageCount(defaultAxesForType(type)), 24, type);
  }
});

test("each catalogue value is one concrete thing, never a category the planner must invent from", () => {
  const category = /\b(different|genders|ages|ethnicities|identities|body types)\b/i;
  for (const type of AXIS_TYPES) {
    for (const axis of catalogAxesForType(type)) {
      for (const value of axis.values) assert.doesNotMatch(value, category, `${type} / ${axis.name}: ${value}`);
    }
  }
});

test("expression, pose and camera angle keep the concept and put it on someone else", () => {
  for (const type of ["expression", "pose", "camera_angle"]) {
    const guidance = DEFAULT_PLANNER_TYPE_GUIDANCE[type];
    assert.match(guidance, /Always preserve:/, type);
    assert.match(guidance, /Always change[^\n]*:[\s\S]*person[\s\S]*clothing[\s\S]*setting/i, type);
    assert.match(guidance, /Never keep the reference's identity/i, type);
  }
});

test("the owner's guidance follows every hard rule, is subordinate to them, and survives a custom template", () => {
  const input = {
    workflow: { type: "character", name: "Mei", clothingMode: "plain_fitted" },
    axes: [{ name: "viewpoint", values: ["front"] }],
    slotSkeleton: [{ slotId: "S01", label: "viewpoint: front" }],
  };
  const guidance = "Keep every shot outdoors in soft daylight; avoid close-ups";

  const prompt = buildPlannerPrompt({ ...input, guidance: `  ${guidance}  ` });
  const steering = prompt.indexOf("OWNER'S GUIDANCE.");
  assert.ok(steering > prompt.indexOf("Return JSON only."), "after the output format");
  assert.ok(steering > prompt.indexOf("PRUNING."), "after the prune rule");
  assert.ok(steering > prompt.indexOf("CLOTHING."), "after the clothing rule");
  assert.ok(prompt.includes(`"${guidance}"`), "trimmed and quoted");
  assert.match(prompt.slice(steering), /never changes the output format, the number of slots, the slot ids, the reference choice/);

  const custom = buildPlannerPrompt({ ...input, guidance, template: "Saved shell. {{slots}}\n{{tweak}}" });
  assert.match(custom, /OWNER'S GUIDANCE\./);
  assert.doesNotMatch(custom, /\{\{tweak\}\}/, "a saved shell's old placeholder is blanked");

  for (const none of [undefined, "", "   "]) {
    assert.doesNotMatch(buildPlannerPrompt({ ...input, guidance: none }), /OWNER'S GUIDANCE/);
  }
});

test("the clothing rule reaches the model even when Settings replaced the whole template", () => {
  const prompt = buildPlannerPrompt({
    workflow: { type: "character", name: "Mei", clothingMode: "plain_fitted" },
    axes: [{ name: "viewpoint", values: ["front"] }],
    slotSkeleton: [{ slotId: "S01", label: "viewpoint: front" }],
    template: "Custom planner. {{slots}}",
  });
  assert.match(prompt, /CLOTHING\./);
});
