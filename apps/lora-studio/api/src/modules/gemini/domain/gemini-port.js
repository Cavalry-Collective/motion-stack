// The Gemini port (apps/lora-studio/api/CLAUDE.md "Dependency rule"). Both the planner
// (modules/workflows/domain/planner.js) and the captioner (modules/dataset/domain/captions.js)
// depend on this shape only — never on `fetch` or a model name directly.
//
// @typedef {Object} JsonSchema A JSON-schema-flavoured description of the object Gemini
//   must return: { title, type: "object", properties, required }. `title` doubles as
//   the fixture adapter's lookup key in test mode — see ../repo/fixture-gemini.js.
//
// @typedef {Object} GeminiPort
// @property {(prompt: string, schema: JsonSchema, options?: { images?: { key: string, buffer: Buffer, contentType: string }[], tier?: "default" | "fast" }) => Promise<object>} generateJson
//   Resolves to the parsed JSON object, or rejects with a `badGateway` AppError
//   (shared/utils/errors.js) when the upstream response is missing, malformed, or not
//   valid JSON — callers never receive a hand-wavy empty object as if it were success
//   (apps/lora-studio/api/CLAUDE.md "Unclear outcomes").
//
//   `tier: "fast"` asks for the provider's non-reasoning model. A caller picks the tier,
//   never a model name: which model is fast is the adapter's business, and a service that
//   named one would have to know the provider. The operator's configured planner model is
//   deliberately not consulted for the fast tier — that setting exists for the planner,
//   whose job is worth the wait.

// Prefer the latest Pro alias for plan / caption / trigger quality. (Stable
// gemini-2.5-pro is gated for many new keys; gemini-pro-latest still resolves.)
export const DEFAULT_GEMINI_MODEL = "gemini-pro-latest";

/** The fast tier: same family, no extended reasoning. */
export const FAST_GEMINI_MODEL = "gemini-flash-latest";

export const DEFAULT_GROK_MODEL = "grok-4.5";
/** xAI's explicitly non-reasoning model — the fast tier's answer on that provider. */
export const FAST_GROK_MODEL = "grok-4.20-0309-non-reasoning";

/**
 * Which model actually serves a call. One rule in one place: both adapters follow it, and
 * the planner asks it the same question to record on the plan what really ran — that
 * field used to be derived separately and could disagree with the call it described.
 */
export function resolveModel({ provider, tier = "default", configuredModel = null }) {
  if (provider === "gemini") {
    return tier === "fast" ? FAST_GEMINI_MODEL : configuredModel || DEFAULT_GEMINI_MODEL;
  }
  if (tier === "fast") return FAST_GROK_MODEL;
  // A planner_model left on a Gemini name is ignored rather than sent to xAI, so an
  // operator who switches provider without clearing the model still gets a working call.
  return configuredModel && !configuredModel.startsWith("gemini")
    ? configuredModel
    : DEFAULT_GROK_MODEL;
}

/**
 * Which implementation serves the port. An operator setting rather than a boot-time
 * environment read, so switching providers is a save in Advanced configuration instead
 * of a redeploy — and so a key stored in Settings is actually reachable.
 */
export const PLANNER_PROVIDERS = ["grok", "gemini"];

/** Grok by default: Gemini's safety filters refuse a share of ordinary dataset prompts. */
export const DEFAULT_PLANNER_PROVIDER = "grok";
