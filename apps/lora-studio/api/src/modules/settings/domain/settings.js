// Pure settings rules — no I/O, no framework, no crypto keys: the cipher arrives as a
// pair of functions so this ring stays testable in isolation.

import { DEFAULT_PLANNER_PROVIDER } from "../../gemini/domain/gemini-port.js";
import { recommendedForReset, withRecommendedDefaults } from "./recommended-defaults.js";

export const TOKEN_NAMES = ["runpod", "civitai", "tensorart", "gemini", "xai"];

/**
 * A stored token is never returned — the client sees presence plus the last four
 * characters, enough to recognise which key is installed (apps/lora-studio/api/CLAUDE.md
 * "Security baseline": secrets stored through the API are write-only).
 *
 * @param {string | null} plaintext
 */
export function maskToken(plaintext) {
  if (!plaintext) return { present: false, last4: null };
  return { present: true, last4: plaintext.slice(-4) };
}

/**
 * Env bootstrap keys that stand in when Settings has no stored token (same precedence
 * the adapters use: stored blob first, else env).
 *
 * @type {Record<string, string>}
 */
export const TOKEN_ENV_KEYS = {
  runpod: "RUNPOD_API_KEY",
  civitai: "CIVITAI_TOKEN",
  tensorart: "TENSORART_TOKEN",
  gemini: "GEMINI_API_KEY",
  // Grok's key. Without a slot here an xAI key could only ever come from the
  // environment, which left the planner-provider choice unusable anywhere the env var
  // is not set (modules/gemini/repo/rest-grok.js already reads the stored blob).
  xai: "XAI_API_KEY",
};

/**
 * @param {Record<string, object>} storedBlobs
 * @param {(blob: object) => string} decrypt
 * @param {Record<string, string | undefined> | null} [envPlaintext]
 *   Optional map of token name → plaintext from env, used only for masking presence.
 */
export function maskTokens(storedBlobs, decrypt, envPlaintext = null) {
  return Object.fromEntries(
    TOKEN_NAMES.map((name) => {
      const blob = storedBlobs?.[name];
      if (blob) {
        try {
          return [name, { ...maskToken(decrypt(blob)), source: "settings" }];
        } catch {
          // Corrupt blob — fall through to env / unset.
        }
      }
      const fromEnv = envPlaintext?.[name];
      if (fromEnv) {
        return [name, { ...maskToken(fromEnv), source: "env" }];
      }
      return [name, { ...maskToken(null), source: null }];
    }),
  );
}

/**
 * Plaintext env fallbacks for each token name (when set).
 * @param {{ RUNPOD_API_KEY?: string, CIVITAI_TOKEN?: string, TENSORART_TOKEN?: string, GEMINI_API_KEY?: string }} env
 */
export function envTokenPlaintext(env) {
  return Object.fromEntries(
    TOKEN_NAMES.map((name) => {
      const key = TOKEN_ENV_KEYS[name];
      const value = env?.[key];
      return [name, typeof value === "string" && value.trim() ? value.trim() : undefined];
    }),
  );
}

// A RunPod endpoint id is a routing value, not a secret — unlike tokens it is safe to
// return in the clear, so an installation running entirely off bootstrap env vars
// still sees what it is actually pointed at (Advanced configuration).
export const ENDPOINT_NAMES = ["qwen_edit", "lora_train", "preview"];

/** @type {Record<string, string>} */
export const ENDPOINT_ENV_KEYS = {
  qwen_edit: "RUNPOD_ENDPOINT_QWEN_EDIT",
  lora_train: "RUNPOD_ENDPOINT_LORA_TRAIN",
  preview: "RUNPOD_ENDPOINT_PREVIEW",
};

/**
 * Plaintext env fallbacks for each endpoint name (when set) — the same shape
 * `envTokenPlaintext` returns for tokens.
 * @param {Record<string, string | undefined>} env
 */
export function envEndpointPlaintext(env) {
  return Object.fromEntries(
    ENDPOINT_NAMES.map((name) => {
      const key = ENDPOINT_ENV_KEYS[name];
      const value = env?.[key];
      return [name, typeof value === "string" && value.trim() ? value.trim() : undefined];
    }),
  );
}

/**
 * The effective value per endpoint name — settings row first, env bootstrap second —
 * plus where it came from, so the client can show "From environment" the same way it
 * already does for tokens instead of a field that looks unset while the app runs.
 *
 * @param {Record<string, string> | null | undefined} stored
 * @param {Record<string, string | undefined> | null} [envPlaintext]
 */
export function viewEndpoints(stored, envPlaintext = null) {
  return Object.fromEntries(
    ENDPOINT_NAMES.map((name) => {
      const storedValue = stored?.[name];
      if (typeof storedValue === "string" && storedValue.trim()) {
        return [name, { value: storedValue, source: "settings" }];
      }
      const fromEnv = envPlaintext?.[name];
      if (fromEnv) return [name, { value: fromEnv, source: "env" }];
      return [name, { value: null, source: null }];
    }),
  );
}

/**
 * Both env-plaintext maps `toSettingsView` needs, computed once per request
 * (../service/get-settings.js and ../service/update-settings.js — the same two
 * bootstrap fallbacks either use).
 * @param {Record<string, string | undefined>} env
 */
export function envPlaintext(env) {
  return { tokens: envTokenPlaintext(env), endpoints: envEndpointPlaintext(env) };
}

/**
 * The client-facing view of the settings row: masked tokens, endpoints with their
 * effective value/source, plain defaults.
 *
 * @param {{ tokensEncrypted: Record<string, object>, endpoints: object, defaults: object }} settings
 * @param {(blob: object) => string} decrypt
 * @param {{ tokens?: Record<string, string | undefined>, endpoints?: Record<string, string | undefined> } | null} [envPlaintextValue]
 */
export function toSettingsView(settings, decrypt, envPlaintextValue = null, { stubbed = false } = {}) {
  const view = {
    tokens: maskTokens(settings.tokensEncrypted, decrypt, envPlaintextValue?.tokens),
    endpoints: viewEndpoints(settings.endpoints, envPlaintextValue?.endpoints),
    // Fill gaps with best-practice recommendations so Settings is never blank.
    defaults: withRecommendedDefaults(settings.defaults),
    recommended: recommendedForReset(),
  };
  return { ...view, connections: connectionsReady(view, { stubbed }) };
}

/** The key each planner provider signs in with. */
const PLANNER_TOKEN = { grok: "xai", gemini: "gemini" };

/**
 * Whether the providers the studio cannot work without have a key: RunPod for every
 * GPU job, and the chosen planner for instructions, captions and listings. The
 * publishing sites are left out, because publishing is a hand-off that needs no key.
 *
 * @param {{ tokens: Record<string, { present: boolean }>, defaults: { planner_provider?: string } }} view
 * @param {{ stubbed?: boolean }} [options]  test mode, where every provider is a stub
 */
export function connectionsReady(view, { stubbed = false } = {}) {
  const plannerProvider = view.defaults.planner_provider ?? DEFAULT_PLANNER_PROVIDER;
  const plannerToken = PLANNER_TOKEN[plannerProvider] ?? PLANNER_TOKEN[DEFAULT_PLANNER_PROVIDER];
  return {
    runpod: stubbed || Boolean(view.tokens.runpod?.present),
    planner: stubbed || Boolean(view.tokens[plannerToken]?.present),
    plannerProvider,
  };
}

/**
 * `save_every` must not exceed `epochs` (apps/lora-studio/workers/CONTRACTS.md). The DTO can only check
 * that when both arrive in one patch, so a save that moves just one of them is checked
 * here against the recipe the save would leave: the stored fields, and the family
 * default for any field never stored — the values a run would actually use.
 *
 * Only the recipes the patch touches are checked, so an older stored row that breaks the
 * rule never blocks an unrelated save.
 *
 * @param {Record<string, unknown>} effectiveDefaults  merged defaults, recommendations filled in
 * @param {string[]} patchedKeys  the `defaults` keys the patch carried
 * @returns {Array<{ field: string, message: string }>}
 */
export function saveEveryProblems(effectiveDefaults, patchedKeys) {
  return patchedKeys.filter(isRecipeKey).flatMap((key) => {
    const recipe = effectiveDefaults[key];
    if (!isPlainObject(recipe)) return [];
    const { save_every: saveEvery, epochs } = recipe;
    if (typeof saveEvery !== "number" || typeof epochs !== "number" || saveEvery <= epochs) return [];
    return [{ field: `defaults.${key}.save_every`, message: "save_every must not exceed epochs." }];
  });
}

/**
 * Merge a token patch onto what is stored. Three intents, kept distinct:
 *   absent  → leave the stored token alone
 *   ""      → also leave it alone; re-saving a form the user didn't retype must never
 *             clear a working token (apps/lora-studio/api/CLAUDE.md "Security baseline")
 *   null    → remove the token
 *
 * @param {Record<string, object>} storedBlobs
 * @param {Record<string, string | null | undefined>} patch
 * @param {(plaintext: string) => object} encrypt
 */
export function mergeTokens(storedBlobs, patch, encrypt) {
  const merged = { ...storedBlobs };

  for (const name of TOKEN_NAMES) {
    if (!(name in patch)) continue;
    const value = patch[name];

    if (value === null) {
      delete merged[name];
    } else if (typeof value === "string" && value.trim() !== "") {
      merged[name] = encrypt(value.trim());
    }
  }

  return merged;
}

/**
 * Endpoints and defaults are open-keyed jsonb blobs the wizard reads whole, so a patch
 * merges key by key rather than replacing the object.
 *
 * One exception, and it is the reason this is not a plain spread: the training recipes are
 * themselves objects, and Settings sends only the fields the operator actually changed. A
 * top-level merge would swap the whole recipe for that handful of fields and drop the
 * rest, so a key holding a recipe merges one level deeper.
 *
 * @param {Record<string, unknown>} stored
 * @param {Record<string, unknown> | undefined} patch
 */
export function mergeSection(stored, patch) {
  if (!patch) return stored;

  const merged = { ...stored, ...patch };
  for (const [key, value] of Object.entries(patch)) {
    if (!isRecipeKey(key) || !isPlainObject(value)) continue;
    const current = stored?.[key];
    if (isPlainObject(current)) merged[key] = { ...current, ...value };
  }
  return merged;
}

/** @param {string} key */
function isRecipeKey(key) {
  return key.startsWith("training_params_");
}

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
