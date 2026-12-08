// Recommended Settings → defaults values, grounded in common LoRA practice
// (kohya / OneTrainer / Fantasio / Flux-SDXL community guides, 2024–2026):
//   · 20–30 images for character LoRAs; diversity over quantity
//   · SDXL at 1024; the training recipe itself lives in training-params FAMILY_DEFAULTS
//   · Trigger: invented uncommon token, not real names
//   · Captions: leave identity uncaptioned for characters; caption variables
// Pure data — no I/O. Merged under stored defaults on read so Settings shows
// filled fields until the operator edits them.

import { DEFAULT_GEMINI_MODEL, DEFAULT_PLANNER_PROVIDER } from "../../gemini/domain/gemini-port.js";
import {
  DEFAULT_CAPTION_FAMILY_GUIDANCE,
  DEFAULT_CAPTION_TYPE_GUIDANCE,
} from "../../dataset/domain/captions.js";
import { DEFAULT_FIDELITY_PROMPT } from "../../dataset/domain/fidelity.js";
import { DEFAULT_EDIT_NEGATIVE } from "../../dataset/domain/qwen-edit-job.js";
import { DEFAULT_LISTING_PROMPT } from "../../publishing/domain/listing.js";
import {
  DEFAULT_PLANNER_PROMPT,
  DEFAULT_PLANNER_TYPE_GUIDANCE,
} from "../../workflows/domain/planner.js";
import { DEFAULT_TRIGGER_WORD_PROMPT } from "../../workflows/domain/trigger-word.js";
import { FAMILY_DEFAULTS } from "../../training/domain/training-params.js";
import { builtinAxesCatalog } from "./axes-catalog.js";

/** @type {Record<string, string | number | object>} */
export const RECOMMENDED_DEFAULTS = {
  // Generate dataset (image count comes from axis product, not a separate size)
  edit_model: "qwen-image-edit-2511-int8-lightning-8step",
  image_size: "1024",
  // Anti-drift negative for every dataset edit; also what enables Qwen's true CFG
  // (modules/dataset/domain/qwen-edit-job.js DEFAULT_EDIT_NEGATIVE on why).
  edit_negative: DEFAULT_EDIT_NEGATIVE,
  // Post-generation identity gate (modules/dataset/domain/fidelity.js).
  fidelity_prompt: DEFAULT_FIDELITY_PROMPT,
  // Per-type coverage axes (values operators can edit in Settings)
  axes_catalog: builtinAxesCatalog(),
  // Which implementation serves the planner/caption/listing port. Grok by default —
  // Gemini's safety filters refuse a share of ordinary dataset prompts
  // (../../gemini/repo/provider-router.gemini.js).
  planner_provider: DEFAULT_PLANNER_PROVIDER,
  planner_model: DEFAULT_GEMINI_MODEL,
  // Shared planner shell + per-LoRA-type preservation blocks (not per SDXL/Flux).
  planner_prompt: DEFAULT_PLANNER_PROMPT,
  // Legacy family keys still seed the same base so older Settings rows keep working.
  planner_prompt_sdxl: DEFAULT_PLANNER_PROMPT,
  planner_prompt_flux: DEFAULT_PLANNER_PROMPT,
  planner_prompt_krea: DEFAULT_PLANNER_PROMPT,
  planner_type_character: DEFAULT_PLANNER_TYPE_GUIDANCE.character,
  planner_type_clothing: DEFAULT_PLANNER_TYPE_GUIDANCE.clothing,
  planner_type_expression: DEFAULT_PLANNER_TYPE_GUIDANCE.expression,
  planner_type_pose: DEFAULT_PLANNER_TYPE_GUIDANCE.pose,
  planner_type_camera_angle: DEFAULT_PLANNER_TYPE_GUIDANCE.camera_angle,
  planner_type_object: DEFAULT_PLANNER_TYPE_GUIDANCE.object,
  planner_type_location: DEFAULT_PLANNER_TYPE_GUIDANCE.location,

  // Trigger word — same template seeded per family until operators customise.
  trigger_word_prompt: DEFAULT_TRIGGER_WORD_PROMPT,
  trigger_word_prompt_sdxl: DEFAULT_TRIGGER_WORD_PROMPT,
  trigger_word_prompt_flux: DEFAULT_TRIGGER_WORD_PROMPT,
  trigger_word_prompt_krea: DEFAULT_TRIGGER_WORD_PROMPT,

  // Captions by training mode (Settings tabs: SDXL | Flux | Krea)
  caption_prompt_sdxl: DEFAULT_CAPTION_FAMILY_GUIDANCE.sdxl,
  caption_prompt_flux: DEFAULT_CAPTION_FAMILY_GUIDANCE.flux,
  caption_prompt_krea: DEFAULT_CAPTION_FAMILY_GUIDANCE.krea,
  // Legacy style / type keys so older Settings rows still merge cleanly
  caption_prompt_natural_language: DEFAULT_CAPTION_FAMILY_GUIDANCE.flux,
  caption_prompt_danbooru: DEFAULT_CAPTION_FAMILY_GUIDANCE.sdxl,
  caption_prompt_character: DEFAULT_CAPTION_TYPE_GUIDANCE.character,
  caption_prompt_clothing: DEFAULT_CAPTION_TYPE_GUIDANCE.clothing,
  caption_prompt_expression: DEFAULT_CAPTION_TYPE_GUIDANCE.expression,
  caption_prompt_pose: DEFAULT_CAPTION_TYPE_GUIDANCE.pose,
  caption_prompt_camera_angle: DEFAULT_CAPTION_TYPE_GUIDANCE.camera_angle,
  caption_prompt_object: DEFAULT_CAPTION_TYPE_GUIDANCE.object,
  caption_prompt_location: DEFAULT_CAPTION_TYPE_GUIDANCE.location,

  // Deliver — model listing draft (CivitAI-style copy)
  listing_prompt: DEFAULT_LISTING_PROMPT,

  // Training — the per-family character-LoRA recipe (Settings → Training, one tab per
  // family). FAMILY_DEFAULTS is the single source; this only surfaces it so the form is
  // filled before an operator has saved anything.
  training_params_sdxl: FAMILY_DEFAULTS.sdxl,
  training_params_flux: FAMILY_DEFAULTS.flux,
  training_params_krea: FAMILY_DEFAULTS.krea,
  // Superseded by the per-family recipes above; still accepted so an older stored row
  // merges cleanly.
  save_every: 2,
  tensorart_probe_model: "603802101223697353",
};

/**
 * Stored defaults win over recommendations; missing keys get the recommended value
 * so Settings always shows a complete, best-practice form.
 *
 * The training recipes fill field by field rather than key by key. A row that stores only
 * the two values an operator changed would otherwise render as a form with two filled
 * boxes and nine empty ones, which reads as "unset" when the run will in fact use the
 * house default for every blank (training-params.js `paramsFromSettings`).
 *
 * @param {Record<string, unknown> | null | undefined} stored
 */
export function withRecommendedDefaults(stored) {
  const merged = { ...RECOMMENDED_DEFAULTS, ...(stored ?? {}) };

  for (const [family, recipe] of Object.entries(FAMILY_DEFAULTS)) {
    const key = `training_params_${family}`;
    const storedRecipe = stored?.[key];
    merged[key] = { ...recipe, ...(typeof storedRecipe === "object" && storedRecipe ? storedRecipe : {}) };
  }
  return merged;
}

/**
 * Keys Settings offers "Reset to recommended" for: every prompt the form edits, and each
 * family's training recipe. The legacy aliases (planner_prompt_<family>, the bare
 * trigger_word_prompt, the caption style keys) are left out because the form never edits
 * them directly.
 */
const RESETTABLE_KEY = /^(planner_prompt|planner_type_\w+|trigger_word_prompt_\w+|caption_prompt_(?!natural_language$|danbooru$)\w+|listing_prompt|training_params_\w+)$/;

/**
 * The recommended value for each resettable key. It travels beside the merged defaults
 * because, once an operator has saved their own text, the merged view no longer carries
 * the recommendation, and the client has no other copy of it.
 */
export function recommendedForReset() {
  return Object.fromEntries(Object.entries(RECOMMENDED_DEFAULTS).filter(([key]) => RESETTABLE_KEY.test(key)));
}
