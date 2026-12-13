import { badGateway } from "../../../shared/utils/errors.js";
import { resolveModel } from "../domain/gemini-port.js";
import {
  assertLlmInputWithinLimits,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  isTimeoutError,
  parseStructuredOutput,
} from "./llm-contract.js";

// The production GeminiPort adapter: a plain fetch to the Generative Language REST API
//. `fetchImpl` is injectable so this can
// be unit-tested against a fake response without a network call
// (apps/lora-studio/api/CLAUDE.md "Testing the rings" — repo-ring adapters get integration
// tests against a fake/recorded response, never a live one in CI).

/** Gemini's structured-output config takes a JSON-schema subset; drop the fixture-only
 * `title` field rather than sending it upstream. */
function toResponseSchema(schema) {
  const responseSchema = { ...schema };
  delete responseSchema.title;
  return responseSchema;
}

/**
 * @param {{
 *   env: { GEMINI_API_KEY?: string },
 *   settingsRepo: import("../../settings/repo/settings.repo.js").ReturnType,
 *   tokenCipher: { decrypt: (blob: object) => string },
 *   fetchImpl?: typeof fetch,
 * }} deps
 */
export function makeRestGemini({ env, settingsRepo, tokenCipher, fetchImpl = fetch }) {
  return {
    async generateJson(prompt, schema, { images = [], tier = "default" } = {}) {
      assertLlmInputWithinLimits(prompt, images, env);
      const settings = await settingsRepo.find();
      const tokenBlob = settings?.tokensEncrypted?.gemini;
      const apiKey = tokenBlob ? tokenCipher.decrypt(tokenBlob) : env.GEMINI_API_KEY;
      if (!apiKey) {
        throw badGateway(
          "GEMINI_NOT_CONFIGURED",
          "No Gemini API key is configured (Settings, or GEMINI_API_KEY).",
        );
      }

      const model = resolveModel({
        provider: "gemini",
        tier,
        configuredModel: settings?.defaults?.planner_model,
      });
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      let response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          // The key goes in a header, never the URL, where proxies and logs would keep it.
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          signal: globalThis.AbortSignal.timeout(env.LLM_REQUEST_TIMEOUT_MS ?? DEFAULT_LLM_TIMEOUT_MS),
          body: JSON.stringify({
            contents: [{
              role: "user",
              parts: [
                { text: prompt },
                ...images.flatMap(({ key, buffer, contentType }) => [
                  { text: `REFERENCE ${key}` },
                  {
                    inline_data: {
                      mime_type: contentType,
                      data: buffer.toString("base64"),
                    },
                  },
                ]),
              ],
            }],
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: toResponseSchema(schema),
              maxOutputTokens: env.LLM_MAX_OUTPUT_TOKENS ?? DEFAULT_MAX_OUTPUT_TOKENS,
            },
            // The planner is an internal, user-authorized image-analysis step. Keep
            // the provider's safety system enabled, but avoid blocking ordinary
            // clothed-person references at the default medium threshold.
            safetySettings: [
              { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" },
              { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_ONLY_HIGH" },
              { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_ONLY_HIGH" },
              { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" },
            ],
          }),
        });
      } catch (cause) {
        if (isTimeoutError(cause)) {
          throw badGateway("GEMINI_TIMEOUT", "Gemini did not finish before the configured timeout.");
        }
        throw badGateway("GEMINI_UNREACHABLE", "Gemini could not be reached.");
      }

      if (!response.ok) {
        throw badGateway(
          "GEMINI_REQUEST_FAILED",
          `Gemini responded with ${response.status}.`,
        );
      }

      let body;
      try {
        body = await response.json();
      } catch {
        throw badGateway("GEMINI_INVALID_RESPONSE", "Gemini returned a response that was not JSON.");
      }
      // Gemini can return a 2xx response with no candidate when the prompt or an
      // attached image is blocked, truncated, or otherwise filtered. It can also
      // include non-text parts before the actual text part. Find the first text
      // part rather than assuming it is always parts[0], and preserve the upstream
      // reason in the error so the UI/logs explain the real failure.
      const candidate = body?.candidates?.[0];
      const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
      const text = parts.find((part) => typeof part?.text === "string")?.text;
      if (!text) {
        const reason = body?.promptFeedback?.blockReason || candidate?.finishReason || "unknown";
        const safety = body?.promptFeedback?.safetyRatings;
        const suffix = Array.isArray(safety) && safety.length
          ? ` Safety ratings: ${JSON.stringify(safety).slice(0, 420)}.`
          : "";
        throw badGateway(
          "GEMINI_EMPTY_RESPONSE",
          `Gemini returned no text (${reason}).${suffix}`,
        );
      }
      if (candidate?.finishReason === "MAX_TOKENS") {
        throw badGateway("GEMINI_OUTPUT_LIMIT", "Gemini reached the configured output-token limit.");
      }
      return parseStructuredOutput(text, schema, {
        provider: "Gemini",
        invalidJsonCode: "GEMINI_INVALID_JSON",
        invalidOutputCode: "GEMINI_INVALID_OUTPUT",
      });
    },
  };
}
