import { z } from "zod";

import { EDIT_MODELS, LEGACY_EDIT_MODELS } from "../../dataset/domain/qwen-edit-job.js";
import { PLANNER_PROVIDERS } from "../../gemini/domain/gemini-port.js";
import { settingsTrainingParamsSchema } from "../../training/dtos/training.dtos.js";
import { TOKEN_NAMES } from "../domain/settings.js";
import { TESTABLE } from "../domain/token-tests.js";

const EDIT_MODEL_VALUES = [...EDIT_MODELS, ...Object.keys(LEGACY_EDIT_MODELS)];

// The :name path parameter of the token-test route — an enum, so an unknown provider is a
// 400 at the edge rather than a switch default deeper in.
export const tokenNameSchema = z.enum(TESTABLE);

// A token field may be absent (leave it), a string (set it — "" means leave it), or
// explicitly null (clear it). The domain owns what each intent means.
const tokenPatchSchema = z.object(
  Object.fromEntries(TOKEN_NAMES.map((name) => [name, z.string().nullable().optional()])),
);

export const updateSettingsSchema = z
  .object({
    tokens: tokenPatchSchema.optional(),
    // An endpoint id field is absent (leave it), a string (set it), or explicit `null`
    // (clear the stored override — falls back to its env var, if one is set, exactly
    // like an unset field always has: mergeSection stores the null, and
    // settings/domain/settings.js `viewEndpoints` treats a non-string as unset).
    endpoints: z
      .object({
        qwen_edit: z.string().nullable().optional(),
        // Standby endpoint in a second network-volume region, used automatically when
        // qwen_edit is stalled (../../runpod/service/endpoint-ids.js, apps/lora-studio/workers/README.md
        lora_train: z.string().nullable().optional(),
        preview: z.string().nullable().optional(),
      })
      .optional(),
    defaults: z
      .object({
        // Dataset expand / regenerate — apps/lora-studio/workers/qwen-image-edit model alias.
        // Legacy 2509 aliases still accepted so older Settings rows can be re-saved.
        edit_model: z.enum(EDIT_MODEL_VALUES).optional(),
        // Superseded and ignored, still accepted so an older client or stored row can be
        // re-saved without a 400: dataset images now take the family's training
        // resolution (specs/010-redesign R5), and save_every lives in the per-family
        // recipes below.
        image_size: z.string().optional(),
        dataset_size: z.number().int().positive().optional(),
        save_every: z.number().int().positive().optional(),
        // Settings → Training, one tab per family. The same bounds the train endpoint
        // enforces, because these values are what a new target is created with and what
        // Queue re-resolves from (training/service/start-training.js).
        training_params_sdxl: settingsTrainingParamsSchema.optional(),
        training_params_flux: settingsTrainingParamsSchema.optional(),
        training_params_krea: settingsTrainingParamsSchema.optional(),
        // Which provider serves the planner/captioner/listing calls
        // (modules/gemini/repo/provider-router.gemini.js). Read per call, so a change
        // takes effect on the next request rather than at the next deploy.
        planner_provider: z.enum(PLANNER_PROVIDERS).optional(),
        // The model those calls use within the chosen provider
        // (modules/gemini/repo/rest-gemini.js, rest-grok.js) when set; each falls back to
        // its own default otherwise.
        planner_model: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[A-Za-z0-9._:-]+$/, "Model ids may contain letters, numbers, dots, colons, underscores, and hyphens.")
          .optional(),
        // TAMS has no whoami endpoint, so the token test reads a model instead; this is
        // the id it probes (modules/settings/repo/rest-token-tests.js).
        tensorart_probe_model: z.string().optional(),
        // Per-type coverage-axis catalogs (Settings → Coverage axes). Shape:
        // { character: [{ name, values, recommended? }], ... }.
        axes_catalog: z
          .record(
            z.string(),
            z.array(
              z.object({
                name: z.string().min(1),
                values: z.array(z.string()),
                recommended: z.boolean().optional(),
                // The subset a fresh plan starts on; absent means "start on all of them".
                defaultValues: z.array(z.string()).optional(),
              }),
            ),
          )
          .optional(),
        // Gemini prompt for inventing a trigger word. Placeholders:
        // {{name}}, {{type}}, {{description}} (workflows/domain/trigger-word.js).
        // Per-family keys win; the bare key is a legacy fallback.
        trigger_word_prompt: z.string().optional(),
        trigger_word_prompt_sdxl: z.string().optional(),
        trigger_word_prompt_flux: z.string().optional(),
        trigger_word_prompt_krea: z.string().optional(),
        // Gemini planner: shared shell + per-LoRA-type preservation (workflows/domain/planner.js).
        // Base placeholders: {{type_guidance}}, {{count}}, {{type}}, {{name}},
        // {{trigger_word}}, {{description}}, {{axes}}, {{references}}, {{slots}}.
        planner_prompt: z.string().optional(),
        planner_prompt_sdxl: z.string().optional(),
        planner_prompt_flux: z.string().optional(),
        planner_prompt_krea: z.string().optional(),
        planner_type_character: z.string().optional(),
        planner_type_clothing: z.string().optional(),
        planner_type_expression: z.string().optional(),
        planner_type_pose: z.string().optional(),
        planner_type_camera_angle: z.string().optional(),
        planner_type_object: z.string().optional(),
        planner_type_location: z.string().optional(),
        // Caption templates by training family (Settings tabs, one per family).
        caption_prompt_sdxl: z.string().optional(),
        caption_prompt_flux: z.string().optional(),
        caption_prompt_krea: z.string().optional(),
        // Legacy style tabs + per-type guidance (still accepted).
        caption_prompt_natural_language: z.string().optional(),
        caption_prompt_danbooru: z.string().optional(),
        caption_prompt_character: z.string().optional(),
        caption_prompt_clothing: z.string().optional(),
        caption_prompt_expression: z.string().optional(),
        caption_prompt_pose: z.string().optional(),
        caption_prompt_camera_angle: z.string().optional(),
        caption_prompt_object: z.string().optional(),
        caption_prompt_location: z.string().optional(),
        // Deliver listing draft (publishing/domain/listing.js). Placeholders:
        // {{name}}, {{type}}, {{trigger_word}}, {{description}}, {{image_count}},
        // {{targets}}, {{sample_captions}}.
        listing_prompt: z.string().optional(),
      })
      .optional(),
  })
  .strict();

export const changePasswordSchema = z
  .object({
    current: z.string().min(1),
    // Matches the APP_PASSWORD floor in the env schema, so a changed password is never
    // weaker than the seeded one.
    next: z.string().min(8),
  })
  .strict();
