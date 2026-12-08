import { z } from "zod";

import { paginationQuerySchema } from "../../../shared/utils/pagination.js";
import { CAPTION_SCOPES, CAPTION_STYLES } from "../domain/captions.js";
import { EDIT_MODELS } from "../domain/qwen-edit-job.js";

export const listItemsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(["pending", "generating", "generated", "failed"]).optional(),
});

export const updateItemSchema = z
  .object({
    caption: z.string().nullable().optional(),
    tags: z.array(z.string()).optional(),
  })
  .strict()
  .refine((patch) => patch.caption !== undefined || patch.tags !== undefined, {
    message: "Provide caption and/or tags.",
  });

export const revertItemSchema = z.object({ version_id: z.string().uuid() }).strict();

export const runCaptionsSchema = z
  .object({
    style: z.enum(CAPTION_STYLES),
    scope: z.enum(CAPTION_SCOPES).default("all"),
    overwrite_edited: z.boolean().default(false),
  })
  .strict();

// Review's "advanced" drawer. Every constraint is the worker's own, restated here so a
// bad value is a 400 at the edge instead of an `invalid_input` after the job has been
// queued and a GPU has cold-started (apps/lora-studio/workers/CONTRACTS.md "`qwen-image-edit` → Input").
const advancedEditSchema = z
  .object({
    negative: z.string(),
    width: z.number().int().min(256).max(2048).multipleOf(16),
    height: z.number().int().min(256).max(2048).multipleOf(16),
    cfg: z.number().min(1).max(20),
    steps: z.number().int().min(1).max(100),
    seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    model: z.enum(EDIT_MODELS),
  })
  .partial()
  .strict();

export const regenerateItemSchema = z
  .object({
    instruction: z.string().min(1).optional(),
    // A correction to the image on screen ("cover the ears with hair"). It is sent as the
    // edit on its own and never replaces the planned instruction.
    refinement: z.string().trim().min(1).max(500).optional(),
    advanced: advancedEditSchema.optional(),
  })
  .strict()
  .refine((body) => !(body.instruction && body.refinement), {
    message: "Send an instruction or a refinement, not both.",
  });
