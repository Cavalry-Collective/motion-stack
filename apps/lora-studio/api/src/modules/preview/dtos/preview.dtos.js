import { z } from "zod";

import { paginationQuerySchema } from "../../../shared/utils/pagination.js";
import { MAX_RENDERS, SAMPLERS } from "../domain/preview-job.js";
import { RATING_REASONS } from "../domain/rating-reasons.js";

// Every constraint is the worker's own (apps/lora-studio/workers/CONTRACTS.md "`preview-render` →
// Input"), restated at the edge so a bad value is a 400 here rather than an
// `invalid_input` after a GPU has cold-started and loaded a checkpoint.
const renderSchema = z
  .object({
    prompt: z.string().min(1),
    negative: z.string().optional(),
    lora_weight: z.number().min(0).max(2).optional(),
    seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    cfg: z.number().min(0).max(20).optional(),
    steps: z.number().int().min(1).max(100).optional(),
    // Family-specific: the service rejects an sdxl sampler on a flux target, which is the
    // only place the target's family is known.
    sampler: z
      .enum([...new Set(Object.values(SAMPLERS).flat())])
      .optional(),
    width: z.number().int().min(256).max(2048).multipleOf(8).optional(),
    height: z.number().int().min(256).max(2048).multipleOf(8).optional(),
  })
  .strict();

/**
 * POST /workflows/:id/prompt-suggestions — an optional short idea such as "Night", or the
 * creator's own description of the image in plain words, which the model turns into a
 * prompt in the LoRA's style.
 */
export const promptSuggestionSchema = z
  .object({
    idea: z.string().trim().min(1).max(40).optional(),
    description: z.string().trim().min(1).max(500).optional(),
    // A reference photo, downscaled in the browser, whose pose, framing, setting and light
    // the prompt copies. Base64 without a data: prefix; 3 MB of base64 is ~2.2 MB of image.
    reference_image: z
      .object({
        data: z.string().min(1).max(3_000_000).regex(/^[A-Za-z0-9+/=]+$/),
        content_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
      })
      .strict()
      .optional(),
  })
  .strict();

export const createPreviewSchema = z
  .object({
    target_id: z.string().uuid(),
    // Which checkpoint to load the LoRA onto, when that is not the one it trained on.
    // A LoRA trained on a family's base model transfers to that family's fine-tunes, so
    // "train on the base, render on a fine-tune" is a normal way to work; absent, the
    // preview renders on the target's own checkpoint. The service rejects a checkpoint
    // from another family — that is the only ring that knows the target's.
    checkpoint_id: z.string().min(1).optional(),
    // The Preview tab composes its weight sweep and test grid client-side and sends them
    // as one batch, so the pipeline and the LoRA load once.
    renders: z.array(renderSchema).min(1).max(MAX_RENDERS),
    // What the creator asked for in their own words, kept so Review can show it in place
    // of the model's prompt.
    description: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

/** PUT /workflows/:id/previews/:batchId/listed: the batch's renders picked for the listing. */
export const setListedRendersSchema = z
  .object({ pathnames: z.array(z.string().min(1)).max(MAX_RENDERS) })
  .strict();

/**
 * PUT /workflows/:id/previews/:batchId/ratings: the creator's thumbs up (1) or down (-1)
 * on one render, why it is wrong, and an optional note. Null clears any of them; all null
 * clears the rating.
 */
export const rateRenderSchema = z
  .object({
    pathname: z.string().min(1),
    rating: z.union([z.literal(1), z.literal(-1)]).nullable(),
    // Replaced with the rest, so a request that leaves it out clears it.
    reason: z.enum(RATING_REASONS).nullable().default(null),
    feedback: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .transform((value) => (value === "" ? null : value)),
  })
  .strict();

export const listPreviewsQuerySchema = paginationQuerySchema.extend({
  target_id: z.string().uuid().optional(),
});

/** DELETE /workflows/:id/previews/:batchId/renders: the render's stored pathname, as the list returns it. */
export const deletePreviewRenderQuerySchema = z.object({ pathname: z.string().min(1) }).strict();
