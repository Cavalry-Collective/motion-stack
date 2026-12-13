import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";


// One Zod schema, parsed once at boot — fail fast on missing/invalid config
// (apps/lora-studio/api/CLAUDE.md "Configuration"; stacks/vercel-csr/backend.md "Bindings").
// Grows as the app grows: add a key here (never read process.env from an inner ring)
// the same change it starts being required by, and document it in .env.example.

// Blank values in a .env file arrive as "" — for an optional key that means "not set",
// not "set to empty".
const optionalText = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().optional(),
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_URL: z.string().min(1),
  // Instances multiply on serverless, so each one keeps a small pool
  // (stacks/vercel-csr/db.md "Repository binding").
  DB_POOL_MAX: z.coerce.number().int().positive().default(5),

  // Signs the session cookie and derives the token-encryption key.
  SESSION_SECRET: z.string().min(32),
  // Seeds settings.password_hash on first boot only; login always checks the hash.
  // Unset, a fresh install asks its first visitor to set the password.
  APP_PASSWORD: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(8).optional(),
  ),
  // Public origin of this API — the base for the webhook and progress callback URLs
  // handed to RunPod and the workers.
  APP_BASE_URL: z.string().url(),
  // Requests arrive through Vercel and the Next /api rewrite.
  TRUST_PROXY: z
    .preprocess((value) => (value === "" ? undefined : value), z.enum(["true", "false"]))
    .default("false")
    .transform((value) => value === "true"),

  // Provider credentials and endpoint ids are bootstrap values: the running app reads
  // them from the settings row, which Settings can change without a redeploy.
  RUNPOD_API_KEY: optionalText,
  RUNPOD_ENDPOINT_QWEN_EDIT: optionalText,
  RUNPOD_ENDPOINT_LORA_TRAIN: optionalText,
  RUNPOD_ENDPOINT_PREVIEW: optionalText,
  // Standby in a second network-volume region, only for qwen_edit today — see
  GEMINI_API_KEY: optionalText,
  XAI_API_KEY: optionalText,
  // Hard bounds shared by every text-model adapter. Input tokens are estimated from
  // UTF-8 bytes before a request leaves; provider usage remains the authoritative count.
  LLM_MAX_INPUT_TOKENS: z.coerce.number().int().positive().default(32_768),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(16_384),
  LLM_MAX_IMAGE_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024),
  LLM_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),
  RUNPOD_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  CIVITAI_TOKEN: optionalText,
  TENSORART_TOKEN: optionalText,
  BLOB_READ_WRITE_TOKEN: optionalText,
  // Base directory for the local-dir storage adapter (modules/storage), used in place
  // of Blob when BLOB_READ_WRITE_TOKEN is absent or the app is in test mode.
  LOCAL_STORAGE_DIR: z.preprocess(
    (value) => (value === "" || value === undefined ? join(tmpdir(), "lora-studio-storage") : value),
    z.string().min(1),
  ),

  // add-ons/test-mode: the inbound signal a request must present to reach the stubs.
  // Unset means every request is production (fail closed).
  TEST_MODE_SIGNAL: optionalText,

  // The effort a new character plan starts at (composition.js DATASET_SIZES). Local
  // development sets it to "low" so trying the app on real GPUs spends less.
  DEFAULT_DATASET_SIZE: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["low", "standard", "max"]).default("standard"),
  ),

  // Local development only: every visit to localhost is signed in. Refused at boot on
  // Vercel or with NODE_ENV=production (loadEnv), so it can never reach a deployment.
  DEV_AUTO_SIGN_IN: optionalText,

  // Error monitoring (shared/aspects/error-monitoring.js). Unset turns it off. The
  // Vercel Marketplace Sentry integration sets NEXT_PUBLIC_SENTRY_DSN rather than
  // SENTRY_DSN, so loadEnv falls back to it.
  SENTRY_DSN: z.preprocess((value) => (value === "" ? undefined : value), z.string().url().optional()),
  // Set by Vercel on every deployment: the release and environment a report belongs to.
  VERCEL_GIT_COMMIT_SHA: optionalText,
  VERCEL_ENV: optionalText,

  // Training families offered on Targets. Off by default so the product stays a
  // single-path SDXL tool until Flux / Krea are ready (review round 3).
});

/**
 * @param {NodeJS.ProcessEnv} [source]
 * @returns {z.infer<typeof envSchema>}
 */
// LORA_DATABASE_URL wins over DATABASE_URL, because a platform integration such as Vercel's Neon store can inject a
// DATABASE_URL the owner does not control.
export function loadEnv(source = process.env) {
  const result = envSchema.safeParse({
    ...source,
    DATABASE_URL: source.LORA_DATABASE_URL || source.DATABASE_URL,
    SENTRY_DSN: source.SENTRY_DSN || source.NEXT_PUBLIC_SENTRY_DSN,
  });
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (result.data.DEV_AUTO_SIGN_IN && (source.VERCEL || result.data.NODE_ENV === "production")) {
    throw new Error(
      "Invalid environment configuration:\n  - DEV_AUTO_SIGN_IN: allowed only on a local machine, never on Vercel or in production",
    );
  }
  if (result.data.TEST_MODE_SIGNAL && source.VERCEL) {
    throw new Error(
      "Invalid environment configuration:\n  - TEST_MODE_SIGNAL: never set on Vercel; previews share production's database",
    );
  }
  return result.data;
}
