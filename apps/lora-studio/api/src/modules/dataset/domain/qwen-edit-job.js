// Pure builders for the `qwen-image-edit` job input — no I/O (apps/lora-studio/api/CLAUDE.md
// "Domain"). Field names, defaults, and ranges are the ones in apps/lora-studio/workers/CONTRACTS.md
// ("`qwen-image-edit` → Input"); that document, not the handler, is the contract, so this
// module is where a change to it lands.

import { buildUploadTarget } from "../../storage/domain/upload-token-port.js";

// apps/lora-studio/workers/CONTRACTS.md defaults, restated so a job built with no settings and no advanced
// options still matches the contract exactly rather than relying on the worker to fill in.
/**
 * Worker job `model` aliases (apps/lora-studio/workers/qwen-image-edit/handler.py MODEL_SPECS).
 *
 * The first four are the official Qwen/Qwen-Image-Edit-2511 weights, differing only in
 * how the transformer is quantised — and that choice is what decides which GPUs the
 * endpoint can rent (specs/007-dataset-start-latency):
 * - fp8:  20.7 GiB resident, needs compute capability 8.9 — excludes all of Ampere
 * - int8: same 20.7 GiB, needs 8.0 — adds A40, A6000, A100
 * - nf4:  10.5 GiB, needs 6.0 — fits a 24 GB card, widest pool
 * - bf16: unquantised, spills to host RAM on every rentable card; kept, and slow
 *
 * The FLUX aliases are a different model family, not another Qwen quantisation.
 *
 * A worker that predates an alias rejects it as `invalid_input`, so the image ships
 * before the alias is offered here.
 */
export const EDIT_MODELS = [
  "qwen-image-edit-2511-fp8",
  "qwen-image-edit-2511-int8",
  "qwen-image-edit-2511-nf4",
  "qwen-image-edit-2511",
  // int8 plus lightx2v's step-distilled Lightning LoRA. Measured on 2026-12-04: the 8-step
  // file took 15 s an image against 43 s for 20 steps with true CFG, and kept the
  // source's face more closely. The 4-step file took 11 s but changed body proportions.
  "qwen-image-edit-2511-int8-lightning-8step",
  "qwen-image-edit-2511-int8-lightning-4step",
  // FLUX family (specs/007-dataset-start-latency, candidates 4 and 5). Both repos are
  // gated and carry a non-commercial licence, which constrains using their output as
  // training data. Kontext is the instruction-edit model; Krea is text-to-image and is
  // carried so its inability to serve this step is observed rather than assumed.
  "flux-kontext-dev-int8",
  "flux-kontext-dev-nf4",
  "flux-krea-dev-nf4",
];
export const DEFAULT_EDIT_MODEL = EDIT_MODELS[0];

/** Settings rows saved before the 2511 cutover still resolve cleanly. */
export const LEGACY_EDIT_MODELS = {
  "qwen-image-edit-2509-fp8": "qwen-image-edit-2511-fp8",
  "qwen-image-edit-2509": "qwen-image-edit-2511",
};

/**
 * @param {unknown} value
 * @returns {string}
 */
export function resolveEditModel(value) {
  if (typeof value === "string" && EDIT_MODELS.includes(value)) return value;
  if (typeof value === "string" && LEGACY_EDIT_MODELS[value]) return LEGACY_EDIT_MODELS[value];
  return DEFAULT_EDIT_MODEL;
}
/**
 * Step counts the Lightning LoRAs were distilled for. A distilled model also runs without
 * classifier-free guidance, so these aliases default to cfg 1 and send no negative.
 */
export const DISTILLED_STEPS = Object.freeze({ "qwen-image-edit-2511-int8-lightning-8step": 8, "qwen-image-edit-2511-int8-lightning-4step": 4 });

export const DEFAULT_IMAGE_SIZE = 1024;
export const DEFAULT_CFG = 4.0;
/**
 * The worker passes an empty negative as `negative_prompt=None`, and Qwen only applies
 * `true_cfg_scale` when a negative prompt is present — so with the historical "" default
 * every dataset job ran unguided and drifted toward the model's own over-polished prior
 * (the "plastic skin" failure Review kept rejecting). Naming those failure modes here
 * both enables real CFG and steers sampling away from them. True CFG doubles the
 * per-step forward passes (~2x infer_s); identity fidelity is worth the wall clock for
 * training data. Operators can tune or clear it via Settings `edit_negative` (an
 * explicit empty string disables CFG again).
 */
export const DEFAULT_EDIT_NEGATIVE =
  "plastic skin, waxy skin, airbrushed, over-smoothed skin, beauty filter, porcelain doll, " +
  "retouched, flawless skin, blurred skin texture, soft focus face, CGI, 3D render, " +
  "different person, altered facial structure, changed body proportions";
// The 2511 model card samples at 40. Measured on one card at a fixed seed (2026-12-04),
// 20 steps looked the same as 28 for 23% less time, and 40 differed from 28 by under
// 1/255 per pixel. The pixel budget, not the step count, is what carries detail here.
// Raise it per item in Review if a specific slot needs it.
export const DEFAULT_STEPS = 20;

// How many of the workflow's other references ride along with each edit. Qwen feeds
// every image it is given through the transformer at full size, so one extra reference
// made each image ~45% slower (102 s against 69 s on 2026-12-04) and added no identity
// the source did not already carry; the edit drifted further from the source with it.
export const EXTRA_IDENTITY_REFERENCES = 0;

/**
 * Every version of one dataset item lands in the same folder, so a slot's history reads
 * as v1/v2/v3 in the store. Upload-mode items have no plan slot and fall back to their
 * own id (apps/lora-studio/workers/CONTRACTS.md "upload.prefix").
 *
 * @param {{ workflowId: string, slotSegment: string }} input
 */
export function buildItemUploadPrefix({ workflowId, slotSegment }) {
  return `workflows/${workflowId}/items/${slotSegment}`;
}

/**
 * Where the worker stores one entry's image: its upload prefix plus its output name
 * (apps/lora-studio/workers/common/lorastudio_common/blob.py `pathname`). Both are fixed when the job is
 * built, so the path is known before the worker reports it.
 *
 * @param {{ upload: { prefix: string }, output_name: string }} entry
 */
export function entryOutputPathname(entry) {
  return `${entry.upload.prefix}/${entry.output_name}`;
}

/** @param {number} versionNumber 1-based; the count of versions the item will then have. */
export function buildItemOutputName(versionNumber) {
  return `v${versionNumber}.png`;
}

/**
 * The complete job input, field for field per apps/lora-studio/workers/CONTRACTS.md.
 *
 * `seed` is omitted unless the caller pinned one: the contract makes it optional, the
 * worker draws one and echoes the effective value back, and that echo is what lands on
 * the item version — so a run stays reproducible without the backend owning a RNG.
 *
 * The size is a square of the family's training resolution (specs/010-redesign R5): the
 * worker keeps the source photo's aspect ratio at that pixel budget when asked for a
 * square, and the trainer buckets by aspect itself, so image size is not a setting.
 *
 * @param {{
 *   sourceImageUrl: string,
 *   referenceImageUrls?: string[],
 *   instruction: string,
 *   prefix: string,
 *   outputName: string,
 *   resolution?: number,
 *   defaults?: { edit_model?: string, edit_negative?: string },
 *   advanced?: { negative?: string, width?: number, height?: number, cfg?: number, steps?: number, seed?: number, model?: string },
 *   callbacks: { tokenUrl: string, tokenHeaders: Record<string, string>, uploadToken?: string, uploadApiUrl?: string, progressUrl: string, progressSecret: string },
 * }} input
 */
export function buildQwenEditInput({
  sourceImageUrl,
  referenceImageUrls = [],
  instruction,
  prefix,
  outputName,
  resolution = DEFAULT_IMAGE_SIZE,
  defaults = {},
  advanced = {},
  callbacks,
}) {
  const model = resolveEditModel(advanced.model ?? defaults.edit_model);
  const distilledSteps = DISTILLED_STEPS[model];

  const input = {
    source_image_url: sourceImageUrl,
    ...(referenceImageUrls.length ? { reference_image_urls: referenceImageUrls.slice(0, 2) } : {}),
    instruction,
    // `??` deliberately: an operator who stored an explicit "" in Settings has chosen to
    // disable CFG, and that choice must not be overridden by the recommended default.
    negative: advanced.negative ?? (distilledSteps ? "" : defaults.edit_negative ?? DEFAULT_EDIT_NEGATIVE),
    width: advanced.width ?? resolution,
    height: advanced.height ?? resolution,
    cfg: advanced.cfg ?? (distilledSteps ? 1 : DEFAULT_CFG),
    steps: advanced.steps ?? distilledSteps ?? DEFAULT_STEPS,
    model,
    output_name: outputName,
    upload: buildUploadTarget({
      prefix,
      tokenUrl: callbacks.tokenUrl,
      tokenHeaders: callbacks.tokenHeaders,
      token: callbacks.uploadToken,
      apiUrl: callbacks.uploadApiUrl,
    }),
    progress_url: callbacks.progressUrl,
    progress_secret: callbacks.progressSecret,
  };

  if (advanced.seed !== undefined) input.seed = advanced.seed;
  return input;
}

/**
 * Deals a set's edits across the pool's workers, one batch each, so the set finishes in
 * the time of its largest share. Dealt in turn rather than in runs, so the first images
 * of the plan are the first to land. Each batch pays one model load, which is why the set
 * is not split one job per image.
 *
 * @template T
 * @param {T[]} entries
 * @param {number} workers  the pool's intended worker limit
 * @returns {T[][]}
 */
export function dealAcrossWorkers(entries, workers) {
  const batchCount = Math.max(1, Math.min(entries.length, workers));
  const batches = Array.from({ length: batchCount }, () => []);
  entries.forEach((entry, index) => batches[index % batchCount].push(entry));
  return batches.filter((batch) => batch.length > 0);
}
