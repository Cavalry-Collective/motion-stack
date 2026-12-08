import { badGateway, notFound } from "../../../shared/utils/errors.js";
import { RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE } from "../domain/runpod-port.js";
import { makeResolveRunpodApiKey } from "./runpod-api-key.js";

// The production RunpodPort adapter (../domain/runpod-port.js): plain fetch against the
// Serverless REST API. Shapes verified against
// https://docs.runpod.io/serverless/endpoints/operations and
// https://docs.runpod.io/serverless/endpoints/operation-reference (2026-07-26):
//
//   POST /v2/{endpointId}/run          {input, webhook?}  -> {id, status: "IN_QUEUE"}
//   GET  /v2/{endpointId}/status/{id}                     -> {id, status, output?, ...}
//   POST /v2/{endpointId}/cancel/{id}                     -> {id, status: "CANCELLED"}
//   GET  /v2/{endpointId}/health                          -> {jobs: {...}, workers: {...}}
//
// all with `Authorization: Bearer <api key>`. `fetchImpl` is injectable so this is
// unit-tested against fakes rather than a live endpoint (apps/lora-studio/api/CLAUDE.md
// "Testing the rings").

const API_BASE_URL = "https://api.runpod.ai/v2";

/**
 * @param {{
 *   env: { RUNPOD_API_KEY?: string },
 *   settingsRepo: { find: () => Promise<{ tokensEncrypted: Record<string, object> } | null> },
 *   tokenCipher: { decrypt: (blob: object) => string },
 *   fetchImpl?: typeof fetch,
 * }} deps
 */
export function makeRestRunpod({ env, settingsRepo, tokenCipher, fetchImpl = fetch }) {
  const apiKey = makeResolveRunpodApiKey({ env, settingsRepo, tokenCipher });

  async function request(method, path, body) {
    const key = await apiKey();
    const isSubmission = method === "POST" && path.endsWith("/run");

    let response;
    try {
      response = await fetchImpl(`${API_BASE_URL}${path}`, {
        method,
        signal: globalThis.AbortSignal.timeout(env.RUNPOD_REQUEST_TIMEOUT_MS ?? 15_000),
        headers: {
          authorization: `Bearer ${key}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (cause) {
      // A dropped /run response cannot tell us whether RunPod accepted the job. The
      // webhook may still arrive, so callers preserve the local row for reconciliation
      // instead of retrying paid work or closing it as a definite failure.
      if (isSubmission) {
        throw badGateway(
          RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE,
          "RunPod may have accepted the job, but its submission response was lost.",
        );
      }
      if (cause?.name === "AbortError" || cause?.name === "TimeoutError") {
        throw badGateway("RUNPOD_TIMEOUT", "RunPod did not respond before the configured timeout.");
      }
      throw badGateway("RUNPOD_UNREACHABLE", `RunPod could not be reached: ${cause.message}`);
    }

    if (!response.ok) {
      // A 404 means RunPod has forgotten the request (expired or never existed) —
      // distinct from a transient failure, so the caller can treat it as terminal
      // rather than retrying forever (../../jobs/service/reconcile-runpod-jobs.js).
      if (response.status === 404) {
        throw notFound("RUNPOD_REQUEST_NOT_FOUND", "RunPod has no record of this request.");
      }
      if (isSubmission && response.status >= 500) {
        throw badGateway(
          RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE,
          `RunPod returned ${response.status} after receiving the submission; its outcome is unknown.`,
        );
      }
      // RunPod's own words go into the message so the one log line for this failure says
      // why. A 409 on /run is RunPod refusing the job outright, seen when the endpoint's
      // worker limit is 0 (specs/011-reliable-generation R3).
      const reason = await readReason(response);
      if (isSubmission && response.status === 409) {
        throw badGateway("RUNPOD_SUBMIT_REFUSED", `RunPod refused the job (409)${reason}`);
      }
      throw badGateway("RUNPOD_REQUEST_FAILED", `RunPod responded with ${response.status}${reason}`);
    }

    try {
      return await response.json();
    } catch {
      if (isSubmission) {
        throw badGateway(
          RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE,
          "RunPod accepted the submission but returned an unreadable response.",
        );
      }
      throw badGateway("RUNPOD_INVALID_RESPONSE", "RunPod returned a response that was not JSON.");
    }
  }

  return {
    async submit(endpointId, input, webhookUrl = null, { policy } = {}) {
      const body = {
        input,
        ...(webhookUrl ? { webhook: webhookUrl } : {}),
        ...(policy ? { policy } : {}),
      };
      const result = await request("POST", `/${encodeURIComponent(endpointId)}/run`, body);
      if (!result?.id) {
        throw badGateway(
          RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE,
          "RunPod accepted the job but returned no request id.",
        );
      }
      return { id: result.id, status: result.status ?? "IN_QUEUE" };
    },

    async status(endpointId, requestId) {
      return request("GET", `/${encodeURIComponent(endpointId)}/status/${encodeURIComponent(requestId)}`);
    },

    async cancel(endpointId, requestId) {
      return request("POST", `/${encodeURIComponent(endpointId)}/cancel/${encodeURIComponent(requestId)}`);
    },

    async health(endpointId) {
      return request("GET", `/${encodeURIComponent(endpointId)}/health`);
    },
  };
}

const REASON_LIMIT = 300;

/** RunPod's response body, truncated, as a sentence ending; "." when there is none. */
async function readReason(response) {
  const body = await response.text?.().catch(() => "");
  const trimmed = (body ?? "").trim();
  return trimmed ? `: ${trimmed.slice(0, REASON_LIMIT)}` : ".";
}
