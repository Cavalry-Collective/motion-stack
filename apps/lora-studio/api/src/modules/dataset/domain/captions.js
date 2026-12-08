// Caption styles and prompt/compose rules (specs/002-wrapper-api/spec.md "chunk B
// scope"; design/wizard-captions.html "Caption style" select). Type-specific
// guidance follows public LoRA training practice: caption what should stay
// *flexible*; leave what the LoRA should own uncaptioned. Pure — no I/O.

export const CAPTION_STYLES = ["natural_language", "danbooru", "trigger_only"];
export const CAPTION_SCOPES = ["all", "missing"];

/** Keys that Settings stores under `defaults` for per-type caption guidance (legacy). */
export const CAPTION_PROMPT_DEFAULT_KEYS = {
  character: "caption_prompt_character",
  clothing: "caption_prompt_clothing",
  expression: "caption_prompt_expression",
  pose: "caption_prompt_pose",
  camera_angle: "caption_prompt_camera_angle",
  object: "caption_prompt_object",
  location: "caption_prompt_location",
};

/**
 * Settings keys by training family — one key per family in the checkpoint catalog.
 */
export const CAPTION_FAMILY_PROMPT_KEYS = {
  sdxl: "caption_prompt_sdxl",
  flux: "caption_prompt_flux",
  krea: "caption_prompt_krea",
};

/** @deprecated Prefer CAPTION_FAMILY_PROMPT_KEYS; kept for older Settings rows. */
export const CAPTION_STYLE_PROMPT_KEYS = {
  natural_language: "caption_prompt_natural_language",
  danbooru: "caption_prompt_danbooru",
};

/** The two caption forms this app knows. */
const DANBOORU_TAG_GUIDANCE = [
  "Write concise comma-separated tags.",
  "Use common Danbooru-style vocabulary whenever possible.",
  "Describe only visible attributes.",
  "Prefer tags over sentences.",
  "Avoid unnecessary detail.",
  "Do not explain or narrate.",
].join("\n");

const NATURAL_LANGUAGE_GUIDANCE = [
  "Write one natural-language sentence.",
  "Describe the visible image using fluent prose.",
  "Prefer complete phrases over keyword lists.",
  "Usually 12–30 words.",
  "Do not narrate beyond what is visible.",
].join("\n");

/**
 * Which of the two forms each family's caption takes. SDXL learns from tags, Flux from
 * prose — which is why the family has to be known before captioning runs. This drives
 * both halves of a caption: the instruction the model is given, and which field of its
 * answer becomes the stored caption.
 */
export const CAPTION_FAMILY_FORM = {
  sdxl: "tags",
  // Krea is a Flux derivative, so it captions the same way.
  krea: "prose",
  flux: "prose",
};

const GUIDANCE_BY_FORM = { tags: DANBOORU_TAG_GUIDANCE, prose: NATURAL_LANGUAGE_GUIDANCE };

/** Default caption guidance by training family (shown in Settings). */
export const DEFAULT_CAPTION_FAMILY_GUIDANCE = Object.fromEntries(
  Object.entries(CAPTION_FAMILY_FORM).map(([family, form]) => [family, GUIDANCE_BY_FORM[form]]),
);

/** @deprecated Prefer DEFAULT_CAPTION_FAMILY_GUIDANCE */
export const DEFAULT_CAPTION_STYLE_GUIDANCE = {
  natural_language: DEFAULT_CAPTION_FAMILY_GUIDANCE.flux,
  danbooru: DEFAULT_CAPTION_FAMILY_GUIDANCE.sdxl,
};

/**
 * Default per-type guidance: caption what should remain controllable; leave the
 * learned concept to the trigger. Settings can override via `defaults.caption_prompt_<type>`.
 */
export const DEFAULT_CAPTION_TYPE_GUIDANCE = {
  character: [
    "Describe only the attributes that should remain editable.",
    "Caption:",
    "- expression",
    "- pose",
    "- camera angle",
    "- framing",
    "- clothing",
    "- accessories",
    "- background",
    "- lighting",
    "Do not describe:",
    "- identity",
    "- face shape",
    "- hair",
    "- eye colour",
    "- body shape",
    "- person name",
    "The trigger represents the character.",
  ].join("\n"),
  clothing: [
    "Describe the garment completely.",
    "Include:",
    "- garment type",
    "- colours",
    "- materials",
    "- patterns",
    "- fit",
    "- sleeves",
    "- length",
    "- visible details",
    "Keep the wearer generic.",
    "Do not describe identity.",
    "Background and lighting may be described.",
  ].join("\n"),
  expression: [
    "Describe the facial expression precisely.",
    "Include:",
    "- emotion",
    "- intensity",
    "- mouth",
    "- eyes",
    "- eyebrows",
    "Do not describe identity.",
    "Pose, clothing and background may be included.",
  ].join("\n"),
  pose: [
    "Describe the body configuration.",
    "Include:",
    "- body position",
    "- limb positions",
    "- gesture",
    "- orientation",
    "Do not describe identity.",
    "Only describe clothing when useful context.",
  ].join("\n"),
  camera_angle: [
    "Describe the composition.",
    "Include:",
    "- viewpoint",
    "- framing",
    "- crop",
    "- focal distance",
    "- camera angle",
    "Do not describe identity.",
    "Other visible attributes may be included.",
  ].join("\n"),
  object: [
    "Describe the object.",
    "Include:",
    "- shape",
    "- material",
    "- colour",
    "- viewpoint",
    "- scale",
    "- surrounding context",
    "Avoid artistic style unless it is part of the concept.",
  ].join("\n"),
  location: [
    "Describe the environment.",
    "Include:",
    "- location",
    "- architecture",
    "- weather",
    "- season",
    "- time of day",
    "- lighting",
    "- atmosphere",
    "Do not invent characters.",
    "People may be mentioned only as background context.",
  ].join("\n"),
};

export const ITEM_CAPTION_SCHEMA = {
  title: "ItemCaption",
  type: "object",
  properties: {
    description: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["description", "tags"],
};

/**
 * "Trigger word only" never calls Gemini at all — there is nothing for it to describe.
 * @param {"natural_language" | "danbooru" | "trigger_only"} style
 */
export function needsGemini(style) {
  return style !== "trigger_only";
}

/**
 * Resolve the type guidance string: Settings override, then the built-in default.
 *
 * @param {{ type?: string | null, defaults?: Record<string, unknown> | null }} input
 */
export function captionTypeGuidance({ type, defaults }) {
  const key = type && CAPTION_PROMPT_DEFAULT_KEYS[type];
  const override = key && defaults && typeof defaults[key] === "string" ? defaults[key].trim() : "";
  if (override) return override;
  return DEFAULT_CAPTION_TYPE_GUIDANCE[type] ?? DEFAULT_CAPTION_TYPE_GUIDANCE.character;
}

/**
 * The caption form for a training family, honouring an operator's Settings override.
 *
 * Keyed on the family the workflow trains, which is chosen at the Start step — the
 * caption has to match the architecture that will learn from it, and Targets is four
 * steps too late to ask (specs/005-choose-training-family).
 *
 * @param {{
 *   family: "sdxl" | "flux" | "krea",
 *   defaults?: Record<string, unknown> | null,
 * }} input
 */
export function captionFamilyGuidance({ family, defaults }) {
  const familyKey = CAPTION_FAMILY_PROMPT_KEYS[family];
  const familyOverride =
    familyKey && defaults && typeof defaults[familyKey] === "string"
      ? defaults[familyKey].trim()
      : "";
  if (familyOverride) return familyOverride;

  // Legacy style keys (natural_language / danbooru tabs from an earlier Settings cut).
  const legacyKey = CAPTION_STYLE_PROMPT_KEYS[family === "sdxl" ? "danbooru" : "natural_language"];
  const legacyOverride =
    legacyKey && defaults && typeof defaults[legacyKey] === "string"
      ? defaults[legacyKey].trim()
      : "";
  if (legacyOverride) return legacyOverride;

  return (
    DEFAULT_CAPTION_FAMILY_GUIDANCE[family] ?? DEFAULT_CAPTION_FAMILY_GUIDANCE.flux
  );
}

/**
 * `hasImage` says whether the caller is attaching the generated image alongside this
 * prompt. It changes what the instruction *is*: with the image the model reports what it
 * sees, and the edit instruction drops to background context, because an edit Qwen only
 * half-applied must be captioned as it actually came out. Without it — an item whose
 * generation failed, so there is nothing to look at — the intended edit is all there is.
 *
 * @param {{
 *   item: { label: string | null, slotId: string | null, id: string, instruction: string | null },
 *   family: "sdxl" | "flux" | "krea",
 *   type?: string | null,
 *   typeGuidance?: string | null,
 *   defaults?: Record<string, unknown> | null,
 *   hasImage?: boolean,
 * }} input
 */
export function buildCaptionPrompt({ item, family, type, typeGuidance, defaults, hasImage = false }) {
  const styleInstruction = captionFamilyGuidance({ family, defaults });

  const guidance =
    (typeGuidance && typeGuidance.trim()) ||
    captionTypeGuidance({ type, defaults });

  // Only a planned item has a slot, and only then is its label the plan's axis:value
  // combo (planner.js `combo.map`), e.g. "viewpoint: 3/4 · expression: laugh" — the same
  // target the edit instruction was written to hit. Stating it as attributes tells the
  // model these words are things to look for, not just an identifier. An uploaded item's
  // label is the file's name (upload-items.js), which is neither a slot nor a set of
  // planned attributes, so neither line is written for one.
  const slot = item.slotId ? (item.label ?? item.slotId) : null;
  const targetAttributes = item.slotId ? item.label : null;

  const framing = hasImage
    ? [
        `Caption the attached image for a ${type ?? "character"} LoRA training dataset.`,
        slot ? `It fills the slot "${slot}".` : null,
        "Describe only what is visible in the attached image.",
        targetAttributes
          ? `It was planned to show these attributes — describe them if the image shows them, and describe the image itself where they disagree: ${targetAttributes}`
          : null,
        item.instruction
          ? `It was generated with this edit instruction, which the model may not have applied in full — where they disagree, describe the image, not the instruction: ${item.instruction}`
          : null,
      ]
    : [
        slot
          ? `Caption image slot "${slot}" for a ${type ?? "character"} LoRA training dataset.`
          : `Caption the image "${item.label ?? item.id}" for a ${type ?? "character"} LoRA training dataset.`,
        targetAttributes ? `The image was planned to show these attributes: ${targetAttributes}` : null,
        item.instruction ? `The image was generated with this edit instruction: ${item.instruction}` : null,
      ];

  return [
    ...framing,
    "What to caption:",
    guidance,
    // Labelled and last, because the two blocks are both operator-editable and a per-type
    // prompt has been seen to prescribe a form of its own ("Natural language for
    // Flux-style…"), which silently captioned SDXL datasets as prose. Type guidance says
    // what to look at; the family says how to write it, and has to win outright.
    "How to write it — this is the required output format for `description`, and it overrides any style the guidance above suggests:",
    styleInstruction,
    "Do not include the trigger word in the description — it is prepended separately.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The caption text to store, out of the two fields the model answers with.
 *
 * The form the family trains on decides which one: a tag family's caption *is* the tag
 * list, and asking for tags while storing `description` is what shipped an SDXL dataset
 * with 36 empty captions and 36 full tag arrays — the model read `description` as the
 * prose slot the instruction had just told it not to write. A prose family reads the
 * other way round, and falls back to the tags rather than storing nothing at all.
 *
 * @param {{ description?: string, tags?: string[], family?: string }} answer
 */
function captionText({ description, tags = [], family }) {
  const prose = String(description ?? "").trim();
  const tagList = tags.filter((tag) => String(tag ?? "").trim()).join(", ");
  return CAPTION_FAMILY_FORM[family] === "tags" ? tagList || prose : prose || tagList;
}

/**
 * The trigger word always leads the caption (design/wizard-captions.html "Keep the
 * trigger word first") — a rule our own code enforces rather than trusting the model to
 * remember it, so it never drifts out of the response.
 *
 * @param {{
 *   triggerWord: string | null,
 *   description?: string,
 *   tags?: string[],
 *   family?: string,
 *   style: "natural_language" | "danbooru" | "trigger_only",
 * }} input
 */
export function composeCaption({ triggerWord, description, tags, family, style }) {
  const text = style === "trigger_only" ? "" : captionText({ description, tags, family });
  if (!text) {
    return triggerWord ?? "";
  }
  // The stored caption is the model's words alone. The trigger word is prepended when the
  // training zip is built (dataset-zip.js `captionWithTrigger`), which is the only place
  // that has to satisfy the worker's "trigger first" rule — and the only place where the
  // word is guaranteed to exist, since Trigger word is a later step than Caption
  // (review round 20). Baking it in here captioned against whatever the word happened to
  // be at the time, or against nothing at all.
  return text;
}
