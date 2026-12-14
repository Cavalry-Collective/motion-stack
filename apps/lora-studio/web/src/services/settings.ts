import { z } from "zod";

import { cachedResource } from "./cached-resource";
import { apiRequest } from "./http";

/**
 * Mirrors GET /internal/v1/settings. Tokens come back masked — presence plus the
 * last four characters, never the secret (the backend's settings domain).
 */

export const TOKEN_NAMES = ["runpod", "civitai", "tensorart", "gemini", "xai"] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];

/** Mirrors PLANNER_PROVIDERS in the backend's gemini/domain/gemini-port.js. */
export const PLANNER_PROVIDERS = ["grok", "gemini"] as const;

export type PlannerProvider = (typeof PLANNER_PROVIDERS)[number];

const maskedTokenSchema = z.object({
  present: z.boolean(),
  last4: z.string().nullable(),
  /** Where the active key comes from — settings row, env bootstrap, or unset. */
  source: z.enum(["settings", "env"]).nullable().optional(),
});

/** The RunPod endpoint ids Settings can repoint without a redeploy. */
export const ENDPOINT_NAMES = ["qwen_edit", "lora_train", "preview"] as const;

export type EndpointName = (typeof ENDPOINT_NAMES)[number];

/** Endpoint ids are routing values, not secrets — unlike tokens, the effective value
 * itself comes back so an installation running entirely off bootstrap env vars still
 * sees what it is actually pointed at. */
const endpointViewSchema = z.object({
  value: z.string().nullable(),
  source: z.enum(["settings", "env"]).nullable(),
});

const catalogAxisSchema = z.object({
  name: z.string(),
  values: z.array(z.string()),
  recommended: z.boolean().optional(),
  // The subset a fresh plan starts on; absent means "start on all of them".
  defaultValues: z.array(z.string()).optional(),
});

/** Per-type coverage axes stored under defaults.axes_catalog. */
export const axesCatalogSchema = z.record(z.string(), z.array(catalogAxisSchema));

export type CatalogAxisSetting = z.infer<typeof catalogAxisSchema>;
export type AxesCatalog = z.infer<typeof axesCatalogSchema>;

const settingsSchema = z.object({
  tokens: z.partialRecord(z.enum(TOKEN_NAMES), maskedTokenSchema),
  endpoints: z.partialRecord(z.enum(ENDPOINT_NAMES), endpointViewSchema),
  // defaults is open-keyed jsonb: strings, numbers, and structured values (axes_catalog).
  defaults: z.record(z.string(), z.unknown()),
  // The recommended value of each prompt and training recipe, for Reset to recommended.
  // Optional so a backend that predates it still loads; the reset buttons stay off then.
  recommended: z.record(z.string(), z.unknown()).optional(),
  // Whether RunPod and the chosen planner have a key. Optional so an older backend still loads.
  connections: z
    .object({ runpod: z.boolean(), planner: z.boolean(), plannerProvider: z.enum(PLANNER_PROVIDERS) })
    .optional(),
});

export type Settings = z.infer<typeof settingsSchema>;

const settingsCache = cachedResource(() => apiRequest("/settings", { schema: settingsSchema }));

/**
 * Read through the cache — Settings is read by the Settings screen and by the Plan and
 * Deliver wizard steps, which otherwise each fetch the same 33 KB answer.
 *
 * It takes no `AbortSignal`, unlike the other readers here: the request is shared, so
 * one component unmounting must not cancel it out from under the others. Callers
 * already discard an answer that arrives after they are gone (`lib/use-resource.ts`).
 */
export function getSettings(): Promise<Settings> {
  return settingsCache.get();
}

/**
 * The generation defaults the wizard's Advanced disclosures write to — every image a
 * workflow renders uses them until an individual regenerate overrides one
 * (apps/lora-studio/api/src/modules/settings/dtos/settings.dtos.js `updateSettingsSchema`).
 */
export type SettingsDefaults = Partial<{
  edit_model: string;
  save_every: number;
  /** Which provider serves the planner/caption/listing calls (gemini/domain/gemini-port.js). */
  planner_provider: PlannerProvider;
  planner_model: string;
  /** TAMS has no whoami endpoint, so the token test reads a model instead — the id
   * it probes (settings/repo/rest-token-tests.js). */
  tensorart_probe_model: string;
  /** Per-type coverage axes for Generate dataset (Plan step catalogs). */
  axes_catalog: AxesCatalog;
  /** Gemini prompt for inventing a trigger word (legacy single; prefer per-family). */
  trigger_word_prompt: string;
  trigger_word_prompt_sdxl: string;
  trigger_word_prompt_flux: string;
  trigger_word_prompt_krea: string;
  /** Shared planner shell (Change… / Keep…). Type blocks are separate. */
  planner_prompt: string;
  planner_prompt_sdxl: string;
  planner_prompt_flux: string;
  planner_prompt_krea: string;
  /** Per-LoRA-type preservation blocks injected as {{type_guidance}}. */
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
  /** Deliver step listing draft (publishing/domain/listing.js). */
  listing_prompt: string;
  caption_prompt_natural_language: string;
  caption_prompt_danbooru: string;
  caption_prompt_character: string;
  caption_prompt_clothing: string;
  caption_prompt_expression: string;
  caption_prompt_pose: string;
  caption_prompt_camera_angle: string;
  caption_prompt_object: string;
  caption_prompt_location: string;
  /** The training recipe per family (Settings → Training tabs). Numeric fields plus the
   * scheduler/optimizer/precision choices, validated against the worker's bounds by
   * `settingsTrainingParamsSchema` (training/dtos/training.dtos.js). */
  training_params_sdxl: TrainingParamsSettings;
  training_params_flux: TrainingParamsSettings;
  training_params_krea: TrainingParamsSettings;
}>;

export type TrainingParamsSettings = Partial<{
  epochs: number;
  repeats: number;
  lr: number;
  network_dim: number;
  alpha: number;
  resolution: number;
  batch_size: number;
  save_every: number;
  scheduler: string;
  optimizer: string;
  precision: string;
  /** Empty means "do not sample" — the one field where a blank value is a deliberate
   * setting rather than an untouched box. */
  sample_prompt: string;
}>;

/**
 * What the backend actually uses when a default is left unset — mirrored here only so
 * Settings can show the value in force rather than an empty box (review round 1). Each
 * one has a single backend owner; change it there and here in the same PR, the way
 * EDIT_MODELS/GEMINI_MODELS in services/dataset.ts are kept in step.
 *
 *   edit_model             settings/domain/recommended-defaults.js  edit_model
 *   planner_provider       gemini/domain/gemini-port.js     DEFAULT_PLANNER_PROVIDER
 *   planner_model          gemini/domain/gemini-port.js     DEFAULT_GEMINI_MODEL
 *   tensorart_probe_model  settings/repo/rest-token-tests.js TENSORART_PROBE_MODEL
 *
 * `save_every` has no effective default here (training-params.js FAMILY_DEFAULTS owns it).
 */
/** Mirrors apps/lora-studio/api settings/domain/recommended-defaults.js — keep in step. */
export const EFFECTIVE_DEFAULTS = {
  edit_model: "qwen-image-edit-2511-int8-lightning-8step",
  planner_provider: "grok",
  planner_model: "gemini-pro-latest",
  tensorart_probe_model: "603802101223697353",
  save_every: "2",
} as const;

/**
 * A token field is absent (leave it), a non-empty string (set it), or explicit
 * `null` (clear it) — `""` is treated the same as absent server-side, so re-saving a
 * form the user didn't retype never wipes a working token (settings/domain/settings.js
 * `mergeTokens`).
 */
export type SettingsTokensPatch = Partial<Record<TokenName, string | null>>;

/** An endpoint id field is absent (leave it), a string (set it), or explicit `null`
 * (clear the stored override, reverting to its env fallback if one is set) — the same
 * "blank is a deliberate reset" convention Settings already uses for prompts, not the
 * token convention where blank means "leave alone". */
export type SettingsEndpointsPatch = Partial<Record<EndpointName, string | null>>;

export type SettingsPatch = {
  tokens?: SettingsTokensPatch;
  endpoints?: SettingsEndpointsPatch;
  defaults?: SettingsDefaults;
};

/** PATCH /settings — one call for whichever of tokens/endpoints/defaults changed,
 * mirroring the single Save on the Settings screen. The response is the whole settings
 * object, so it seeds the cache rather than merely invalidating it: the next screen to
 * read Settings sees the save without paying for another round trip. */
export async function updateSettings(patch: SettingsPatch): Promise<Settings> {
  const settings = await apiRequest("/settings", {
    method: "PATCH",
    body: patch,
    schema: settingsSchema,
  });
  settingsCache.set(settings);
  return settings;
}

export function updateSettingsDefaults(defaults: SettingsDefaults): Promise<Settings> {
  return updateSettings({ defaults });
}

/** Why a test did not pass (settings/domain/token-tests.js). Only `rejected` is a verdict on the key. */
export const TOKEN_TEST_REASONS = ["rejected", "unreachable", "unexpected", "missing"] as const;

const tokenTestResultSchema = z.object({
  ok: z.boolean(),
  detail: z.string(),
  // Optional, and an unknown value reads as "unexpected": a newer backend may add one.
  reason: z.string().optional(),
});

export type TokenTestResult = z.infer<typeof tokenTestResultSchema>;

/** POST /settings/tokens/:name/test — never throws for a bad credential, only for a
 * request that could not be made at all (token-tests.js `TokenTestPort`). */
export function testToken(name: TokenName): Promise<TokenTestResult> {
  return apiRequest(`/settings/tokens/${encodeURIComponent(name)}/test`, {
    method: "POST",
    schema: tokenTestResultSchema,
  });
}

/** POST /settings/password — 401s as INVALID_PASSWORD when `current` is wrong. */
export function changePassword(body: { current: string; next: string }): Promise<void> {
  return apiRequest("/settings/password", { method: "POST", body });
}
