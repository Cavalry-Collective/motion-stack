import Ajv from "ajv";

import { badGateway, badRequest } from "../../../shared/utils/errors.js";

const DEFAULT_MAX_INPUT_TOKENS = 32_768;
const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384;
export const DEFAULT_LLM_TIMEOUT_MS = 180_000;

// All response schemas in this app use the same small JSON-Schema/OpenAPI subset.
// Compile each object once; provider-side structured output is still untrusted at this
// boundary and must pass the same declared schema locally before a use case sees it.
const ajv = new Ajv({ allErrors: true, strict: false });
const validators = new WeakMap();

function validatorFor(schema) {
  let validate = validators.get(schema);
  if (!validate) {
    validate = ajv.compile(schema);
    validators.set(schema, validate);
  }
  return validate;
}

/**
 * Provider tokenizers are not exposed by these fetch adapters. UTF-8 bytes / 3 is a
 * conservative preflight for the English and CJK prompts this product accepts; the
 * provider's usage field remains the authoritative post-call count.
 */
export function estimateInputTokens(text) {
  return Math.ceil(Buffer.byteLength(String(text), "utf8") / 3);
}

export function assertLlmInputWithinLimits(prompt, images, env) {
  const maxInputTokens = env.LLM_MAX_INPUT_TOKENS ?? DEFAULT_MAX_INPUT_TOKENS;
  const estimatedTokens = estimateInputTokens(prompt);
  if (estimatedTokens > maxInputTokens) {
    throw badRequest(
      "LLM_INPUT_TOO_LARGE",
      `The model input is approximately ${estimatedTokens} tokens; the configured limit is ${maxInputTokens}.`,
    );
  }

  const maxImageBytes = env.LLM_MAX_IMAGE_BYTES ?? DEFAULT_MAX_IMAGE_BYTES;
  for (const image of images) {
    if (!Buffer.isBuffer(image?.buffer) || image.buffer.byteLength > maxImageBytes) {
      throw badRequest(
        "LLM_IMAGE_TOO_LARGE",
        `Each model image must be available and no larger than ${maxImageBytes} bytes.`,
      );
    }
  }
}

export function parseStructuredOutput(text, schema, { invalidJsonCode, invalidOutputCode, provider }) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw badGateway(invalidJsonCode, `${provider} returned a response that was not valid JSON.`);
  }

  const validate = validatorFor(schema);
  if (!validate(value)) {
    throw badGateway(invalidOutputCode, `${provider} returned JSON that did not match the declared schema.`);
  }
  return value;
}

export function isTimeoutError(error) {
  return error?.name === "AbortError" || error?.name === "TimeoutError";
}
