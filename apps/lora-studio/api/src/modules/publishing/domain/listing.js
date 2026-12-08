// The Deliver step's listing draft — prompt, response schema, and normalisation. Pure,
// no I/O (apps/lora-studio/api/CLAUDE.md "Domain"); the Gemini call itself is a port
// (../../gemini/domain/gemini-port.js).
//
// The shape mirrors design/wizard-deliver.html: model name, description, tags,
// recommended parameters, example prompts.

export const MODEL_LISTING_SCHEMA = {
  title: "ModelListing",
  type: "object",
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    recommended: {
      type: "object",
      properties: {
        weight_range: { type: "string" },
        steps: { type: "integer" },
        cfg: { type: "number" },
        sampler: { type: "string" },
      },
      required: ["weight_range", "steps", "cfg", "sampler"],
    },
    example_prompts: { type: "array", items: { type: "string" } },
  },
  required: ["name", "description", "tags", "recommended", "example_prompts"],
};

/**
 * Default listing prompt. Settings may replace it wholesale; placeholders are filled
 * by {@link buildListingPrompt}.
 *
 * Placeholders: `{{name}}`, `{{type}}`, `{{trigger_word}}`, `{{description}}`,
 * `{{image_count}}`, `{{targets}}`, `{{sample_captions}}`, `{{recommended_weight}}`.
 */
export const DEFAULT_LISTING_PROMPT = `Draft a model listing for a LoRA.
Workflow name: {{name}}
Subject type: {{type}}
Trigger word: {{trigger_word}}
{{description}}
Trained on {{image_count}} images.
{{targets}}
{{sample_captions}}
{{recommended_weight}}
Requirements:
- Write clear Markdown.
- Explain what the LoRA learns.
- Mention the trigger word exactly.
- Mention strengths and intended use.
- Mention any important limitations if they are obvious.
- Do not exaggerate performance.
- Tags should be lowercase.
- example_prompts must begin with the trigger word.
- recommended.weight_range must be a range like "0.6-0.9".
- sampler must be a real sampler.
- Use realistic defaults appropriate for the target architecture.
Return only the required JSON.`;

/**
 * @param {{
 *   workflow: { name: string, type: string, triggerWord: string | null, description: string | null, recommendedWeight?: number | null },
 *   targets: { family: string, checkpointDisplay: string | null, checkpointId: string, params: Record<string, unknown> }[],
 *   imageCount: number,
 *   sampleCaptions: string[],
 *   template?: string | null,
 * }} input
 */
export function buildListingPrompt({ workflow, targets, imageCount, sampleCaptions, template }) {
  const targetLines = targets.map(
    (target) =>
      `- ${target.checkpointDisplay ?? target.checkpointId} (${target.family}), ` +
      `dim ${target.params?.network_dim} / alpha ${target.params?.alpha}, ${target.params?.epochs} epochs`,
  );
  const targetsBlock = targetLines.length ? `Trained targets:\n${targetLines.join("\n")}` : "";
  const captionsBlock = sampleCaptions.length
    ? `Example dataset captions:\n${sampleCaptions.map((caption) => `- ${caption}`).join("\n")}`
    : "";
  const descriptionBlock = workflow.description
    ? `Notes from the author: ${workflow.description}`
    : "";

  const weightBlock = workflow.recommendedWeight
    ? `The author tested it and recommends a LoRA weight of ${workflow.recommendedWeight}. Centre recommended.weight_range on it.`
    : "";

  const body = (template && template.trim()) || DEFAULT_LISTING_PROMPT;
  return body
    .replaceAll("{{name}}", workflow.name)
    .replaceAll("{{type}}", workflow.type)
    .replaceAll("{{trigger_word}}", workflow.triggerWord ?? "(none)")
    .replaceAll("{{description}}", descriptionBlock)
    .replaceAll("{{image_count}}", String(imageCount))
    .replaceAll("{{targets}}", targetsBlock)
    .replaceAll("{{sample_captions}}", captionsBlock)
    .replaceAll("{{recommended_weight}}", weightBlock)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Gemini answers a schema, not a contract — a missing or mistyped field would otherwise
 * reach the publish adapters. Everything is coerced to the shape the Deliver screen
 * renders, with the workflow's own values as the fallback.
 *
 * @param {Record<string, any>} draft
 * @param {{ name: string, triggerWord: string | null }} workflow
 */
export function normaliseListing(draft, workflow) {
  const recommended = draft?.recommended ?? {};
  return {
    name: typeof draft?.name === "string" && draft.name.trim() ? draft.name.trim() : workflow.name,
    description: typeof draft?.description === "string" ? draft.description.trim() : "",
    tags: Array.isArray(draft?.tags)
      ? [...new Set(draft.tags.filter((tag) => typeof tag === "string" && tag.trim()).map((tag) => tag.trim().toLowerCase()))]
      : [],
    recommended: {
      weight_range: typeof recommended.weight_range === "string" ? recommended.weight_range : "0.6-0.9",
      steps: Number.isFinite(recommended.steps) ? Math.round(recommended.steps) : 30,
      cfg: Number.isFinite(recommended.cfg) ? recommended.cfg : 7,
      sampler: typeof recommended.sampler === "string" ? recommended.sampler : "dpmpp_2m_karras",
    },
    example_prompts: Array.isArray(draft?.example_prompts)
      ? draft.example_prompts.filter((prompt) => typeof prompt === "string" && prompt.trim()).map((prompt) => prompt.trim())
      : [],
    trigger_word: workflow.triggerWord,
  };
}

/**
 * The snippet a user pastes into a prompt box to load the LoRA
 * (design/wizard-deliver.html). Written here rather than in the frontend so the weight
 * matches the listing's own recommendation.
 *
 * @param {{ outputName: string, triggerWord: string | null, weight?: number }} input
 */
export function buildPromptSnippet({ outputName, triggerWord, weight = 0.8 }) {
  return `<lora:${outputName}:${weight}>${triggerWord ? ` ${triggerWord}` : ""}`;
}

/**
 * The hosts a destination's model pages live on. Neither site
 * has an upload API (research R3), so the creator pastes the published page back, and a
 * link from another site must not mark this one as published.
 */
export const DESTINATION_HOSTS = {
  civitai: ["civitai.com", "civitai.green"],
  tensorart: ["tensor.art"],
};

const DESTINATION_SITES = { civitai: "civitai", tensorart: "tensor.art" };

/**
 * Why a pasted link is refused. The code is stable so the screen can say it in the
 * creator's language; the message is the English fallback.
 *
 * @param {string} destination
 * @param {string} url
 * @returns {{ code: "not_a_link" | "not_web" | "wrong_site", message: string } | null} null when the link belongs to the site
 */
export function destinationUrlProblem(destination, url) {
  const site = DESTINATION_SITES[destination];
  let host;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { code: "not_web", message: `That is not a web link to ${site}.` };
    host = parsed.hostname.toLowerCase();
  } catch {
    return { code: "not_a_link", message: "That is not a link." };
  }
  const belongs = DESTINATION_HOSTS[destination].some((each) => host === each || host.endsWith(`.${each}`));
  return belongs ? null : { code: "wrong_site", message: `That link is not on ${site}. Paste the link to your model's page there.` };
}
