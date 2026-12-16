import { z } from "zod";

import { paginationQuerySchema } from "../../../shared/utils/pagination.js";
import { CHECKPOINT_ID_PATTERN } from "../domain/checkpoints.js";
import { RETRAIN_REASONS } from "../domain/retrain-change.js";
import { FAMILIES, isValidOutputName } from "../domain/training-params.js";

// Every constraint below is the worker's own (apps/lora-studio/workers/CONTRACTS.md "`lora-train` →
// Input"), restated at the edge so a bad value is a 400 here instead of an
// `invalid_input` after the job has been queued and a GPU has cold-started.
// The shape is exported because Settings → Training edits the same recipe
// (settings.dtos.js): the worker's bounds are restated once, here, rather than copied into
// a second schema that would drift the first time the contract moves.
const trainingParamsShape = {
  epochs: z.number().int().min(1).max(200),
  // null leaves it to the step budget (training-params.js `budgetRepeats`).
  repeats: z.number().int().min(1).max(100).nullable(),
  lr: z.number().min(1e-7).max(1e-2),
  network_dim: z.number().int().min(1).max(256),
  alpha: z.number().int().min(1).max(256),
  resolution: z.number().int().min(256).max(1536),
  batch_size: z.number().int().min(1).max(16),
  scheduler: z.enum([
    "constant",
    "constant_with_warmup",
    "cosine",
    "cosine_with_restarts",
    "linear",
  ]),
  optimizer: z.enum(["adamw", "adamw8bit", "adafactor", "prodigy", "lion", "lion8bit"]),
  precision: z.enum(["bf16", "fp16", "fp32"]),
  save_every: z.number().int().min(1).max(50),
};

// `save_every` is capped at `epochs` by the contract. It can only be checked when both
// arrive together; the service re-checks the merged result, which is the value that is
// actually sent.
const saveEveryFitsEpochs = [
  /** @param {{ save_every?: number, epochs?: number }} params */
  (params) =>
    params.save_every === undefined || params.epochs === undefined || params.save_every <= params.epochs,
  { message: "save_every must not exceed epochs.", path: ["save_every"] },
];

export const trainingParamsSchema = z
  .object({ ...trainingParamsShape, sample_prompt: z.string().min(1) })
  .partial()
  .strict()
  .refine(...saveEveryFitsEpochs);

/**
 * The same recipe as edited in Settings → Training. One difference: an empty sample prompt
 * is meaningful there — it is how an operator turns sampling off — where on a target patch
 * a blank prompt is just a malformed field.
 */
export const settingsTrainingParamsSchema = z
  .object({ ...trainingParamsShape, sample_prompt: z.string() })
  .partial()
  .strict()
  .refine(...saveEveryFitsEpochs);

const outputNameSchema = z
  .string()
  .refine(isValidOutputName, "Use letters, digits, dot, dash or underscore (max 80 chars).");

export const createTargetSchema = z
  .object({
    // Optional: omitted, the target starts from the base checkpoint of the family the
    // workflow chose at Start.
    checkpoint_id: z.string().min(1).optional(),
    // Derived from the checkpoint when absent; accepted explicitly so a caller can pin a
    // family for a checkpoint added to the catalog later.
    family: z.enum(FAMILIES).optional(),
    params: trainingParamsSchema.optional(),
    output_name: outputNameSchema.optional(),
  })
  .strict();

export const updateTargetSchema = z
  .object({
    params: trainingParamsSchema.optional(),
    output_name: outputNameSchema.optional(),
  })
  .strict()
  .refine((patch) => patch.params !== undefined || patch.output_name !== undefined, {
    message: "Provide params and/or output_name.",
  });

/** PUT /targets/:id/shipped-run — the version Publish offers; null means the newest. */
// An epoch names one run's checkpoint, so it needs the run: "epoch 6 of the newest" would
// move to another run's file after the next training.
export const shipRunSchema = z
  .object({ run_id: z.uuid().nullable(), epoch: z.number().int().min(1).nullable().optional() })
  .strict()
  .refine((body) => !body.epoch || body.run_id, { message: "An epoch needs the run it belongs to.", path: ["epoch"] });

export const startTrainingSchema = z
  .object({
    // Absent means "every target on the workflow" — the Targets screen's "Queue N
    // trainings" button.
    target_ids: z.array(z.string().uuid()).min(1).optional(),
    seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    // Training again: the thumbs-down reason whose change this run carries
    // (../domain/retrain-change.js). Absent trains from Settings → Training.
    reason: z.enum(RETRAIN_REASONS).optional(),
  })
  .strict();

/** GET /workflows/:id/retrain-proposal: what training again would change for a reason. */
export const retrainProposalQuerySchema = z
  .object({
    target_id: z.string().uuid(),
    reason: z.enum(RETRAIN_REASONS),
  })
  .strict();

export const listRunsQuerySchema = paginationQuerySchema.extend({
  target_id: z.string().uuid().optional(),
});

/** A blank optional field means "none", so a form can send what it holds. */
const blankAsNull = (value) => value || null;

const optionalText = (max) => z.string().trim().max(max).nullish().transform(blankAsNull);

const optionalHttpsUrl = (message) =>
  z
    .string()
    .trim()
    .refine((value) => value === "" || /^https:\/\/\S+$/.test(value), message)
    .nullish()
    .transform(blankAsNull);

// Settings → Checkpoints. PUT replaces the whole entry,
// so create and update share the fields; only create names the id, which never changes.
// "Exactly one source" and "downloads are https" are domain rules
// (checkpointSourceProblem), so the download URL is only a trimmed string here.
const checkpointFieldsShape = {
  display: z.string().trim().min(1).max(120),
  family: z.enum(FAMILIES),
  hf_repo: optionalText(200),
  download_url: optionalText(2000),
  page_url: optionalHttpsUrl("The page URL must start with https://."),
  note: optionalText(500),
  is_base: z.boolean().default(false),
};

const toCheckpointFields = ({ display, family, hf_repo, download_url, page_url, note, is_base }) => ({
  display,
  family,
  hfRepo: hf_repo,
  downloadUrl: download_url,
  pageUrl: page_url,
  note,
  base: is_base,
});

export const createCheckpointSchema = z
  .object({
    id: z
      .string()
      .regex(CHECKPOINT_ID_PATTERN, "Use lowercase letters, digits, dot, dash or underscore (max 64 chars)."),
    ...checkpointFieldsShape,
  })
  .strict()
  .transform((body) => ({ id: body.id, ...toCheckpointFields(body) }));

export const updateCheckpointSchema = z.object(checkpointFieldsShape).strict().transform(toCheckpointFields);
