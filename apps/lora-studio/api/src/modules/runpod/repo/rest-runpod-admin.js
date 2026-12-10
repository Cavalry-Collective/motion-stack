import { badGateway } from "../../../shared/utils/errors.js";
import { WORKER_STATUSES } from "../domain/runpod-admin-port.js";
import { makeResolveRunpodApiKey } from "./runpod-api-key.js";

// The production RunpodAdminPort adapter (../domain/runpod-admin-port.js): RunPod's
// account/endpoint APIs. Two hosts, because RunPod splits them that way:
//
//   GET   api.runpod.io/v2/serverless/{id}                  -> {..., workers: {max, min}}
//     verified on production (2026-12-04); rest.runpod.io, used before, no longer resolves
//   PATCH api.runpod.io/v2/serverless/{id} {workers: {max}}
//     from RunPod's reference, so every change is read back
//   GET   api.runpod.io/v2/serverless/{id}/workers          -> {workers: [...], summary}
//     verified on production (2026-10-25); no uptime field, so `startedAt` carries it
//   POST  api.runpod.ai/v2/{id}/purge-queue             -> {removed, status}
//     the Serverless job API's own operation (docs.runpod.io operation reference)
//   POST  api.runpod.io/graphql  myself { clientBalance currentSpendPerHr }
//     the account's credit, which no REST endpoint reports; verified on production (2026-12-11)
//
// `fetchImpl` is injectable so this is unit-tested against fakes rather than a live
// endpoint (apps/lora-studio/api/CLAUDE.md "Testing the rings").

const WORKERS_BASE_URL = "https://api.runpod.io/v2/serverless";
const SERVERLESS_BASE_URL = "https://api.runpod.ai/v2";
const GRAPHQL_URL = "https://api.runpod.io/graphql";
const BALANCE_QUERY = "query { myself { clientBalance currentSpendPerHr } }";

/**
 * @param {{
 *   env: { RUNPOD_API_KEY?: string },
 *   settingsRepo: { find: () => Promise<{ tokensEncrypted: Record<string, object> } | null> },
 *   tokenCipher: { decrypt: (blob: object) => string },
 *   fetchImpl?: typeof fetch,
 * }} deps
 */
export function makeRestRunpodAdmin({ env, settingsRepo, tokenCipher, fetchImpl = fetch }) {
  const apiKey = makeResolveRunpodApiKey({ env, settingsRepo, tokenCipher });

  async function request(method, url, body) {
    const key = await apiKey();

    let response;
    try {
      response = await fetchImpl(url, {
        method,
        signal: globalThis.AbortSignal.timeout(env.RUNPOD_REQUEST_TIMEOUT_MS ?? 15_000),
        headers: {
          authorization: `Bearer ${key}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (cause) {
      if (cause?.name === "AbortError" || cause?.name === "TimeoutError") {
        throw badGateway("RUNPOD_TIMEOUT", "RunPod did not respond before the configured timeout.");
      }
      throw badGateway("RUNPOD_UNREACHABLE", `RunPod could not be reached: ${cause.message}`);
    }

    if (!response.ok) {
      throw badGateway("RUNPOD_REQUEST_FAILED", `RunPod responded with ${response.status}.`);
    }

    try {
      return await response.json();
    } catch {
      throw badGateway("RUNPOD_INVALID_RESPONSE", "RunPod returned a response that was not JSON.");
    }
  }

  const endpointUrl = (endpointId) => `${WORKERS_BASE_URL}/${encodeURIComponent(endpointId)}`;

  async function getWorkersMax(endpointId) {
    const endpoint = await request("GET", endpointUrl(endpointId));
    if (typeof endpoint?.workers?.max !== "number") {
      throw badGateway("RUNPOD_INVALID_RESPONSE", "RunPod returned an endpoint with no worker maximum.");
    }
    return endpoint.workers.max;
  }

  return {
    getWorkersMax,

    async setWorkersMax(endpointId, workersMax) {
      await request("PATCH", endpointUrl(endpointId), { workers: { max: workersMax } });
      const stored = await getWorkersMax(endpointId);
      if (stored !== workersMax) {
        throw badGateway(
          "RUNPOD_LIMIT_NOT_STORED",
          `RunPod was asked for a worker limit of ${workersMax} and kept ${stored}.`,
        );
      }
    },

    async listWorkers(endpointId) {
      const body = await request("GET", `${endpointUrl(endpointId)}/workers`);
      if (!Array.isArray(body?.workers)) {
        throw badGateway("RUNPOD_INVALID_RESPONSE", "RunPod returned a worker list with no workers.");
      }
      return body.workers.map(toEndpointWorker);
    },

    async purgeQueue(endpointId) {
      const body = await request("POST", `${SERVERLESS_BASE_URL}/${encodeURIComponent(endpointId)}/purge-queue`);
      return { removed: typeof body?.removed === "number" ? body.removed : 0 };
    },

    async getBalance() {
      const body = await request("POST", GRAPHQL_URL, { query: BALANCE_QUERY });
      const account = body?.data?.myself;
      // GraphQL answers 200 with an `errors` array, so a refused query reaches here.
      if (body?.errors?.length || typeof account?.clientBalance !== "number") {
        throw badGateway("RUNPOD_INVALID_RESPONSE", "RunPod returned no account balance.");
      }
      return {
        balance: account.clientBalance,
        spendPerHour: typeof account.currentSpendPerHr === "number" ? account.currentSpendPerHr : 0,
      };
    },

    canTerminateWorker: false,
  };
}

/** RunPod's worker → the port's EndpointWorker. An unknown status reads as unhealthy. */
function toEndpointWorker(worker) {
  const status = String(worker.status ?? "").toLowerCase();
  return {
    id: worker.id,
    status: WORKER_STATUSES.includes(status) ? status : "unhealthy",
    gpu: worker.gpuTypeId ?? null,
    dataCenter: worker.dataCenterId ?? null,
    startedAt: worker.startedAt ?? null,
    isStale: worker.isStale === true,
  };
}
