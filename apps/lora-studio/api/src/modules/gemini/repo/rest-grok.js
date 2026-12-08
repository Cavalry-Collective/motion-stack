import { badGateway } from "../../../shared/utils/errors.js";
import { resolveModel } from "../domain/gemini-port.js";
import {
  assertLlmInputWithinLimits,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  isTimeoutError,
  parseStructuredOutput,
} from "./llm-contract.js";

const XAI_API_URL = "https://api.x.ai/v1/chat/completions";

function toResponseFormat(schema) {
  const { title, ...body } = schema;
  return {
    type: "json_schema",
    json_schema: {
      name: title || "planner_response",
      strict: true,
      schema: body,
    },
  };
}

/** xAI's OpenAI-compatible multimodal adapter. */
export function makeRestGrok({ env, settingsRepo, tokenCipher, fetchImpl = fetch }) {
  return {
    async generateJson(prompt, schema, { images = [], tier = "default" } = {}) {
      assertLlmInputWithinLimits(prompt, images, env);
      const settings = await settingsRepo.find();
      const tokenBlob = settings?.tokensEncrypted?.xai;
      const apiKey = tokenBlob ? tokenCipher.decrypt(tokenBlob) : env.XAI_API_KEY;
      if (!apiKey) {
        throw badGateway("GROK_NOT_CONFIGURED", "No xAI API key is configured (Settings, or XAI_API_KEY).");
      }

      const model = resolveModel({
        provider: "grok",
        tier,
        configuredModel: settings?.defaults?.planner_model,
      });
      const content = [
        { type: "text", text: prompt },
        ...images.flatMap(({ key, buffer, contentType }) => [
          { type: "text", text: `REFERENCE ${key}` },
          {
            type: "image_url",
            image_url: { url: `data:${contentType};base64,${buffer.toString("base64")}` },
          },
        ]),
      ];
      let response;
      try {
        response = await fetchImpl(XAI_API_URL, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          signal: globalThis.AbortSignal.timeout(env.LLM_REQUEST_TIMEOUT_MS ?? DEFAULT_LLM_TIMEOUT_MS),
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content }],
            response_format: toResponseFormat(schema),
            max_tokens: env.LLM_MAX_OUTPUT_TOKENS ?? DEFAULT_MAX_OUTPUT_TOKENS,
          }),
        });
      } catch (cause) {
        if (isTimeoutError(cause)) {
          throw badGateway("GROK_TIMEOUT", "Grok did not finish before the configured timeout.");
        }
        throw badGateway("GROK_UNREACHABLE", "Grok could not be reached.");
      }

      if (!response.ok) {
        throw badGateway("GROK_REQUEST_FAILED", `Grok responded with ${response.status}.`);
      }

      let body;
      try {
        body = await response.json();
      } catch {
        throw badGateway("GROK_INVALID_RESPONSE", "Grok returned a response that was not JSON.");
      }
      const text = body?.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) {
        throw badGateway("GROK_EMPTY_RESPONSE", "Grok returned no text content.");
      }
      if (body?.choices?.[0]?.finish_reason === "length") {
        throw badGateway("GROK_OUTPUT_LIMIT", "Grok reached the configured output-token limit.");
      }
      return parseStructuredOutput(text, schema, {
        provider: "Grok",
        invalidJsonCode: "GROK_INVALID_JSON",
        invalidOutputCode: "GROK_INVALID_OUTPUT",
      });
    },
  };
}
