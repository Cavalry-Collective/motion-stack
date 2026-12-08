// Test prompts written the way each family learned from its captions (specs/010-redesign
// FR-019, research R7): SDXL from Danbooru-style tags, Flux and Krea from prose. Pure —
// the service does the call.

/** @typedef {"tags" | "prose"} PromptStyle */

/** @param {string} family @returns {PromptStyle} */
export function promptStyleFor(family) {
  return family === "sdxl" ? "tags" : "prose";
}

export const PROMPT_SUGGESTION_SCHEMA = {
  title: "PromptSuggestion",
  type: "object",
  properties: { prompt: { type: "string" } },
  required: ["prompt"],
};

/** How many dataset captions the model sees: enough to match the dataset's vocabulary. */
export const CAPTION_SAMPLE_SIZE = 8;

/**
 * @param {{ family: string, type: string, triggerWord: string, captions: string[], idea?: string, description?: string, hasReference?: boolean }} input
 */
export function buildPromptSuggestionPrompt({ family, type, triggerWord, captions, idea, description, hasReference = false }) {
  const style = promptStyleFor(family);
  return [
    "Write one prompt for testing a freshly trained LoRA in a text-to-image model.",
    style === "tags"
      ? "Write comma-separated Danbooru-style tags: subject first, then framing, pose, setting and light. No sentences."
      : "Write one natural sentence: who, framing, pose, setting and light. No tags.",
    "Start with the trigger word exactly as given. Describe a new scene rather than repeating a caption.",
    "",
    `Trigger word: ${triggerWord}`,
    `LoRA type: ${type}`,
    `Style: ${style}`,
    ...(hasReference
      ? [
          "A reference photo is attached. Copy its pose, framing, camera angle, setting, clothing, expression and light.",
          "Ignore who is in it: never describe their face, hair, skin, body or identity. The LoRA's trigger word stands for the subject.",
        ]
      : []),
    ...(description
      ? [
          "The creator described the image they want. Keep everything they asked for and add nothing that contradicts it. Where it differs from the reference photo, the description wins.",
          `Description: ${description}`,
        ]
      : hasReference
        ? []
        : [`Idea: ${idea ?? "(none — choose a flattering, typical use)"}`]),
    "Captions from the training set:",
    ...(captions.length ? captions.map((caption) => `- ${caption}`) : ["- (none yet)"]),
  ].join("\n");
}

/**
 * The trigger word leads every test prompt (FR-019). A model that already led with it
 * is left alone; otherwise it is put first in the style's own separator.
 *
 * @param {{ prompt: string, triggerWord: string, family: string }} input
 */
export function withLeadingTrigger({ prompt, triggerWord, family }) {
  const text = prompt.trim();
  if (text.toLowerCase().startsWith(triggerWord.toLowerCase())) return text;
  if (promptStyleFor(family) === "tags") return `${triggerWord}, ${text}`;
  return `${triggerWord} ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}
