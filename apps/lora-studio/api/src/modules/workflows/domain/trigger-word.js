// Trigger-word generation: prompt template, schema, and normalisation for a
// Gemini-invented LoRA activation token. Family-agnostic (same rules for SDXL /
// Flux / Krea). Pure — no I/O.

export const TRIGGER_WORD_SCHEMA = {
  title: "TriggerWord",
  type: "object",
  properties: {
    trigger_word: { type: "string" },
  },
  required: ["trigger_word"],
};

/**
 * Default system prompt. Settings may replace it wholesale; placeholders are
 * filled by {@link buildTriggerWordPrompt}.
 *
 * Placeholders: `{{name}}`, `{{type}}`, `{{description}}`.
 */
export const DEFAULT_TRIGGER_WORD_PROMPT = `You generate activation tokens for LoRA training.
Rules:
- Invent a unique token that is unlikely to exist in the base model vocabulary.
- Prefer 5–12 lowercase letters.
- Digits and a single underscore are allowed if they improve uniqueness.
- Do not use common words, names, brands, places, celebrities, existing fictional characters, or copyrighted titles.
- No spaces, punctuation, hyphens, or multiple words.
- Easy to type and pronounce.
- The token will be prepended to every training caption.
Type-specific guidance:
- Character: optional generic suffix (_person, _man, _woman) is acceptable if helpful.
- Clothing, object, location, expression, pose, camera angle: use only the invented token. Do not append words like style, clothing, pose, location, object or similar.
Workflow name: {{name}}
LoRA type: {{type}}
Description: {{description}}
Return JSON only.
{
  "trigger_word": "..."
}`;

/**
 * @param {{ name: string, type: string, description?: string | null, template?: string | null }} input
 */
export function buildTriggerWordPrompt({ name, type, description, template }) {
  const body = (template && template.trim()) || DEFAULT_TRIGGER_WORD_PROMPT;
  return body
    .replaceAll("{{name}}", name.trim() || "(unnamed)")
    .replaceAll("{{type}}", type)
    .replaceAll("{{description}}", (description && description.trim()) || "(none)");
}

/**
 * Force the invented token into the shape captions and filenames can rely on:
 * lowercase, [a-z0-9_], collapsed underscores, length-capped.
 *
 * @param {string} raw
 * @returns {string | null} null when nothing usable remains
 */
export function normalizeTriggerWord(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 32);
  return cleaned.length >= 3 ? cleaned : null;
}
