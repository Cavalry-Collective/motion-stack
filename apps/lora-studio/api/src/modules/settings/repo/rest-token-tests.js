import { badRequest } from "../../../shared/utils/errors.js";
import { DEFAULT_GEMINI_MODEL } from "../../gemini/domain/gemini-port.js";
import { CIVITAI_API_BASE } from "../../publishing/repo/civitai.publisher.js";
import { TENSORART_API_BASE } from "../../publishing/repo/tensorart.publisher.js";
import { describeProbe, missingTokenResult, TESTABLE, unreachableResult } from "../domain/token-tests.js";

// The production TokenTestPort adapter (../domain/token-tests.js): one cheap authenticated
// GET per provider (specs/002-wrapper-api/spec.md "Settings"). `fetchImpl` is injectable so
// this is unit-tested against fakes, never a live account (apps/lora-studio/api/CLAUDE.md "Testing
// the rings").
//
// The four probes, and why each one:
//   runpod    GET https://api.runpod.ai/v2/{endpointId}/health  — the documented endpoint
//             health call; proves the key AND that the configured endpoint exists.
//   gemini    GET https://generativelanguage.googleapis.com/v1beta/models?key=…  — the
//             model list; the smallest call that validates an API key.
//   civitai   GET https://civitai.com/api/v1/me  — Civitai's documented whoami
//             (https://developer.civitai.com/site/reference/users.md).
//   tensorart GET https://ap-east-1.tensorart.cloud/v1/models/{id}  — TAMS documents **no**
//             whoami or account endpoint, so the closest honest probe is an authenticated
//             read of a model: 401/403 means the credential was rejected, 200 or 404 means
//             it was accepted (https://tams-docs.tensor.art/docs/api/apis/tams-api/).

const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const RUNPOD_API_BASE = "https://api.runpod.ai/v2";
const XAI_API_BASE = "https://api.x.ai/v1";

// Any model id works — the probe reads the status code, not the model. Overridable through
// settings.defaults.tensorart_probe_model when TensorArt retires this one.
const TENSORART_PROBE_MODEL = "603802101223697353";

/**
 * @param {{
 *   env: Record<string, string | undefined>,
 *   settingsRepo: { find: () => Promise<object | null> },
 *   tokenCipher: { decrypt: (blob: object) => string },
 *   runpodEndpoints: { forKind: (kind: string) => Promise<string> },
 *   fetchImpl?: typeof fetch,
 * }} deps
 */
export function makeRestTokenTests({ env, settingsRepo, tokenCipher, runpodEndpoints, fetchImpl = fetch }) {
  /** Settings first, env as the bootstrap fallback — the precedence every adapter uses. */
  function tokenFrom(settings, name, envKey) {
    const blob = settings?.tokensEncrypted?.[name];
    return blob ? tokenCipher.decrypt(blob) : (env[envKey] ?? null);
  }

  async function probe(url, { headers = {}, provider, okDetail }) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: globalThis.AbortSignal.timeout(15_000),
      });
    } catch (cause) {
      return unreachableResult(provider, cause);
    }
    return describeProbe({ status: response.status, provider, okDetail });
  }

  return {
    async test(name) {
      if (!TESTABLE.includes(name)) {
        throw badRequest("TOKEN_NOT_TESTABLE", `There is no test for "${name}".`);
      }

      const settings = await settingsRepo.find();

      switch (name) {
        case "runpod": {
          const key = tokenFrom(settings, "runpod", "RUNPOD_API_KEY");
          if (!key) return missingTokenResult("RunPod");
          const endpointId = await runpodEndpoints.forKind("lora_train");
          return probe(`${RUNPOD_API_BASE}/${endpointId}/health`, {
            headers: { authorization: `Bearer ${key}` },
            provider: "RunPod",
            okDetail: `Key accepted; endpoint ${endpointId} answered.`,
          });
        }

        case "gemini": {
          const key = tokenFrom(settings, "gemini", "GEMINI_API_KEY");
          if (!key) return missingTokenResult("Gemini");
          const model = settings?.defaults?.planner_model || DEFAULT_GEMINI_MODEL;
          return probe(`${GEMINI_MODELS_URL}?key=${encodeURIComponent(key)}`, {
            provider: "Gemini",
            okDetail: `Key accepted; ${model} is the configured model.`,
          });
        }

        case "xai": {
          const key = tokenFrom(settings, "xai", "XAI_API_KEY");
          if (!key) return missingTokenResult("xAI");
          // OpenAI-compatible listing endpoint — the closest xAI has to a whoami, and it
          // costs nothing to call.
          return probe(`${XAI_API_BASE}/models`, {
            headers: { authorization: `Bearer ${key}` },
            provider: "xAI",
            okDetail: "Key accepted by /v1/models.",
          });
        }

        case "civitai": {
          const key = tokenFrom(settings, "civitai", "CIVITAI_TOKEN");
          if (!key) return missingTokenResult("Civitai");
          return probe(`${CIVITAI_API_BASE}/me`, {
            headers: { authorization: `Bearer ${key}` },
            provider: "Civitai",
            okDetail: "Token accepted by /api/v1/me.",
          });
        }

        case "tensorart":
        default: {
          const key = tokenFrom(settings, "tensorart", "TENSORART_TOKEN");
          if (!key) return missingTokenResult("TensorArt");
          const model = settings?.defaults?.tensorart_probe_model || TENSORART_PROBE_MODEL;
          return probe(`${TENSORART_API_BASE}/v1/models/${model}`, {
            headers: { authorization: `Bearer ${key}` },
            provider: "TensorArt",
            okDetail: "Token accepted (TAMS has no whoami endpoint; this reads a model).",
          });
        }
      }
    },
  };
}
