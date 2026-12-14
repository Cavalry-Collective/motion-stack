// Pure builders for the `lora-train` job input — no I/O (apps/lora-studio/api/CLAUDE.md
// "Domain"). Field names and shapes are apps/lora-studio/workers/CONTRACTS.md's ("`lora-train` → Input");
// that document, not the handler, is the contract, so a change to it lands here.

import { buildUploadTarget } from "../../storage/domain/upload-token-port.js";
import { captionWithTrigger } from "./dataset-zip.js";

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
  return input;
}

/** The weights the post-training test renders its one prompt at, on one seed. */
export const TEST_SWEEP_WEIGHTS = [0.6, 0.8, 1.0];

/** Square render size by effort: Low trades detail for a quicker, cheaper test. */
export const TEST_RENDER_SIZE = { low: 768, standard: 1024, max: 1024 };

/**
 * The prompt a test renders when the creator has not written one: the first generated
 * image's caption, trigger-first, so it stays in the vocabulary the LoRA learned.
 *
 * @param {{ items: { status: string, currentVersionId: string | null, caption: string | null }[], triggerWord: string | null }} input
 * @returns {string | null}
 */
export function defaultTestPrompt({ items, triggerWord }) {
  const first = items
    .filter((item) => item.status === "generated" && item.currentVersionId)
    .map((item) => captionWithTrigger({ triggerWord, caption: item.caption }).trim())
    .find(Boolean);
  return first ? first.slice(0, 1000) : null;
}

/**
 * The renders the post-training test sends: one prompt at each sweep weight, all on one
 * seed, so the only thing that changes across them is how strongly the LoRA applies.
 *
 * @param {{ testPrompt: string | null, defaultPrompt: string | null, effort: string | null, seed: number }} input
 * @returns {{ prompt: string, lora_weight: number, seed: number, width: number, height: number }[] | null}
 */
export function buildTestSweep({ testPrompt, defaultPrompt, effort, seed }) {
  const prompt = testPrompt?.trim() || defaultPrompt;
  if (!prompt) return null;
  const size = TEST_RENDER_SIZE[effort] ?? TEST_RENDER_SIZE.standard;
  return TEST_SWEEP_WEIGHTS.map((weight) => ({ prompt, lora_weight: weight, seed, width: size, height: size }));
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
