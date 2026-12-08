// Pure builders for the `lora-train` job input — no I/O (apps/lora-studio/api/CLAUDE.md
// "Domain"). Field names and shapes are apps/lora-studio/workers/CONTRACTS.md's ("`lora-train` → Input");
// that document, not the handler, is the contract, so a change to it lands here.

import { buildUploadTarget } from "../../storage/domain/upload-token-port.js";

/**
 * The complete job input, field for field.
 *
 * `seed` is omitted unless the caller pinned one: the contract makes it optional, the
 * worker draws one and echoes the effective value back on the output, and that echo is
 * what a requeue would replay — so a run stays reproducible without the backend owning a
 * RNG (same rule as ../../dataset/domain/qwen-edit-job.js).
 *
 * @param {{
 *   datasetZipUrl: string,
 *   family: "sdxl" | "flux" | "krea",
 *   baseCheckpoint: { id: string, hf_repo?: string, url?: string },
 *   triggerWord: string,
 *   outputName: string,
 *   params: Record<string, unknown>,
 *   prefix: string,
 *   seed?: number,
 *   finalSamples?: { prompts: string[], lora_weight: number } | null,
 *   callbacks: { tokenUrl: string, tokenHeaders: Record<string, string>, uploadToken?: string, uploadApiUrl?: string, progressUrl: string, progressSecret: string },
 * }} input
 */
export function buildTrainInput({
  datasetZipUrl,
  family,
  baseCheckpoint,
  triggerWord,
  outputName,
  params,
  prefix,
  seed,
  finalSamples = null,
  callbacks,
}) {
  const input = {
    dataset_zip_url: datasetZipUrl,
    family,
    base_checkpoint: baseCheckpoint,
    trigger_word: triggerWord,
    output_name: outputName,
    params,
    upload: buildUploadTarget({
      prefix,
      tokenUrl: callbacks.tokenUrl,
      tokenHeaders: callbacks.tokenHeaders,
      token: callbacks.uploadToken,
      apiUrl: callbacks.uploadApiUrl,
    }),
    // Training runs for tens of minutes, so progress is "recommended" in the contract and
    // mandatory in practice — it is the only thing the Runs screen has to show.
    progress_url: callbacks.progressUrl,
    progress_secret: callbacks.progressSecret,
  };

  if (seed !== undefined) input.seed = seed;
  if (finalSamples) input.final_samples = finalSamples;
  return input;
}

/** How many images the trainer renders at the end, and at what strength. */
export const FINAL_SAMPLE_COUNT = 4;
export const FINAL_SAMPLE_WEIGHT = 0.8;

/**
 * The first Test batch, rendered by the training worker once the last step is done, so
 * results show the moment the run finishes instead of after a second cold start. The
 * prompts are captions spread across the dataset, already trigger-first, which keeps
 * them in the vocabulary the LoRA was trained on.
 *
 * @param {string[]} captions trigger-first captions, in dataset order
 * @returns {{ prompts: string[], lora_weight: number } | null}
 */
export function buildFinalSamples(captions) {
  const usable = captions.map((caption) => caption.trim()).filter(Boolean);
  if (usable.length === 0) return null;
  const count = Math.min(FINAL_SAMPLE_COUNT, usable.length);
  const prompts = Array.from({ length: count }, (_, index) =>
    usable[Math.floor((index * usable.length) / count)].slice(0, 1000),
  );
  return { prompts, lora_weight: FINAL_SAMPLE_WEIGHT };
}

/**
 * Rebuilds a submitted input for a requeue: same dataset, same params, new callbacks. The
 * previous job's payload is the record of what was actually sent, so replaying it is
 * exact rather than reconstructed from rows that may have been edited since.
 *
 * @param {Record<string, unknown>} previousInput
 * @param {{ prefix: string, callbacks: { tokenUrl: string, tokenHeaders: Record<string, string>, uploadToken?: string, uploadApiUrl?: string, progressUrl: string, progressSecret: string } }} rebind
 */
export function rebindTrainInput(previousInput, { prefix, callbacks }) {
  return {
    ...previousInput,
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
}

/**
 * The worker's progress body (apps/lora-studio/workers/CONTRACTS.md "Progress") reduced to the four fields
 * the Runs screen renders: `{epoch, total, loss, pct}`.
 *
 * `step`/`total` on the body are *optimiser* steps, which is what makes a smooth bar;
 * `metrics.epoch`/`metrics.total_epochs` are what a human reads. Anything the worker did
 * not send stays null rather than being guessed at.
 *
 * @param {{ phase?: string, step?: number | null, total?: number | null, metrics?: Record<string, unknown> }} body
 */
export function toRunProgress(body) {
  const metrics = body?.metrics ?? {};
  const step = typeof body?.step === "number" ? body.step : null;
  const total = typeof body?.total === "number" ? body.total : null;

  return {
    epoch: typeof metrics.epoch === "number" ? metrics.epoch : null,
    total: typeof metrics.total_epochs === "number" ? metrics.total_epochs : null,
    loss: typeof metrics.loss === "number" ? metrics.loss : null,
    pct: step !== null && total ? Math.min(100, Math.round((step / total) * 100)) : null,
    phase: body?.phase ?? null,
    // The worker's own estimate, measured from its first training step, so the model
    // load before it does not inflate the time left.
    etaSeconds: typeof metrics.eta_s === "number" ? metrics.eta_s : null,
  };
}

/**
 * The `.safetensors` a preview or a download points at: the final file if the run produced
 * one, else the last intermediate. `files` is ascending by step with the final last
 * (apps/lora-studio/workers/CONTRACTS.md "`lora-train` → Output").
 *
 * @param {{ pathname: string, epoch?: number, final?: boolean }[] | null | undefined} files
 */
export function finalFile(files) {
  if (!Array.isArray(files) || files.length === 0) return null;
  return files.find((file) => file.final) ?? files[files.length - 1];
}
