// Resolve a per-training-family prompt from Settings defaults, with a legacy
// single-key fallback so older rows keep working until re-saved.

// The families a target can carry, declared once in training/domain/checkpoints.js.
// Declaring them again here is how "krea" lingered as a prompt slot nothing could read.
/** @type {readonly string[]} */
export { CHECKPOINT_FAMILIES as TRAINING_FAMILIES } from "../../training/domain/checkpoints.js";

/**
 * @param {Record<string, unknown> | null | undefined} defaults
 * @param {string} baseKey  e.g. "planner_prompt" or "trigger_word_prompt"
 * @param {string} [family] defaults to sdxl (house training family)
 * @returns {string | null} non-empty template, or null to use the built-in
 */
export function promptForFamily(defaults, baseKey, family = "sdxl") {
  const specific = defaults?.[`${baseKey}_${family}`];
  if (typeof specific === "string" && specific.trim()) return specific;

  const legacy = defaults?.[baseKey];
  if (typeof legacy === "string" && legacy.trim()) return legacy;

  return null;
}
