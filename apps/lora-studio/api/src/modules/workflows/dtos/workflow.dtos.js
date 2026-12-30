import { z } from "zod";

import { paginationQuerySchema } from "../../../shared/utils/pagination.js";
import { MAX_TEST_PROMPTS } from "../../training/domain/train-job.js";
import { FAMILIES } from "../../training/domain/training-params.js";
import { ATTRIBUTE_VALUES, DATASET_SIZES } from "../domain/composition.js";
import { CLOTHING_MODES, SOURCE_MODES, TRIGGER_WORD_PATTERN, WORKFLOW_STEPS, WORKFLOW_TYPES } from "../domain/workflow.js";

// `q` is the table's one global search box (design-guide.html → Tables & grids →
// Standard capabilities): it matches across every searchable column rather than
// naming a field, and behaves as a filter — so the response also reports the
// unfiltered total, which the footer keeps on screen ("… · filtered from 312").
export const listWorkflowsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
  // Home's All / In progress / Published filter; absent is All.
  status: z.enum(["in_progress", "published"]).optional(),
});

export const createWorkflowSchema = z
  .object({
    name: z.string().min(1),
    trigger_word: z.string().regex(TRIGGER_WORD_PATTERN).nullable().optional(),
    type: z.enum(WORKFLOW_TYPES),
    family: z.enum(FAMILIES).optional(),
    description: z.string().nullable().optional(),
    effort: z.enum(Object.keys(DATASET_SIZES)).optional(),
  })
  .strict();

// workflowsRepo.update() writes with COALESCE (a provided value replaces the column, an
// omitted key leaves it alone — apps/lora-studio/api/CLAUDE.md "Repo" pattern already
// established for this row in chunk A) — it has no way to write an explicit NULL, so
// none of these fields accept `null` here the way create's `description` does.
export const updateWorkflowSchema = z
  .object({
    name: z.string().min(1).optional(),
    trigger_word: z.string().regex(TRIGGER_WORD_PATTERN).optional(),
    type: z.enum(WORKFLOW_TYPES).optional(),
    family: z.enum(FAMILIES).optional(),
    current_step: z.enum(WORKFLOW_STEPS).optional(),
    description: z.string().min(1).optional(),
    source_mode: z.enum(SOURCE_MODES).optional(),
    clothing_mode: z.enum(CLOTHING_MODES).optional(),
    clothing_description: z.string().trim().min(1).max(300).optional(),
    // The weight the listing recommends, picked on Train. The column holds two decimals.
    recommended_weight: z.number().min(0).max(2).multipleOf(0.05).optional(),
    // Low, Standard or Max: the dataset size and the post-training test's render size.
    effort: z.enum(Object.keys(DATASET_SIZES)).optional(),
    // The post-training test's prompts, one to four. Null hands the test back to the defaults.
    test_prompts: z.array(z.string().trim().min(1).max(2000)).min(1).max(MAX_TEST_PROMPTS).nullable().optional(),
  })
  .strict();

/** Long enough for a few sentences of direction; the planner prompt carries it whole. */
export const PLAN_GUIDANCE_MAX_LENGTH = 500;

export const planWriteSchema = z
  .object({
    // The owner's steering for this write. Blank after trimming means none.
    guidance: z.string().trim().max(PLAN_GUIDANCE_MAX_LENGTH).optional(),
    // When true, slots marked hand_edited keep their text across regenerate.
    // Default false — "Regenerate instructions" replaces custom edits.
    preserve_hand_edited: z.boolean().optional(),
  })
  .strict();

const axisSchema = z.object({
  name: z.string().min(1),
  values: z.array(z.string().min(1)).min(1),
});

/**
 * A composed plan follows one fixed shot mix; its size follows the LoRA's effort, set on
 * the workflow. An empty recipe composes it. `focus` is the slider the mix replaced: still
 * accepted so an older client composes, and ignored. `reset_tuned` hands every hand-tuned
 * slot back to the mix. Both are character-only; the service says so
 * (update-plan-settings.js).
 */
const recipeSchema = z.object({ focus: z.number().int().min(0).max(100).optional() }).strict();

export const planSettingsPatchSchema = z
  .object({
    image_count: z.number().int().positive().max(50).optional(),
    axes: z.array(axisSchema).min(1).optional(),
    recipe: recipeSchema.optional(),
    reset_tuned: z.literal(true).optional(),
    // The LoRA's own planner instructions; null hands it back to the family default.
    planner_prompt: z.string().trim().min(1).max(8000).nullable().optional(),
  })
  .strict()
  .refine(
    (patch) =>
      patch.image_count !== undefined ||
      patch.axes !== undefined ||
      patch.recipe !== undefined ||
      patch.reset_tuned !== undefined ||
      patch.planner_prompt !== undefined,
    { message: "Provide image_count, axes, recipe, reset_tuned and/or planner_prompt." },
  );

/** The attributes a composed slot can be tuned to; which of them a band has is the domain's call. */
const slotAttributesSchema = z
  .object({
    viewpoint: z.enum(ATTRIBUTE_VALUES.viewpoint).optional(),
    context: z.enum(ATTRIBUTE_VALUES.context).optional(),
    pose: z.enum(ATTRIBUTE_VALUES.pose).optional(),
    expression: z.enum(ATTRIBUTE_VALUES.expression).optional(),
  })
  .strict()
  .refine((attributes) => Object.keys(attributes).length > 0, { message: "Set at least one attribute." });

/**
 * One change per request: the slot's text, the planner's skip verdict, its composed
 * attributes, or a reset to the attributes it was created with — never two at once, so
 * a request cannot say "skip this" and "here is its instruction" in the same breath.
 * `skipped: null` hands the slot back to the planner's judgement.
 */
export const planSlotPatchSchema = z
  .object({
    instruction: z.string().min(1).optional(),
    skipped: z.boolean().nullable().optional(),
    attributes: slotAttributesSchema.optional(),
    reset: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (body) =>
      [body.instruction, body.skipped, body.attributes, body.reset].filter((value) => value !== undefined)
        .length === 1,
    { message: "Send exactly one of instruction, skipped, attributes or reset." },
  );

/** Body for POST /trigger-words/generate — Start form fields, no workflow id yet. */
export const generateTriggerWordSchema = z
  .object({
    name: z.string().min(1),
    type: z.enum(WORKFLOW_TYPES),
    family: z.enum(FAMILIES).optional(),
    description: z.string().nullable().optional(),
  })
  .strict();

/** Body for POST /references/:id/refine. The length matches a dataset refinement. */
export const refineReferenceSchema = z
  .object({
    instruction: z.string().trim().min(1).max(500),
  })
  .strict();
