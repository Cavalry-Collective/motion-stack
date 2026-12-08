import { DEFAULT_CLOTHING_MODE } from "./workflow.js";

/**
 * What a character LoRA's images wear (workflow `clothingMode`). The base layer is a game-style
 * outfit: plain fitted athletic wear in the subject's own skin tone, so the dataset
 * teaches the person and their build and no garment colour trains into the trigger word.
 * It stays opaque with visible seams and hems, so it always reads as clothing. Other types keep the reference's clothing, because there clothing
 * is either the concept itself or part of the scene.
 */
const BASE_LAYER =
  "plain, opaque, fitted athletic wear matching the subject's skin tone: a tank top and shorts, with clearly visible seams and hems, and no logos, patterns, text or accessories";

const BASE_LAYER_GUARD =
  "The tank top and shorts stay on and opaque in every image: never remove them and never make them transparent.";

/**
 * The clothing every image of this workflow wears, or null when the reference's clothing
 * stays.
 *
 * @param {{ type: string, clothingMode?: string | null, clothingDescription?: string | null }} workflow
 * @returns {string | null}
 */
export function clothingTarget(workflow) {
  if (workflow.type !== "character") return null;
  const mode = workflow.clothingMode ?? DEFAULT_CLOTHING_MODE;
  if (mode === "keep") return null;
  return mode === "custom" && workflow.clothingDescription?.trim() ? workflow.clothingDescription.trim() : BASE_LAYER;
}

/**
 * The planner rule for the clothing, appended after substitution like the prune rule, so
 * a customised `planner_prompt` cannot lose it. It covers every planned image, close-ups
 * included.
 *
 * @returns {string | null}
 */
export function clothingRule(workflow) {
  const target = clothingTarget(workflow);
  if (!target) return null;
  return [
    "CLOTHING. Every image of this character, close-ups and head shots included, wears the same clothing:",
    `${target}.`,
    `In every edit instruction, add the sentence "Change the clothing to ${target}."`,
    "unless the selected reference already shows exactly that clothing, and leave clothing out of the Keep sentence.",
    "This overrides the rules above about keeping clothing unchanged. Keep identity, face, hair, skin texture and body proportions exactly as they are.",
    ...(target === BASE_LAYER ? [BASE_LAYER_GUARD] : []),
    "A reference that does not already wear this clothing must not be reused unchanged: plan it as an edit.",
  ].join("\n");
}

const CLOTHING_SENTENCE = /Change the clothing to [^.]*\.\s*/g;

/**
 * An edit instruction that wears exactly the workflow's clothing. The planner is asked to
 * write the clothing into every instruction but does not always, and a hand edit or a
 * clothing change after planning leaves it out or out of date, so the set came back in
 * mixed outfits. Any clothing sentence already there is replaced by the current one.
 *
 * @param {{ type: string, clothingMode?: string | null, clothingDescription?: string | null }} workflow
 * @param {string | null} instruction
 * @returns {string | null}
 */
export function dressedInstruction(workflow, instruction) {
  if (workflow.type !== "character" || !instruction) return instruction;
  const target = clothingTarget(workflow);
  // The current sentence goes first, whole: a custom description may hold full stops.
  const withoutCurrent = target ? instruction.replaceAll(`Change the clothing to ${target}.`, "") : instruction;
  const rest = withoutCurrent
    .replace(CLOTHING_SENTENCE, "")
    .replace(BASE_LAYER_GUARD, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!target) return rest || null;
  const guard = target === BASE_LAYER ? ` ${BASE_LAYER_GUARD}` : "";
  return `Change the clothing to ${target}.${guard}${rest ? ` ${rest}` : ""}`;
}

/**
 * The edit that dresses the reference photo itself, so the one real photo in the set
 * wears the same clothing as the rest. Null when the reference's clothing stays.
 *
 * @returns {string | null}
 */
export function referenceClothingInstruction(workflow) {
  const target = clothingTarget(workflow);
  if (!target) return null;
  const change = `Change the clothing to ${target}.`;
  const guard = target === BASE_LAYER ? ` ${BASE_LAYER_GUARD}` : "";
  return `${change}${guard} Keep the person's identity, facial features, skin texture, body proportions, hairstyle, pose, framing, lighting and background unchanged.`;
}
