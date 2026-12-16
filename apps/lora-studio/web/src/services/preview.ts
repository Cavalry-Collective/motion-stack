import { z } from "zod";

import { toBrowserFileUrl } from "./file-url";
import { apiRequest } from "./http";
import type { Family } from "./training";

/**
 * Mirrors the backend's preview route group (apps/lora-studio/api/src/modules/preview) — the
 * Preview screen's weight-sweep and test-grid batches.
 */

export const MAX_RENDERS = 12;

/** Mirrors preview-job.js SAMPLERS — sdxl's five, flux/krea flowmatch. */
export const SAMPLERS: Record<Family, readonly string[]> = {
  sdxl: ["euler", "euler_a", "dpmpp_2m", "dpmpp_2m_karras", "ddim"],
  flux: ["flowmatch"],
  krea: ["flowmatch"],
};

export type PreviewRenderRequest = {
  prompt: string;
  negative?: string;
  lora_weight?: number;
  seed?: number;
  cfg?: number;
  steps?: number;
  sampler?: string;
  width?: number;
  height?: number;
};

const requestRenderSchema = z
  .object({
    prompt: z.string(),
    negative: z.string().optional(),
    lora_weight: z.number().optional(),
    seed: z.number().optional(),
    cfg: z.number().optional(),
    steps: z.number().optional(),
    sampler: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    // The checkpoint a training-test render was made with, by epoch.
    epoch: z.number().int().optional(),
    // The creator's plain words a training-test prompt was written from.
    description: z.string().optional(),
  })
  .passthrough();

const resultRenderSchema = z.object({
  pathname: z.string(),
  seed: z.union([z.number(), z.string()]).nullable().optional(),
  lora_weight: z.number().nullable().optional(),
  epoch: z.number().int().optional(),
  url: z.string().transform(toBrowserFileUrl),
});

export type PreviewResultRender = z.infer<typeof resultRenderSchema>;

/** `results` is null until the job lands, `{error}` on failure, or the worker's echo
 * otherwise (handle-runpod-webhook.js `applyPreviewFailure` / the plain success path). */
const resultsSchema = z
  .object({
    renders: z.array(resultRenderSchema).optional(),
    timings: z.record(z.string(), z.number()).optional(),
    error: z.string().optional(),
    // A training test's likeness to the creator's photo, 0 to 1, by render pathname
    // (api preview/service/score-training-test.js). A render with no score is absent.
    likeness: z.record(z.string(), z.number()).optional().catch(undefined),
  })
  .passthrough()
  .nullable();

export const PREVIEW_BATCH_STATUSES = ["queued", "running", "succeeded", "failed", "terminated"] as const;

export type PreviewBatchStatus = (typeof PREVIEW_BATCH_STATUSES)[number];

/** Why a render got a thumbs-down (api preview/domain/rating-reasons.js); Train offers these four. */
export const RATING_REASONS = ["likeness", "rigid", "quality", "angle"] as const;

export type RatingReason = (typeof RATING_REASONS)[number];

const renderRatingSchema = z.object({
  pathname: z.string(),
  rating: z.union([z.literal(1), z.literal(-1)]).nullable(),
  // Older reasons the API still stores read as none, since Train offers only these four.
  reason: z.enum(RATING_REASONS).nullable().catch(null).default(null),
  feedback: z.string().nullable(),
});

export type RenderRating = z.infer<typeof renderRatingSchema>;

const previewBatchSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  targetId: z.string(),
  request: z.object({
    renders: z.array(requestRenderSchema),
    run_id: z.string().optional(),
    // "training" for the trainer's own test; absent for an own render made on Train.
    source: z.string().optional(),
    // What the creator asked for in their own words.
    description: z.string().optional(),
    // An earlier checkpoint an own render on Train used; absent means the run's last.
    epoch: z.number().int().optional(),
  }),
  results: resultsSchema,
  status: z.enum(PREVIEW_BATCH_STATUSES),
  jobId: z.string().nullable(),
  // Pathnames of the renders picked for the listing. Defaulted, since the apps deploy apart.
  listed: z.array(z.string()).default([]),
  /** The creator's thumbs and notes on single renders; a render with neither is absent. */
  ratings: z.array(renderRatingSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type PreviewBatch = z.infer<typeof previewBatchSchema>;

const previewListSchema = z.object({
  data: z.array(previewBatchSchema),
  page: z.number().int(),
  recordsPerPage: z.number().int(),
  totalRecords: z.number().int(),
});

/**
 * POST /workflows/:id/previews — one job for the whole batch (weight sweep + test
 * grid composed together client-side, ./preview-model.ts `composeBatch`). 409s with
 * `NO_TRAINED_LORA` when the target has no successful run yet.
 */
export function createPreview(
  workflowId: string,
  body: { target_id: string; renders: PreviewRenderRequest[]; description?: string },
): Promise<PreviewBatch> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/previews`, {
    method: "POST",
    body,
    schema: previewBatchSchema,
  });
}

/** Newest batch first (preview-batches.repo.js `listByWorkflow`). */
export function listPreviews(
  workflowId: string,
  options: { targetId?: string; signal?: AbortSignal } = {},
): Promise<PreviewBatch[]> {
  const query = new URLSearchParams({ recordsPerPage: "200" });
  if (options.targetId) query.set("target_id", options.targetId);

  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/previews?${query}`, {
    schema: previewListSchema,
    signal: options.signal,
  }).then((list) => list.data);
}

/**
 * DELETE /workflows/:id/previews/:batchId — the whole batch. 409s with
 * `PREVIEW_BATCH_RUNNING` while its job is queued or running.
 */
export function deletePreviewBatch(workflowId: string, batchId: string): Promise<void> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/previews/${encodeURIComponent(batchId)}`,
    { method: "DELETE" },
  );
}

/**
 * DELETE /workflows/:id/previews/:batchId/renders?pathname= — one finished render, named
 * by its stored pathname. The backend deletes the batch with its last render.
 */
export function deletePreviewRender(workflowId: string, batchId: string, pathname: string): Promise<void> {
  const query = new URLSearchParams({ pathname });
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/previews/${encodeURIComponent(batchId)}/renders?${query}`,
    { method: "DELETE" },
  );
}

// The batch this route returns carries no render URLs, so only the picks are read from it.
const listedRendersSchema = z.object({ listed: z.array(z.string()) });

/** PUT /workflows/:id/previews/:batchId/listed — replaces which of a finished batch's renders go on the listing. */
export function setListedRenders(workflowId: string, batchId: string, pathnames: string[]): Promise<string[]> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/previews/${encodeURIComponent(batchId)}/listed`,
    { method: "PUT", body: { pathnames }, schema: listedRendersSchema },
  ).then((batch) => batch.listed);
}

const promptSuggestionSchema = z.object({ prompt: z.string() });

/**
 * POST /workflows/:id/prompt-suggestions — one test prompt in the LoRA's family style,
 * led by its trigger word (suggest-prompt.js). `idea` is a short label such as "Night";
 * `description` is the creator's own plain-words description of the image.
 */
export function suggestPrompt(
  workflowId: string,
  input: {
    idea?: string;
    description?: string;
    /** A reference photo whose pose, framing and setting the prompt copies. Base64, no data: prefix. */
    reference_image?: { data: string; content_type: string };
  } = {},
): Promise<string> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/prompt-suggestions`, {
    method: "POST",
    body: input,
    schema: promptSuggestionSchema,
  }).then((response) => response.prompt);
}

/**
 * PUT /workflows/:id/previews/:batchId/ratings — a thumb (1 or -1), why it is wrong and an
 * optional note on one finished render. The three replace what was there; all null clears
 * the rating.
 */
export function rateRender(workflowId: string, batchId: string, rating: RenderRating): Promise<RenderRating> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/previews/${encodeURIComponent(batchId)}/ratings`,
    { method: "PUT", body: rating, schema: renderRatingSchema },
  );
}
