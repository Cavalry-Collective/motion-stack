// Pure training rules — no I/O (apps/lora-studio/api/CLAUDE.md "Domain"). Two things live here:
// the per-family parameter defaults a new target is created with, and the epochs→steps
// arithmetic apps/lora-studio/workers/CONTRACTS.md ("Epochs → steps") fixes.
//
// These defaults are *ours*, not the worker's. CONTRACTS.md lists what the worker falls
// back to when a field is absent; the wizard proposes a house recipe per family
// (design/wizard-targets.html) and sends every field explicitly, so a target's params are
// always the ones a human saw on screen.

import { CHECKPOINT_FAMILIES } from "./checkpoints.js";

// The one family list, declared beside the checkpoint rules: a target's family always
// comes from its checkpoint (manage-targets.js), and both workers validate against it.
export const FAMILIES = CHECKPOINT_FAMILIES;

/**
 * House recipes per family — what a new target starts from, and what Settings → Training
 * shows until an operator edits it.
 *
 * Tuned for character LoRAs on ostris/ai-toolkit, which is the trainer the worker drives
 * (apps/lora-studio/workers/lora-train/handler.py). Three properties carry the recipe:
 *
 *   · `alpha === network_dim`. ai-toolkit applies the LoRA at alpha/dim, so an alpha below
 *     dim silently scales the learning rate down — 32/16 trained at half the lr on screen.
 *     Equal values mean the run learns at the rate the operator set.
 *   · `network_dim` 16. A single character is a low-rank concept; 32 is the high end and
 *     buys overfitting and file size rather than likeness.
 *   · ~100 optimiser steps per image. `repeats` × `epochs` ÷ `batch_size` lands a 20-image
 *     set near 2000 steps, inside ai-toolkit's documented 500–4000 band.
 *
 * `constant` over a decaying schedule: these runs are short enough that a cosine tail
 * spends its last epochs at a learning rate too small to move the weights.
 */
const CHARACTER_RECIPE = {
  epochs: 10,
  repeats: 10,
  network_dim: 16,
  alpha: 16,
  resolution: 1024,
  batch_size: 1,
  scheduler: "constant",
  optimizer: "adamw8bit",
  precision: "bf16",
  save_every: 2,
};

export const FAMILY_DEFAULTS = {
  // 1e-4 is the SDXL baseline every current guide converges on.
  sdxl: { ...CHARACTER_RECIPE, lr: 1e-4 },
  // Flux trains at the same 1e-4 in ai-toolkit's own example config; the 5e-5 this used to
  // carry halved it a second time on top of the alpha/dim gap.
  flux: { ...CHARACTER_RECIPE, lr: 1e-4 },
  // Krea is a Flux derivative and trains the same way.
  krea: { ...CHARACTER_RECIPE, lr: 1e-4 },
};

/** The editable parameters, in the order Settings → Training shows them. */
export const TRAINING_PARAM_KEYS = Object.keys(FAMILY_DEFAULTS.sdxl);

/**
 * Where a family's operator-edited recipe lives in the Settings `defaults` blob. One key
 * per family rather than a flat prefix, so reading a whole recipe is one lookup.
 *
 * @param {string} family
 */
export function trainingParamsSettingsKey(family) {
  return `training_params_${family}`;
}

/**
 * The recipe a new target starts from: the house default, overridden by whatever the
 * operator saved in Settings → Training for that family. Settings is the only place these
 * are edited (the Targets screen shows them read-only), so this is the one resolution
 * point — a stored value the schema no longer allows is ignored rather than trusted.
 *
 * @param {string} family
 * @param {Record<string, unknown> | null | undefined} settingsDefaults
 */
export function paramsFromSettings(family, settingsDefaults) {
  const stored = settingsDefaults?.[trainingParamsSettingsKey(family)];
  const overrides =
    stored && typeof stored === "object"
      ? Object.fromEntries(
          Object.entries(stored).filter(
            ([key, value]) => value !== null && value !== undefined && TRAINING_PARAM_KEYS.includes(key),
          ),
        )
      : {};

  const sample = stored?.sample_prompt;
  return {
    ...defaultParamsFor(family),
    ...overrides,
    ...(typeof sample === "string" && sample.trim() ? { sample_prompt: sample } : {}),
  };
}

/**
 * Every family in the catalog is offered. Flux and Krea are newer paths, which the
 * model picker says with an Alpha badge — a label the user can weigh, rather than a
 * deployment flag that made them look as though they did not exist.
 *
 * @returns {readonly string[]}
 */
export function enabledFamilies() {
  return CHECKPOINT_FAMILIES;
}

// The `output_name` shape apps/lora-studio/workers/CONTRACTS.md requires: `[A-Za-z0-9][A-Za-z0-9._-]{0,79}`.
const OUTPUT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const OUTPUT_NAME_MAX = 80;

/** @param {string} family */
export function defaultParamsFor(family) {
  return { ...FAMILY_DEFAULTS[family] };
}

/**
 * A patch replaces only the keys it names; anything absent keeps the family default, so a
 * target row always carries a complete, sendable param set rather than a sparse override
 * the train call would have to re-resolve.
 *
 * @param {string} family
 * @param {Record<string, unknown>} [patch]
 * @param {Record<string, unknown>} [current]
 */
export function mergeParams(family, patch = {}, current = null) {
  return { ...defaultParamsFor(family), ...(current ?? {}), ...patch };
}

/**
 * `mei_character_v1` + `sdxl` → `mei_character_v1_sdxl`. The workflow name is free text a
 * human typed, so it is slugged down to the contract's character class and truncated with
 * room for the family suffix rather than rejected.
 *
 * @param {{ workflowName: string, family: string }} input
 */
export function buildOutputName({ workflowName, family }) {
  const suffix = `_${family}`;
  const slug = String(workflowName ?? "")
    .normalize("NFKD")
    // Anything outside the contract's class collapses to one underscore, so "Mei —
    // character v1" reads as mei_character_v1 rather than mei___character_v1.
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/_+$/, "")
    .toLowerCase()
    .slice(0, OUTPUT_NAME_MAX - suffix.length);

  const name = `${slug || "lora"}${suffix}`;
  return OUTPUT_NAME_PATTERN.test(name) ? name : `lora${suffix}`;
}

/** @param {string} value */
export function isValidOutputName(value) {
  return OUTPUT_NAME_PATTERN.test(value);
}

/**
 * apps/lora-studio/workers/CONTRACTS.md "Epochs → steps": our contract counts epochs, ai-toolkit counts
 * optimiser steps. The backend never sends steps — the worker derives them — but the
 * Targets screen shows the number, and the deliverables view explains a checkpoint's
 * epoch, so the same arithmetic has to exist here too.
 *
 * @param {{ imageCount: number, params: { repeats: number, batch_size: number, epochs: number, save_every: number } }} input
 */
export function resolveSteps({ imageCount, params }) {
  const stepsPerEpoch = Math.ceil((imageCount * params.repeats) / params.batch_size);
  return {
    stepsPerEpoch,
    totalSteps: stepsPerEpoch * params.epochs,
    saveEverySteps: stepsPerEpoch * params.save_every,
  };
}
