// Pure builders for the `lora-train` job input — no I/O (apps/lora-studio/api/CLAUDE.md
// "Domain"). Field names and shapes are apps/lora-studio/workers/CONTRACTS.md's ("`lora-train` → Input");
// that document, not the handler, is the contract, so a change to it lands here.

import { buildUploadTarget } from "../../storage/domain/upload-token-port.js";
import { withBudgetRepeats } from "./training-params.js";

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
 *   finalSamples?: object[] | null,
 *   imageCount: number,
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
  imageCount,
  callbacks,
}) {
  const input = {
    dataset_zip_url: datasetZipUrl,
    family,
    base_checkpoint: baseCheckpoint,
    trigger_word: triggerWord,
    output_name: outputName,
    params: withBudgetRepeats(params, imageCount),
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

  if (seed !== undefined && seed !== null) input.seed = seed;
  // The trainer renders these at every checkpoint it saves (CONTRACTS.md "final_samples"),
  // so Review can compare them and ship an earlier one that has not overtrained.
  if (finalSamples?.length) input.final_samples = { renders: finalSamples, every_checkpoint: true };
  return input;
}

/** The weights the post-training test renders each prompt at, on one seed. */
export const TEST_SWEEP_WEIGHTS = [0.6, 0.8, 1.0];

/** Square render size by effort: Low trades detail for a quicker, cheaper test. */
export const TEST_RENDER_SIZE = { low: 768, standard: 1024, max: 1024 };

/** How many rated prompts a retrain renders again, in the places the creator's list leaves free. */
export const REPLAY_PROMPT_COUNT = 2;

/** Four prompts at three weights is the trainer's limit of twelve renders (workers/CONTRACTS.md). */
export const MAX_TEST_PROMPTS = 4;

/**
 * The test prompts a LoRA starts with, in the creator's plain words: one that shows
 * whether the LoRA learned the subject, then one in a setting the training photos never
 * showed, which shows whether it copies them instead of following the prompt. The app
 * writes each into the model's prompt format when training starts.
 */
const LIKENESS_WORDS = {
  character: "A portrait in soft daylight",
  clothing: "Worn by a person standing in a plain studio",
  expression: "A close-up portrait in soft daylight",
  pose: "A person in a plain studio",
  camera_angle: "A person standing in a quiet street",
  object: "On a plain white background",
  location: "In daylight, seen from a distance",
};

const NEW_SETTING_WORDS = {
  character: "Walking through a busy night market, neon signs, candid photo",
  clothing: "Worn by a person walking along a beach at sunset",
  expression: "An elderly man on a park bench in autumn",
  pose: "A knight in armour in a castle courtyard",
  camera_angle: "A lighthouse on a rocky coast at dusk",
  object: "On a wooden table in a sunlit kitchen",
  location: "At night in heavy rain",
};

/**
 * The test prompts a LoRA starts with, until the creator edits the list on Train: their
 * older single prompt or the likeness words for the type, then the unseen setting.
 *
 * @param {{ testPrompt: string | null, type: string }} input
 * @returns {string[]}
 */
export function defaultTestPrompts({ testPrompt, type }) {
  const first = testPrompt?.trim() || LIKENESS_WORDS[type];
  return [...new Set([first, NEW_SETTING_WORDS[type]].filter(Boolean))];
}

/**
 * The model prompts earlier tests of a target wrote from the creator's words, by those
 * words. A retrain reuses them, so each version renders the very same prompt.
 *
 * @param {{ request: { source?: string, renders?: { prompt?: string, description?: string }[] } }[]} targetBatches
 * @returns {Map<string, string>}
 */
export function writtenTestPrompts(targetBatches) {
  const written = new Map();
  for (const batch of targetBatches.filter((each) => each.request?.source === "training")) {
    for (const render of batch.request.renders ?? []) {
      if (render.description && render.prompt && !written.has(render.description)) written.set(render.description, render.prompt);
    }
  }
  return written;
}

/**
 * The prompts the creator rated on a run, to render again after the next run so the two
 * can be compared: those with a thumbs-down first, since a retrain has to fix them, then
 * those with a thumbs-up. Each prompt once, at most REPLAY_PROMPT_COUNT.
 *
 * @param {{ id: string, request: { run_id?: string, renders?: { prompt?: string }[] }, results: { renders?: { pathname: string }[] } | null }[]} batches
 * @param {Map<string, { pathname: string, rating: number | null }[]>} ratingsByBatch
 * @param {string} runId
 */
export function ratedPromptsToReplay(batches, ratingsByBatch, runId) {
  const down = [];
  const up = [];
  for (const batch of batches.filter((each) => each.request?.run_id === runId)) {
    const rendered = batch.results?.renders ?? [];
    for (const rating of ratingsByBatch.get(batch.id) ?? []) {
      const index = rendered.findIndex((render) => render.pathname === rating.pathname);
      const prompt = batch.request.renders?.[index]?.prompt ?? batch.request.renders?.[0]?.prompt;
      if (!prompt || rating.rating === null) continue;
      (rating.rating === -1 ? down : up).push(prompt);
    }
  }
  return [...new Set([...down, ...up])].slice(0, REPLAY_PROMPT_COUNT);
}

/**
 * The seed every post-training test of a target renders on: the first test's, so a
 * retrain's images differ from the last run's only by what training changed.
 *
 * @param {{ createdAt: string, request: { source?: string, renders?: { seed?: number }[] } }[]} targetBatches
 */
export function testSeedOf(targetBatches) {
  const first = targetBatches
    .filter((batch) => batch.request?.source === "training")
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map((batch) => batch.request.renders?.[0]?.seed)
    .find((seed) => Number.isInteger(seed));
  return first ?? null;
}

/**
 * The renders the post-training test sends: each prompt at every sweep weight, all on one
 * seed, so across a row only the LoRA's strength changes. Every version renders the
 * creator's list, so versions compare like for like. A retrain adds the prompts rated on
 * the run before, in the places the list leaves free.
 *
 * @param {{ prompts: string[], replay?: string[], effort: string | null, seed: number }} input
 * @returns {{ prompt: string, lora_weight: number, seed: number, width: number, height: number }[] | null}
 */
export function buildTestSweep({ prompts: listed, replay = [], effort, seed }) {
  const prompts = [...new Set([...listed, ...replay].map((prompt) => prompt?.trim()).filter(Boolean))].slice(0, MAX_TEST_PROMPTS);
  if (prompts.length === 0) return null;
  const size = TEST_RENDER_SIZE[effort] ?? TEST_RENDER_SIZE.standard;
  return prompts.flatMap((prompt) =>
    TEST_SWEEP_WEIGHTS.map((weight) => ({ prompt, lora_weight: weight, seed, width: size, height: size })),
  );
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
 * the Runs screen renders: `{epoch, total, loss, pct, step, totalSteps}`.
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
    // Optimiser steps, which Train shows beside the epoch.
    step,
    totalSteps: total,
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

/**
 * The checkpoint a target ships from one run: the one saved at `epoch`, or the last when
 * no epoch was picked or the run saved none at it.
 *
 * @param {{ pathname: string, epoch?: number, final?: boolean }[] | null | undefined} files
 * @param {number | null | undefined} epoch
 */
export function shippedFile(files, epoch) {
  return (epoch && files?.find((file) => file.epoch === epoch && !file.final)) || finalFile(files);
}
