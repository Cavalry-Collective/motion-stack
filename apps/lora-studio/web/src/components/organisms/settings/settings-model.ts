import type { SettingsSection } from "@/lib/routes";
import { resolveEditModel } from "@/services/dataset";
import { ApiError } from "@/services/api-error";
import type {
  AxesCatalog,
  EndpointName,
  PlannerProvider,
  Settings,
  SettingsPatch,
  TokenName,
  TokenTestResult,
} from "@/services/settings";
import { ENDPOINT_NAMES, TOKEN_NAMES, TOKEN_TEST_REASONS } from "@/services/settings";
import { WORKFLOW_TYPES } from "@/services/workflows";
import type { WorkflowType } from "@/services/workflows";

import { builtinAxesCatalog, normalizeAxesCatalog } from "../wizard/plan-model";

/**
 * The Settings screen's pure rules: the masked-value display, the draft/dirty
 * bookkeeping behind its page-level Cancel/Save, and the password form's own
 * validation (design/settings.html).
 */

/** Training families that own per-model trigger / caption prompts (mirrors FAMILIES). */
// Mirrors the checkpoint catalog: a family with no checkpoint cannot be trained,
// so it gets no prompt slot.
export const TRAINING_FAMILIES = ["sdxl", "flux", "krea"] as const;
export type TrainingFamily = (typeof TRAINING_FAMILIES)[number];

/**
 * Studio defaults the Settings UI can edit, plus `save_every`, seeded from the API only
 * so an older stored row still round-trips. Image size is not a setting: dataset images
 * use the family's training resolution.
 */
export type GenerationDefaultsDraft = Record<
  | "edit_model"
  | "save_every"
  | "planner_provider"
  | "planner_model"
  | "tensorart_probe_model",
  string
>;

/** Gemini prompt templates — trigger, planner, caption, and deliver listing. */
export type PromptsDraft = {
  /** Legacy single keys — still read when family keys empty on older rows. */
  trigger_word_prompt: string;
  /** Shared planner shell (Change… / Keep… + placeholders). */
  planner_prompt: string;
  trigger_word_prompt_sdxl: string;
  trigger_word_prompt_flux: string;
  trigger_word_prompt_krea: string;
  planner_prompt_sdxl: string;
  planner_prompt_flux: string;
  planner_prompt_krea: string;
  planner_type_character: string;
  planner_type_clothing: string;
  planner_type_expression: string;
  planner_type_pose: string;
  planner_type_camera_angle: string;
  planner_type_object: string;
  planner_type_location: string;
  caption_prompt_sdxl: string;
  caption_prompt_flux: string;
  caption_prompt_krea: string;
  caption_prompt_character: string;
  caption_prompt_clothing: string;
  caption_prompt_expression: string;
  caption_prompt_pose: string;
  caption_prompt_camera_angle: string;
  caption_prompt_object: string;
  caption_prompt_location: string;
  /** Deliver listing draft prompt (not per-family). */
  listing_prompt: string;
};

/**
 * The training recipe, one per family (Settings → Training tabs). Held as strings because
 * these are form fields; `buildSettingsPatch` is the single place they become numbers.
 */
export const TRAINING_NUMERIC_KEYS = [
  "epochs",
  "repeats",
  "lr",
  "network_dim",
  "alpha",
  "resolution",
  "batch_size",
  "save_every",
] as const;

export const TRAINING_CHOICE_KEYS = ["scheduler", "optimizer", "precision"] as const;

export type TrainingNumericKey = (typeof TRAINING_NUMERIC_KEYS)[number];

/**
 * The worker's bounds for each numeric field — the same ones training.dtos.js enforces,
 * so a value the API would reject is caught when the field is left, not after Save.
 */
export const TRAINING_PARAM_BOUNDS: Record<TrainingNumericKey, { min: number; max: number; integer: boolean }> = {
  epochs: { min: 1, max: 200, integer: true },
  repeats: { min: 1, max: 100, integer: true },
  lr: { min: 0.0000001, max: 0.01, integer: false },
  network_dim: { min: 1, max: 256, integer: true },
  alpha: { min: 1, max: 256, integer: true },
  resolution: { min: 256, max: 1536, integer: true },
  batch_size: { min: 1, max: 16, integer: true },
  save_every: { min: 1, max: 50, integer: true },
};

/** Numeric fields a blank leaves to the app: repeats then comes from the step budget. */
export const TRAINING_AUTO_KEYS: readonly TrainingNumericKey[] = ["repeats"];

/** `range`: blank, not a number, or outside the bounds. `over_epochs`: save_every > epochs. */
export type TrainingParamError = "range" | "over_epochs";

/** What is wrong with each numeric field of one family's recipe; an empty object when nothing is. */
export function trainingParamErrors(params: TrainingParamsDraft): Partial<Record<TrainingNumericKey, TrainingParamError>> {
  const errors: Partial<Record<TrainingNumericKey, TrainingParamError>> = {};
  for (const key of TRAINING_NUMERIC_KEYS) {
    const raw = params[key].trim();
    if (raw === "" && TRAINING_AUTO_KEYS.includes(key)) continue;
    const value = Number(raw);
    const bounds = TRAINING_PARAM_BOUNDS[key];
    if (
      raw === "" ||
      !Number.isFinite(value) ||
      (bounds.integer && !Number.isInteger(value)) ||
      value < bounds.min ||
      value > bounds.max
    ) {
      errors[key] = "range";
    }
  }
  if (!errors.save_every && !errors.epochs && Number(params.save_every) > Number(params.epochs)) {
    errors.save_every = "over_epochs";
  }
  return errors;
}

/**
 * The training fields a rejected save named, read from VALIDATION_FAILED details such as
 * `defaults.training_params_sdxl.epochs`. Anything else is left for the generic message.
 */
export function trainingFieldsFromDetails(
  details: readonly { field: string }[],
): { family: TrainingFamily; key: TrainingNumericKey }[] {
  return details.flatMap(({ field }) => {
    const match = /^defaults\.training_params_(\w+)\.(\w+)$/.exec(field);
    if (!match) return [];
    const [, family, key] = match;
    if (!TRAINING_FAMILIES.includes(family as TrainingFamily)) return [];
    if (!TRAINING_NUMERIC_KEYS.includes(key as TrainingNumericKey)) return [];
    return [{ family: family as TrainingFamily, key: key as TrainingNumericKey }];
  });
}

/**
 * The family's recommended recipe as form strings, or null when the server sent none
 * (an older backend). Reset fills the draft with it; Save still decides.
 */
export function recommendedTrainingParamsDraft(settings: Settings, family: TrainingFamily): TrainingParamsDraft | null {
  const recommended = settings.recommended?.[trainingParamsSettingsKey(family)];
  if (!recommended || typeof recommended !== "object") return null;
  return trainingParamsDraftFrom(recommended);
}

/** The recommended text for one prompt, or null when the server sent none. */
export function recommendedPrompt(settings: Settings, key: keyof PromptsDraft): string | null {
  const value = settings.recommended?.[key];
  return typeof value === "string" ? value : null;
}

export type TrainingParamsDraft = Record<
  (typeof TRAINING_NUMERIC_KEYS)[number] | (typeof TRAINING_CHOICE_KEYS)[number] | "sample_prompt",
  string
>;

export function trainingParamsSettingsKey(family: TrainingFamily): `training_params_${TrainingFamily}` {
  return `training_params_${family}`;
}

/** The blank draft the form holds before the first load resolves. */
export function emptyTrainingParamsDrafts(): Record<TrainingFamily, TrainingParamsDraft> {
  return Object.fromEntries(
    TRAINING_FAMILIES.map((family) => [family, trainingParamsDraftFrom(null)]),
  ) as Record<TrainingFamily, TrainingParamsDraft>;
}

export type DefaultsDraft = GenerationDefaultsDraft &
  PromptsDraft & {
    axes_catalog: AxesCatalog;
    training_params: Record<TrainingFamily, TrainingParamsDraft>;
  };

/**
 * Fields still seeded from the API for shape parity; never dirty or PATCHed from Settings.
 * `save_every` is one of them now: the Training section edits it per family, inside
 * `training_params_<family>`, and the standalone key is only kept so an older stored row
 * still round-trips.
 */
const SERVER_ONLY_GENERATION_KEYS = ["save_every"] as const;

/** Generation knobs Settings can change (edit model lives under Generate dataset). */
const EDITABLE_GENERATION_KEYS = [
  "edit_model",
  "planner_provider",
  "planner_model",
  "tensorart_probe_model",
] as const satisfies readonly (keyof GenerationDefaultsDraft)[];

const ALL_GENERATION_KEYS = [
  ...SERVER_ONLY_GENERATION_KEYS,
  ...EDITABLE_GENERATION_KEYS,
] as const satisfies readonly (keyof GenerationDefaultsDraft)[];

const TRIGGER_PROMPT_KEYS = [
  "trigger_word_prompt_sdxl",
  "trigger_word_prompt_flux",
  "trigger_word_prompt_krea",
] as const;
const CAPTION_FAMILY_PROMPT_KEYS = [
  "caption_prompt_sdxl",
  "caption_prompt_flux",
  "caption_prompt_krea",
] as const;

/** What to caption for each LoRA type; the captioner joins it with the family's form. */
export const CAPTION_TYPE_PROMPT_KEYS = [
  "caption_prompt_character",
  "caption_prompt_clothing",
  "caption_prompt_expression",
  "caption_prompt_pose",
  "caption_prompt_camera_angle",
  "caption_prompt_object",
  "caption_prompt_location",
] as const satisfies readonly (keyof PromptsDraft)[];

/** Legacy family keys — still mirrored when the base planner_prompt is saved. */
const PLANNER_FAMILY_PROMPT_KEYS = [
  "planner_prompt_sdxl",
  "planner_prompt_flux",
  "planner_prompt_krea",
] as const;

export const PLANNER_TYPE_PROMPT_KEYS = [
  "planner_type_character",
  "planner_type_clothing",
  "planner_type_expression",
  "planner_type_pose",
  "planner_type_camera_angle",
  "planner_type_object",
  "planner_type_location",
] as const satisfies readonly (keyof PromptsDraft)[];

export const PROMPT_KEYS = [
  "trigger_word_prompt",
  "planner_prompt",
  "listing_prompt",
  ...TRIGGER_PROMPT_KEYS,
  ...PLANNER_FAMILY_PROMPT_KEYS,
  ...PLANNER_TYPE_PROMPT_KEYS,
  ...CAPTION_FAMILY_PROMPT_KEYS,
  ...CAPTION_TYPE_PROMPT_KEYS,
] as const;

export function triggerPromptKey(family: TrainingFamily): `trigger_word_prompt_${TrainingFamily}` {
  return `trigger_word_prompt_${family}`;
}

export function captionPromptKey(family: TrainingFamily): `caption_prompt_${TrainingFamily}` {
  return `caption_prompt_${family}`;
}

export function captionTypePromptKey(type: WorkflowType): `caption_prompt_${WorkflowType}` {
  return `caption_prompt_${type}`;
}

export function plannerTypePromptKey(type: WorkflowType): `planner_type_${WorkflowType}` {
  return `planner_type_${type}`;
}

/** Coverage axes plan every type but Character, which plans by composition. */
export const COVERAGE_AXES_TYPES = WORKFLOW_TYPES.filter(
  (type): type is Exclude<WorkflowType, "character"> => type !== "character",
);

/** The `?type=` tab; anything else reads as the first type the section offers. */
export function settingsTypeFrom(candidate: string | null): WorkflowType;
export function settingsTypeFrom<T extends WorkflowType>(candidate: string | null, offered: readonly T[]): T;
export function settingsTypeFrom(
  candidate: string | null,
  offered: readonly WorkflowType[] = WORKFLOW_TYPES,
): WorkflowType {
  return offered.find((type) => type === candidate) ?? offered[0];
}

/** The `?family=` tab; anything else reads as SDXL, the first family. */
export function settingsFamilyFrom(candidate: string | null): TrainingFamily {
  return TRAINING_FAMILIES.includes(candidate as TrainingFamily) ? (candidate as TrainingFamily) : TRAINING_FAMILIES[0];
}

/**
 * Read a family prompt, falling back to the legacy single key so rows saved before
 * per-family prompts still show content in every tab.
 */
function familyOrLegacy(
  defaults: Record<string, unknown>,
  familyKey: string,
  legacyKey: string,
): string {
  const specific = defaults[familyKey];
  if (typeof specific === "string" && specific.length > 0) return specific;
  const legacy = defaults[legacyKey];
  return typeof legacy === "string" ? legacy : "";
}

function stringDefault(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The stored recipe as form strings; an absent key shows blank and patches as untouched. */
function trainingParamsDraftFrom(stored: unknown): TrainingParamsDraft {
  const params = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const field = (key: string) => {
    const value = params[key];
    return value === null || value === undefined ? "" : String(value);
  };

  return {
    ...(Object.fromEntries(
      [...TRAINING_NUMERIC_KEYS, ...TRAINING_CHOICE_KEYS].map((key) => [key, field(key)]),
    ) as Omit<TrainingParamsDraft, "sample_prompt">),
    sample_prompt: field("sample_prompt"),
  };
}

function cloneAxesCatalog(catalog: AxesCatalog): AxesCatalog {
  return normalizeAxesCatalog(catalog);
}

/** Stable fingerprint for dirty checks (order of types + axes + values). */
export function axesCatalogFingerprint(catalog: AxesCatalog): string {
  return JSON.stringify(normalizeAxesCatalog(catalog));
}

export function defaultsDraftFrom(settings: Settings): DefaultsDraft {
  const generation = Object.fromEntries(
    ALL_GENERATION_KEYS.map((key) => [
      key,
      settings.defaults[key] !== undefined ? String(settings.defaults[key]) : "",
    ]),
  ) as GenerationDefaultsDraft;

  return {
    ...generation,
    // Map pre-2511 Settings rows onto current dropdown values.
    edit_model: resolveEditModel(settings.defaults.edit_model || generation.edit_model),
    axes_catalog: normalizeAxesCatalog(settings.defaults.axes_catalog),
    training_params: Object.fromEntries(
      TRAINING_FAMILIES.map((family) => [
        family,
        trainingParamsDraftFrom(settings.defaults[trainingParamsSettingsKey(family)]),
      ]),
    ) as Record<TrainingFamily, TrainingParamsDraft>,
    trigger_word_prompt:
      typeof settings.defaults.trigger_word_prompt === "string"
        ? settings.defaults.trigger_word_prompt
        : "",
    // Prefer family key (what generate-plan reads) then legacy single key.
    planner_prompt: familyOrLegacy(settings.defaults, "planner_prompt_sdxl", "planner_prompt"),
    trigger_word_prompt_sdxl: familyOrLegacy(
      settings.defaults,
      "trigger_word_prompt_sdxl",
      "trigger_word_prompt",
    ),
    trigger_word_prompt_flux: familyOrLegacy(
      settings.defaults,
      "trigger_word_prompt_flux",
      "trigger_word_prompt",
    ),
    trigger_word_prompt_krea: familyOrLegacy(
      settings.defaults,
      "trigger_word_prompt_krea",
      "trigger_word_prompt",
    ),
    planner_prompt_sdxl: familyOrLegacy(settings.defaults, "planner_prompt_sdxl", "planner_prompt"),
    planner_prompt_flux: familyOrLegacy(settings.defaults, "planner_prompt_flux", "planner_prompt"),
    planner_prompt_krea: familyOrLegacy(settings.defaults, "planner_prompt_krea", "planner_prompt"),
    planner_type_character: stringDefault(settings.defaults.planner_type_character),
    planner_type_clothing: stringDefault(settings.defaults.planner_type_clothing),
    planner_type_expression: stringDefault(settings.defaults.planner_type_expression),
    planner_type_pose: stringDefault(settings.defaults.planner_type_pose),
    planner_type_camera_angle: stringDefault(settings.defaults.planner_type_camera_angle),
    planner_type_object: stringDefault(settings.defaults.planner_type_object),
    planner_type_location: stringDefault(settings.defaults.planner_type_location),
    caption_prompt_sdxl: familyOrLegacy(
      settings.defaults,
      "caption_prompt_sdxl",
      "caption_prompt_danbooru",
    ),
    caption_prompt_flux: familyOrLegacy(
      settings.defaults,
      "caption_prompt_flux",
      "caption_prompt_natural_language",
    ),
    caption_prompt_krea: familyOrLegacy(
      settings.defaults,
      "caption_prompt_krea",
      "caption_prompt_natural_language",
    ),
    ...(Object.fromEntries(
      CAPTION_TYPE_PROMPT_KEYS.map((key) => [key, stringDefault(settings.defaults[key])]),
    ) as Record<(typeof CAPTION_TYPE_PROMPT_KEYS)[number], string>),
    listing_prompt:
      typeof settings.defaults.listing_prompt === "string" ? settings.defaults.listing_prompt : "",
  };
}

export function emptyTokensDraft(): Record<TokenName, string> {
  return Object.fromEntries(TOKEN_NAMES.map((name) => [name, ""])) as Record<TokenName, string>;
}

export type EndpointsDraft = Record<EndpointName, string>;

export function emptyEndpointsDraft(): EndpointsDraft {
  return Object.fromEntries(ENDPOINT_NAMES.map((name) => [name, ""])) as EndpointsDraft;
}

/** Blank in the draft — never the resolved env fallback, so the box does not silently
 * capture that value into Settings the moment the operator saves without touching it
 * (the value still shows, greyed, as the input's placeholder). */
function storedEndpointValue(settings: Settings, name: EndpointName): string {
  const view = settings.endpoints[name];
  return view?.source === "settings" ? (view.value ?? "") : "";
}

export function endpointsDraftFrom(settings: Settings): EndpointsDraft {
  return Object.fromEntries(
    ENDPOINT_NAMES.map((name) => [name, storedEndpointValue(settings, name)]),
  ) as EndpointsDraft;
}

export function isEndpointsDirty(draft: EndpointsDraft, settings: Settings): boolean {
  return ENDPOINT_NAMES.some((name) => draft[name].trim() !== storedEndpointValue(settings, name));
}

function draftDiffers(draftValue: string, stored: unknown): boolean {
  return draftValue !== (stored !== undefined ? String(stored) : "");
}

/**
 * Dirty check for a family prompt: compare draft to stored family key, or to the
 * legacy key when the family key was never saved (draft was seeded from it).
 */
function familyPromptDirty(
  draftValue: string,
  settings: Settings,
  familyKey: string,
  legacyKey: string,
): boolean {
  const storedFamily = settings.defaults[familyKey];
  if (typeof storedFamily === "string") {
    return draftValue !== storedFamily;
  }
  const legacy = settings.defaults[legacyKey];
  const baseline = typeof legacy === "string" ? legacy : "";
  return draftValue !== baseline;
}

/** Editable generation knobs only — save_every stays server-owned. */
export function isGenerationDefaultsDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return EDITABLE_GENERATION_KEYS.some((key) => {
    if (key === "edit_model") {
      // Resolve legacy 2509 aliases so an unmigrated Settings row does not look dirty.
      return resolveEditModel(draft.edit_model) !== resolveEditModel(settings.defaults.edit_model);
    }
    return draftDiffers(draft[key], settings.defaults[key]);
  });
}

/** Trigger + planner + caption + listing prompts. */
export function isPromptsDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return (
    isTriggerDirty(draft, settings) ||
    isPlannerDirty(draft, settings) ||
    isCaptionsSettingsDirty(draft, settings) ||
    isListingDirty(draft, settings)
  );
}

/** Shared planner shell dirty? */
export function isPlannerBaseDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return familyPromptDirty(
    draft.planner_prompt,
    settings,
    "planner_prompt_sdxl",
    "planner_prompt",
  );
}

/** Any per-type preservation block dirty? */
export function isPlannerTypeDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return PLANNER_TYPE_PROMPT_KEYS.some((key) => draftDiffers(draft[key], settings.defaults[key]));
}

export function isPlannerDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return isPlannerBaseDirty(draft, settings) || isPlannerTypeDirty(draft, settings);
}

export function isListingDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return draftDiffers(draft.listing_prompt, settings.defaults.listing_prompt);
}

export function isAxesCatalogDirty(draft: DefaultsDraft, settings: Settings): boolean {
  const stored = normalizeAxesCatalog(settings.defaults.axes_catalog);
  // A nameless row with values is dropped by the fingerprint, yet it is an edit: Save
  // must stay available so pressing it can point at the missing name.
  return (
    axesCatalogFingerprint(draft.axes_catalog) !== axesCatalogFingerprint(stored) ||
    Object.keys(namelessAxes(draft.axes_catalog)).length > 0
  );
}

export function isTriggerDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return TRIGGER_PROMPT_KEYS.some((key) =>
    familyPromptDirty(draft[key], settings, key, "trigger_word_prompt"),
  );
}

export function isCaptionsSettingsDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return (
    CAPTION_TYPE_PROMPT_KEYS.some((key) => draftDiffers(draft[key], settings.defaults[key])) ||
    familyPromptDirty(draft.caption_prompt_sdxl, settings, "caption_prompt_sdxl", "caption_prompt_danbooru") ||
    familyPromptDirty(
      draft.caption_prompt_flux,
      settings,
      "caption_prompt_flux",
      "caption_prompt_natural_language",
    ) ||
    familyPromptDirty(
      draft.caption_prompt_krea,
      settings,
      "caption_prompt_krea",
      "caption_prompt_natural_language",
    )
  );
}

export function isTrainingDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return TRAINING_FAMILIES.some(
    (family) => trainingParamsPatchFor(draft, settings, family) !== null || hasUnreadableEdit(draft, settings, family),
  );
}

/**
 * A field typed into something that is not a number ("abc", "1e", or cleared) never
 * reaches the patch, but it is still an edit: the form must stay dirty so Save can say
 * what is wrong instead of quietly turning grey.
 */
function hasUnreadableEdit(draft: DefaultsDraft, settings: Settings, family: TrainingFamily): boolean {
  const stored = settings.defaults[trainingParamsSettingsKey(family)];
  const storedParams = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  return TRAINING_NUMERIC_KEYS.some((key) => {
    const raw = draft.training_params[family][key].trim();
    const unreadable = (raw === "" && !TRAINING_AUTO_KEYS.includes(key)) || !Number.isFinite(Number(raw));
    const storedValue = storedParams[key];
    return unreadable && raw !== (storedValue === undefined || storedValue === null ? "" : String(storedValue));
  });
}

/**
 * The changed fields of one family's recipe, or null when nothing moved. Numeric fields
 * become numbers here — the only place the form's strings are converted — and a field left
 * blank is "keep whatever is stored" rather than zero.
 */
function trainingParamsPatchFor(
  draft: DefaultsDraft,
  settings: Settings,
  family: TrainingFamily,
): Record<string, number | string | null> | null {
  const stored = settings.defaults[trainingParamsSettingsKey(family)];
  const storedParams =
    stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const edited = draft.training_params[family];
  const patch: Record<string, number | string | null> = {};

  for (const key of TRAINING_NUMERIC_KEYS) {
    const raw = edited[key].trim();
    // A cleared auto field is a deliberate "let the app decide", so it travels as null.
    if (raw === "" && TRAINING_AUTO_KEYS.includes(key)) {
      if (storedParams[key] !== null && storedParams[key] !== undefined) patch[key] = null;
      continue;
    }
    if (raw === "" || !Number.isFinite(Number(raw))) continue;
    if (Number(raw) !== Number(storedParams[key])) patch[key] = Number(raw);
  }
  for (const key of TRAINING_CHOICE_KEYS) {
    if (edited[key] && edited[key] !== storedParams[key]) patch[key] = edited[key];
  }
  // Unlike the numeric fields, an emptied sample prompt is a deliberate "stop sampling",
  // so it travels as "" rather than being skipped.
  if (edited.sample_prompt !== stringDefault(storedParams.sample_prompt)) {
    patch.sample_prompt = edited.sample_prompt;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/** @deprecated Prefer the section-specific helpers; kept for call sites that only need "any default". */
export function isDefaultsDirty(draft: DefaultsDraft, settings: Settings): boolean {
  return (
    isGenerationDefaultsDirty(draft, settings) ||
    isPromptsDirty(draft, settings) ||
    isAxesCatalogDirty(draft, settings) ||
    isTrainingDirty(draft, settings)
  );
}

/** A token is dirty when the user typed a replacement, or explicitly cleared it. */
export function isTokensDirty(draft: Record<TokenName, string>, cleared: Set<TokenName>): boolean {
  return cleared.size > 0 || TOKEN_NAMES.some((name) => draft[name].trim() !== "");
}

export function isSettingsDirty(input: {
  settings: Settings;
  defaults: DefaultsDraft;
  tokens: Record<TokenName, string>;
  clearedTokens: Set<TokenName>;
  endpoints: EndpointsDraft;
}): boolean {
  return (
    isDefaultsDirty(input.defaults, input.settings) ||
    isTokensDirty(input.tokens, input.clearedTokens) ||
    isEndpointsDirty(input.endpoints, input.settings)
  );
}

/**
 * Which rail entries carry unsaved edits. Splitting Settings into sections hid the
 * dirty state a single scrolling page made obvious, so the rail has to say it — one
 * Save button governing edits you cannot see is otherwise unexplainable.
 *
 * `access`, `workers` and `appearance` are never in the set: each acts at once rather
 * than joining the draft.
 */
export function dirtySectionsIn(input: {
  settings: Settings;
  defaults: DefaultsDraft;
  tokens: Record<TokenName, string>;
  clearedTokens: Set<TokenName>;
  endpoints: EndpointsDraft;
}): Set<SettingsSection> {
  const dirty = new Set<SettingsSection>();
  if (isAxesCatalogDirty(input.defaults, input.settings)) dirty.add("coverage-axes");
  if (
    isPlannerDirty(input.defaults, input.settings) ||
    isTriggerDirty(input.defaults, input.settings) ||
    resolveEditModel(input.defaults.edit_model) !==
      resolveEditModel(input.settings.defaults.edit_model) ||
    draftDiffers(input.defaults.planner_provider, input.settings.defaults.planner_provider) ||
    draftDiffers(input.defaults.planner_model, input.settings.defaults.planner_model)
  ) {
    dirty.add("generate");
  }
  if (isCaptionsSettingsDirty(input.defaults, input.settings)) dirty.add("captions");
  if (isListingDirty(input.defaults, input.settings)) dirty.add("listing");
  if (isTrainingDirty(input.defaults, input.settings)) dirty.add("training");
  if (
    isTokensDirty(input.tokens, input.clearedTokens) ||
    isEndpointsDirty(input.endpoints, input.settings) ||
    draftDiffers(input.defaults.tensorart_probe_model, input.settings.defaults.tensorart_probe_model)
  ) {
    dirty.add("connections");
  }
  return dirty;
}

/** Only the sections/fields that actually changed travel in the PATCH — an untouched
 * token is never sent as `""` (which the API treats as "leave alone" anyway, but
 * sending only the diff keeps the request honest about what the user changed). */
export function buildSettingsPatch(input: {
  settings: Settings;
  defaults: DefaultsDraft;
  tokens: Record<TokenName, string>;
  clearedTokens: Set<TokenName>;
  endpoints: EndpointsDraft;
}): SettingsPatch {
  const patch: SettingsPatch = {};

  if (isDefaultsDirty(input.defaults, input.settings)) {
    const defaults: NonNullable<SettingsPatch["defaults"]> = {};
    if (
      resolveEditModel(input.defaults.edit_model) !==
      resolveEditModel(input.settings.defaults.edit_model)
    ) {
      defaults.edit_model = resolveEditModel(input.defaults.edit_model);
    }
    if (draftDiffers(input.defaults.planner_provider, input.settings.defaults.planner_provider)) {
      defaults.planner_provider = (input.defaults.planner_provider || undefined) as
        | PlannerProvider
        | undefined;
    }
    if (draftDiffers(input.defaults.planner_model, input.settings.defaults.planner_model)) {
      defaults.planner_model = input.defaults.planner_model || undefined;
    }
    if (
      draftDiffers(input.defaults.tensorart_probe_model, input.settings.defaults.tensorart_probe_model)
    ) {
      defaults.tensorart_probe_model = input.defaults.tensorart_probe_model || undefined;
    }
    if (isAxesCatalogDirty(input.defaults, input.settings)) {
      defaults.axes_catalog = cloneAxesCatalog(input.defaults.axes_catalog);
    }
    for (const family of TRAINING_FAMILIES) {
      const params = trainingParamsPatchFor(input.defaults, input.settings, family);
      if (params) defaults[trainingParamsSettingsKey(family)] = params;
    }
    if (isPromptsDirty(input.defaults, input.settings)) {
      // Empty string is a deliberate clear back to the built-in default — send it so
      // a previous custom prompt can be wiped (unlike tokens, where "" means leave).
      for (const key of TRIGGER_PROMPT_KEYS) {
        if (
          familyPromptDirty(input.defaults[key], input.settings, key, "trigger_word_prompt")
        ) {
          defaults[key] = input.defaults[key];
        }
      }
      if (isPlannerBaseDirty(input.defaults, input.settings)) {
        // One base editor field; keep family keys aligned (generate-plan reads sdxl/legacy).
        const value = input.defaults.planner_prompt;
        defaults.planner_prompt = value;
        defaults.planner_prompt_sdxl = value;
        defaults.planner_prompt_flux = value;
        defaults.planner_prompt_krea = value;
      }
      for (const key of PLANNER_TYPE_PROMPT_KEYS) {
        if (draftDiffers(input.defaults[key], input.settings.defaults[key])) {
          defaults[key] = input.defaults[key];
        }
      }
      for (const key of CAPTION_TYPE_PROMPT_KEYS) {
        if (draftDiffers(input.defaults[key], input.settings.defaults[key])) {
          defaults[key] = input.defaults[key];
        }
      }
      for (const key of CAPTION_FAMILY_PROMPT_KEYS) {
        const legacy =
          key === "caption_prompt_sdxl"
            ? "caption_prompt_danbooru"
            : "caption_prompt_natural_language";
        if (familyPromptDirty(input.defaults[key], input.settings, key, legacy)) {
          defaults[key] = input.defaults[key];
        }
      }
      if (isListingDirty(input.defaults, input.settings)) {
        defaults.listing_prompt = input.defaults.listing_prompt;
      }
    }
    patch.defaults = defaults;
  }

  const tokensPatch: Partial<Record<TokenName, string | null>> = {};
  for (const name of TOKEN_NAMES) {
    if (input.clearedTokens.has(name)) tokensPatch[name] = null;
    else if (input.tokens[name].trim() !== "") tokensPatch[name] = input.tokens[name].trim();
  }
  if (Object.keys(tokensPatch).length > 0) patch.tokens = tokensPatch;

  // Blank is a deliberate reset here (the prompts convention, not the tokens one — an
  // endpoint id is not a secret, so there is no separate "cleared" set to track): a box
  // that now reads blank but held a stored override sends `null` to fall back to the
  // env var; a box that was never overridden and is still blank sends nothing.
  const endpointsPatch: Partial<Record<EndpointName, string | null>> = {};
  for (const name of ENDPOINT_NAMES) {
    const draftValue = input.endpoints[name].trim();
    const stored = storedEndpointValue(input.settings, name);
    if (draftValue === stored) continue;
    endpointsPatch[name] = draftValue === "" ? null : draftValue;
  }
  if (Object.keys(endpointsPatch).length > 0) patch.endpoints = endpointsPatch;

  return patch;
}

/** Reset one LoRA type's axes back to the research built-in list. */
export function resetAxesCatalogType(catalog: AxesCatalog, type: string): AxesCatalog {
  const builtin = builtinAxesCatalog();
  const next = cloneAxesCatalog(catalog);
  if (builtin[type]) next[type] = builtin[type];
  return next;
}

/**
 * Rows that hold values but no name, per LoRA type. Saving drops a nameless row
 * (normalizeAxesCatalog), so with values in it the user would lose them without a word;
 * a row with neither is an abandoned "Add axis" and can still be dropped quietly.
 */
export function namelessAxes(catalog: AxesCatalog): Record<string, number[]> {
  const nameless: Record<string, number[]> = {};
  for (const [type, axes] of Object.entries(catalog)) {
    const rows = axes.flatMap((axis, index) =>
      axis.name.trim() === "" && axis.values.some((value) => value.trim() !== "") ? [index] : [],
    );
    if (rows.length > 0) nameless[type] = rows;
  }
  return nameless;
}

/** Everything the page-level Cancel/Save governs, held as one draft. */
export type SettingsDraft = {
  defaults: DefaultsDraft;
  tokens: Record<TokenName, string>;
  editingTokens: Set<TokenName>;
  clearedTokens: Set<TokenName>;
  endpoints: EndpointsDraft;
};

export function settingsDraftFrom(settings: Settings): SettingsDraft {
  return {
    defaults: defaultsDraftFrom(settings),
    tokens: emptyTokensDraft(),
    editingTokens: new Set(),
    clearedTokens: new Set(),
    endpoints: endpointsDraftFrom(settings),
  };
}

/** The current value where the user changed it since `sent`, otherwise the saved one. */
function keepIfEdited<T>(fresh: T, sent: T, current: T, same: (a: T, b: T) => boolean = Object.is): T {
  return same(current, sent) ? fresh : current;
}

function keepEditedFields<K extends string, V>(
  fresh: Record<K, V>,
  sent: Record<K, V>,
  current: Record<K, V>,
): Record<K, V> {
  return Object.fromEntries(
    (Object.keys(fresh) as K[]).map((key) => [key, keepIfEdited(fresh[key], sent[key], current[key])]),
  ) as Record<K, V>;
}

/**
 * The draft after a save lands. A save takes a moment, and the user may keep typing:
 * re-seeding wholesale from the response would throw those keystrokes away (Repeats
 * typed as 8 during the save came back as 6). So each field the user changed since the
 * request left keeps its current value, and every other field takes the saved one.
 */
export function keepEditsMadeDuringSave(fresh: SettingsDraft, sent: SettingsDraft, current: SettingsDraft): SettingsDraft {
  const { training_params: freshTraining, axes_catalog: freshAxes, ...freshRest } = fresh.defaults;
  const { training_params: sentTraining, axes_catalog: sentAxes, ...sentRest } = sent.defaults;
  const { training_params: currentTraining, axes_catalog: currentAxes, ...currentRest } = current.defaults;

  const tokens = Object.fromEntries(
    TOKEN_NAMES.map((name) => [name, keepIfEdited(fresh.tokens[name], sent.tokens[name], current.tokens[name])]),
  ) as Record<TokenName, string>;
  const clearedTokens = new Set([...current.clearedTokens].filter((name) => !sent.clearedTokens.has(name)));
  // A key field stays open while it holds a value or a clear still to save, or when it
  // was opened during the save.
  const editingTokens = new Set(
    [...current.editingTokens].filter(
      (name) => tokens[name] !== "" || clearedTokens.has(name) || !sent.editingTokens.has(name),
    ),
  );

  return {
    defaults: {
      ...keepEditedFields(freshRest, sentRest, currentRest),
      axes_catalog: keepIfEdited(freshAxes, sentAxes, currentAxes, (a, b) => axesCatalogFingerprint(a) === axesCatalogFingerprint(b)),
      training_params: Object.fromEntries(
        TRAINING_FAMILIES.map((family) => [
          family,
          keepEditedFields(freshTraining[family], sentTraining[family], currentTraining[family]),
        ]),
      ) as Record<TrainingFamily, TrainingParamsDraft>,
    },
    tokens,
    editingTokens,
    clearedTokens,
    endpoints: keepEditedFields(fresh.endpoints, sent.endpoints, current.endpoints),
  };
}

/**
 * What a key test came to. Only `rejected` is a verdict on the key; every other failure
 * means the test could not reach one, so the screen must not suggest replacing the key.
 */
export type TokenTestOutcome =
  | { kind: "ok"; detail: string }
  | { kind: (typeof TOKEN_TEST_REASONS)[number] }
  | { kind: "session_ended" }
  | { kind: "failed"; error: unknown };

export function tokenTestOutcome(result: TokenTestResult): TokenTestOutcome {
  if (result.ok) return { kind: "ok", detail: result.detail };
  return { kind: TOKEN_TEST_REASONS.find((reason) => reason === result.reason) ?? "unexpected" };
}

/** A test request that could not be made at all: our side, the network, or the session. */
export function tokenTestFailure(error: unknown): TokenTestOutcome {
  if (error instanceof ApiError && error.status === 401) return { kind: "session_ended" };
  return { kind: "failed", error };
}

/** The field being typed in, and whether its error was showing when focus arrived. */
export type FieldFocus = { id: string; errorShownAtFocus: boolean };

/**
 * Whether a field's error shows. It first appears when the field is left or on Save, so a
 * value that passes through an invalid prefix (0.0 on the way to 0.00005) raises nothing
 * while it is typed. A field being retyped keeps an error it already showed until the
 * value turns valid.
 */
export function fieldErrorVisible(input: {
  id: string;
  invalid: boolean;
  left: boolean;
  saveAttempted: boolean;
  focus: FieldFocus | null;
}): boolean {
  if (!input.invalid) return false;
  if (input.saveAttempted) return true;
  if (input.focus?.id === input.id) return input.focus.errorShownAtFocus;
  return input.left;
}
