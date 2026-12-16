import { z } from "zod";

import { cachedResource } from "./cached-resource";
import { apiRequest } from "./http";
import { RATING_REASONS } from "./preview";
import type { RatingReason } from "./preview";

/**
 * Mirrors the backend's training route group — the Targets and Runs screens' whole
 * API surface (apps/lora-studio/api/src/modules/training/controller/routes.js).
 */

// The families a checkpoint can belong to. Each owns at least one base model:
// SDXL 1.0, FLUX.1 dev, FLUX.1 Krea dev. Mirrors the
// backend catalogue's CHECKPOINT_FAMILIES, which both GPU workers validate against — a
// family a worker cannot serve is never offered here.
export const FAMILIES = ["sdxl", "flux", "krea"] as const;

export type Family = (typeof FAMILIES)[number];

export const SCHEDULERS = [
  "constant",
  "constant_with_warmup",
  "cosine",
  "cosine_with_restarts",
  "linear",
] as const;

export const OPTIMIZERS = ["adamw", "adamw8bit", "adafactor", "prodigy", "lion", "lion8bit"] as const;

export const PRECISIONS = ["bf16", "fp16", "fp32"] as const;

/**
 * A target's full parameter set (training-params.js `mergeParams` always fills every
 * key from the family default before a row is written). `sample_prompt` is the one
 * field with no family default — it stays unset until a human types one.
 */
const trainingParamsSchema = z.object({
  epochs: z.number().int(),
  // null: the app sets it from the photo count (training-model.ts `budgetRepeats`).
  repeats: z.number().int().nullable(),
  lr: z.number(),
  network_dim: z.number().int(),
  alpha: z.number().int(),
  resolution: z.number().int(),
  batch_size: z.number().int(),
  scheduler: z.enum(SCHEDULERS),
  optimizer: z.enum(OPTIMIZERS),
  precision: z.enum(PRECISIONS),
  save_every: z.number().int(),
  sample_prompt: z.string().optional(),
});

export type TrainingParams = z.infer<typeof trainingParamsSchema>;

/** Every field optional — a create/update patch only names what it changes. */
export type TrainingParamsPatch = Partial<TrainingParams>;

const checkpointSchema = z.object({
  id: z.string(),
  display: z.string(),
  family: z.enum(FAMILIES),
  /** The plain, unmodified model for its family — what a new target starts from. */
  base: z.boolean(),
  note: z.string().nullable(),
  /** Where a creator can read about the checkpoint, when the catalogue names a page. */
  pageUrl: z.string().url().nullable().optional(),
});

export type Checkpoint = z.infer<typeof checkpointSchema>;

const familyDefaultsSchema = z.partialRecord(z.enum(FAMILIES), trainingParamsSchema.omit({ sample_prompt: true }));

export type FamilyDefaults = z.infer<typeof familyDefaultsSchema>;

const checkpointsCatalogSchema = z.object({
  data: z.array(checkpointSchema),
  defaults: familyDefaultsSchema,
});

export type CheckpointsCatalog = z.infer<typeof checkpointsCatalogSchema>;

const checkpointsCache = cachedResource(() =>
  apiRequest("/checkpoints", { schema: checkpointsCatalogSchema }),
);

/**
 * GET /checkpoints — the Train stage's checkpoint picker and Advanced defaults.
 *
 * Cached: several screens read it on mount, and it changes only through Settings →
 * Checkpoints, whose writes below forget the cached copy. Takes no `AbortSignal` for the
 * reason given on `getSettings`.
 */
export function listCheckpoints(): Promise<CheckpointsCatalog> {
  return checkpointsCache.get();
}

/** One row of Settings → Checkpoints, with where the worker fetches it from. */
const catalogueCheckpointSchema = z.object({
  id: z.string(),
  display: z.string(),
  family: z.enum(FAMILIES),
  hfRepo: z.string().nullable(),
  downloadUrl: z.string().nullable(),
  pageUrl: z.string().nullable(),
  note: z.string().nullable(),
  base: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CatalogueCheckpoint = z.infer<typeof catalogueCheckpointSchema>;

const catalogueListSchema = z.object({ data: z.array(catalogueCheckpointSchema) });

/** What Settings → Checkpoints sends. Exactly one of `hf_repo` and `download_url` is set. */
export type CheckpointInput = {
  display: string;
  family: Family;
  hf_repo: string | null;
  download_url: string | null;
  page_url: string | null;
  note: string | null;
  is_base: boolean;
};

export function listCatalogueCheckpoints(options: { signal?: AbortSignal } = {}): Promise<CatalogueCheckpoint[]> {
  return apiRequest("/settings/checkpoints", { schema: catalogueListSchema, signal: options.signal }).then(
    (response) => response.data,
  );
}

export async function createCheckpoint(input: CheckpointInput & { id: string }): Promise<CatalogueCheckpoint> {
  const created = await apiRequest("/settings/checkpoints", {
    method: "POST",
    body: input,
    schema: catalogueCheckpointSchema,
  });
  checkpointsCache.forget();
  return created;
}

export async function updateCheckpoint(id: string, input: CheckpointInput): Promise<CatalogueCheckpoint> {
  const updated = await apiRequest(`/settings/checkpoints/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: input,
    schema: catalogueCheckpointSchema,
  });
  checkpointsCache.forget();
  return updated;
}

export async function deleteCheckpoint(id: string): Promise<void> {
  await apiRequest(`/settings/checkpoints/${encodeURIComponent(id)}`, { method: "DELETE" });
  checkpointsCache.forget();
}

const targetSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  family: z.enum(FAMILIES),
  checkpointId: z.string(),
  checkpointDisplay: z.string().nullable(),
  params: trainingParamsSchema,
  outputName: z.string().nullable(),
  // The version Publish ships; null means the newest finished run.
  shippedRunId: z.string().nullable().default(null),
  // An earlier checkpoint of the shipped run, by epoch; null ships its last.
  shippedEpoch: z.number().int().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type TrainingTarget = z.infer<typeof targetSchema>;

const targetListSchema = z.object({ data: z.array(targetSchema) });

export function listTargets(
  workflowId: string,
  options: { signal?: AbortSignal } = {},
): Promise<TrainingTarget[]> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/targets`, {
    schema: targetListSchema,
    signal: options.signal,
  }).then((response) => response.data);
}

export type CreateTargetInput = {
  /** Omitted, the backend starts from the base checkpoint of the workflow's family. */
  checkpoint_id?: string;
  family?: Family;
  params?: TrainingParamsPatch;
  output_name?: string;
};

export function createTarget(workflowId: string, input: CreateTargetInput): Promise<TrainingTarget> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/targets`, {
    method: "POST",
    body: input,
    schema: targetSchema,
  });
}

export type UpdateTargetInput = Partial<{ params: TrainingParamsPatch; output_name: string }>;

export function updateTarget(targetId: string, patch: UpdateTargetInput): Promise<TrainingTarget> {
  return apiRequest(`/targets/${encodeURIComponent(targetId)}`, {
    method: "PATCH",
    body: patch,
    schema: targetSchema,
  });
}

/** Picks the version a target ships; null goes back to the newest. */
export function shipRun(targetId: string, runId: string | null, epoch: number | null = null): Promise<TrainingTarget> {
  return apiRequest(`/targets/${encodeURIComponent(targetId)}/shipped-run`, {
    method: "PUT",
    body: { run_id: runId, epoch },
    schema: targetSchema,
  });
}

export function deleteTarget(targetId: string): Promise<void> {
  return apiRequest(`/targets/${encodeURIComponent(targetId)}`, { method: "DELETE" });
}

const startTrainingResponseSchema = z.object({
  dataset: z.object({ pathname: z.string(), bytes: z.number(), count: z.number().int() }),
  runs: z.array(z.unknown()),
});

/**
 * POST /workflows/:id/train — "Queue N trainings". Absent `target_ids` means every
 * target on the workflow (start-training.js).
 */
export function startTraining(
  workflowId: string,
  body: { target_ids?: string[]; seed?: number; reason?: RatingReason } = {},
): Promise<{ dataset: { pathname: string; bytes: number; count: number } }> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/train`, {
    method: "POST",
    body,
    schema: startTrainingResponseSchema,
  });
}

const retrainProposalSchema = z.object({
  reason: z.enum(RATING_REASONS),
  /** "dataset": only new or fixed images help; "exhausted": training has nothing left to change. */
  kind: z.enum(["retrain", "dataset", "exhausted"]),
  family: z.enum(FAMILIES),
  version: z.number().int(),
  photoRepeats: z.number().int(),
  steps: z.object({ from: z.number(), to: z.number() }),
  lr: z.object({ from: z.number(), to: z.number() }),
  capped: z.boolean(),
  suggestsDatasetFix: z.boolean(),
});

export type RetrainProposal = z.infer<typeof retrainProposalSchema>;

/**
 * GET /workflows/:id/retrain-proposal — the one change training again would make for a
 * thumbs-down reason (api training/domain/retrain-change.js). 409 `NO_TRAINED_VERSION`
 * before a first version exists.
 */
export function getRetrainProposal(
  workflowId: string,
  query: { targetId: string; reason: RatingReason },
  options: { signal?: AbortSignal } = {},
): Promise<RetrainProposal> {
  const params = new URLSearchParams({ target_id: query.targetId, reason: query.reason });
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/retrain-proposal?${params}`, {
    schema: retrainProposalSchema,
    signal: options.signal,
  });
}

/**
 * A run's progress column: the live shape while training (`toRunProgress`) merged
 * with the shape a finished run is overwritten with (`applyRunSuccess`) — the two
 * never coexist, so every field here stays optional and unrecognised keys pass
 * through rather than fail (mirrors services/jobs.ts `jobProgressSchema`).
 */
const runProgressSchema = z
  .object({
    epoch: z.number().nullable().optional(),
    total: z.number().nullable().optional(),
    loss: z.number().nullable().optional(),
    pct: z.number().nullable().optional(),
    phase: z.string().nullable().optional(),
    /** The worker's time-left estimate, from its first training step. */
    etaSeconds: z.number().nullable().optional(),
    /** Optimiser steps done and in all. */
    step: z.number().nullable().optional(),
    totalSteps: z.number().nullable().optional(),
    samples: z.array(z.string()).optional(),
    metrics: z.record(z.string(), z.unknown()).optional(),
    seed: z.union([z.number(), z.string()]).nullable().optional(),
  })
  .passthrough();

export type RunProgress = z.infer<typeof runProgressSchema>;

const runFileSchema = z.object({
  pathname: z.string(),
  epoch: z.number().nullable().optional(),
  final: z.boolean().optional(),
});

export type RunFile = z.infer<typeof runFileSchema>;

export const RUN_STATUSES = ["queued", "running", "succeeded", "failed", "terminated"] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

const runSchema = z.object({
  id: z.string(),
  targetId: z.string(),
  runNumber: z.number().int(),
  status: z.enum(RUN_STATUSES),
  progress: runProgressSchema.nullable(),
  files: z.array(runFileSchema).nullable(),
  error: z.string().nullable(),
  jobId: z.string().nullable(),
  /** What the run was sent: its parameters, the photo repeats and a retrain's reason. */
  trainedWith: z
    .object({
      params: z.record(z.string(), z.unknown()),
      photoRepeats: z.number().int(),
      reason: z.enum(RATING_REASONS).nullable().catch(null),
    })
    .nullable()
    .default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Run = z.infer<typeof runSchema>;

const runListSchema = z.object({
  data: z.array(runSchema),
  page: z.number().int(),
  recordsPerPage: z.number().int(),
  totalRecords: z.number().int(),
});

export function listRuns(
  workflowId: string,
  options: { targetId?: string; signal?: AbortSignal } = {},
): Promise<Run[]> {
  const query = new URLSearchParams({ recordsPerPage: "200" });
  if (options.targetId) query.set("target_id", options.targetId);

  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/runs?${query}`, {
    schema: runListSchema,
    signal: options.signal,
  }).then((list) => list.data);
}

export function terminateRun(runId: string): Promise<Run> {
  return apiRequest(`/runs/${encodeURIComponent(runId)}/terminate`, { method: "POST", schema: runSchema });
}

export function requeueRun(runId: string): Promise<Run> {
  return apiRequest(`/runs/${encodeURIComponent(runId)}/requeue`, { method: "POST", schema: runSchema });
}
