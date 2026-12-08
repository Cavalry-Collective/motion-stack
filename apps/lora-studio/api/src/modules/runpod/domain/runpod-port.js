// The RunPod Serverless port (apps/lora-studio/api/CLAUDE.md "Dependency rule"). Services submit
// GPU work through this shape only; whether that reaches api.runpod.ai or the in-process
// stub is a composition-root decision (src/container.js).
//
// @typedef {Object} RunpodSubmission
// @property {string} id RunPod's request id — the handle for status/cancel, stored on
//   the job row as `runpod_request_id`.
// @property {string} status RunPod's own status word (`IN_QUEUE` on a fresh submit).
//
// @typedef {Object} RunpodPort
// @property {(endpointId: string, input: object, webhookUrl?: string | null, options?: { policy?: { executionTimeout: number, ttl: number } }) => Promise<RunpodSubmission>} submit
//   POST /v2/{endpointId}/run — `input` is the verbatim worker contract (apps/lora-studio/workers/CONTRACTS.md).
// @property {(endpointId: string, requestId: string) => Promise<{ id: string, status: string, output?: unknown, error?: unknown }>} status
// @property {(endpointId: string, requestId: string) => Promise<{ id: string, status: string }>} cancel
// @property {(endpointId: string) => Promise<{ jobs: { inQueue: number }, workers: Record<string, number> }>} health

// Which endpoint id a job type runs on. The three ids live in the settings row (so they
// can change without a redeploy) with the RUNPOD_ENDPOINT_* env vars as the bootstrap
// fallback (specs/002-wrapper-api/spec.md "Data model").
export const ENDPOINT_KINDS = {
  qwen_edit: "RUNPOD_ENDPOINT_QWEN_EDIT",
  lora_train: "RUNPOD_ENDPOINT_LORA_TRAIN",
  preview: "RUNPOD_ENDPOINT_PREVIEW",
};

export const RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE = "RUNPOD_SUBMIT_OUTCOME_UNKNOWN";

export function isRunpodSubmitOutcomeUnknown(error) {
  return error?.code === RUNPOD_SUBMIT_OUTCOME_UNKNOWN_CODE;
}

/**
 * A pool that cannot take work: switched off by the owner, or refused outright by RunPod.
 * Submitters pass these through unwrapped, so the screen can say what to fix instead of
 * a generic "could not be submitted" (specs/011-reliable-generation FR-007).
 */
export function isRunpodPoolRefusal(error) {
  return error?.code === "RUNPOD_POOL_DISABLED" || error?.code === "RUNPOD_SUBMIT_REFUSED";
}

// Per-request policies mirror the endpoint settings in apps/lora-studio/workers/README.md and keep a
// configuration drift from turning into an unbounded or prematurely-killed GPU job.
// Batch expansion is intentionally longer than one edit: it processes up to 50 images
// serially inside one worker delivery.
export const RUNPOD_JOB_POLICIES = {
  qwen_edit: { executionTimeout: 40 * 60_000, ttl: 3 * 60 * 60_000 },
  dataset_batch: { executionTimeout: 90 * 60_000, ttl: 6 * 60 * 60_000 },
  lora_train: { executionTimeout: 3 * 60 * 60_000, ttl: 6 * 60 * 60_000 },
  preview: { executionTimeout: 30 * 60_000, ttl: 2 * 60 * 60_000 },
  readiness: { executionTimeout: 15_000, ttl: 30_000 },
};

// https://docs.runpod.io/serverless/endpoints/operation-reference — the six statuses a
// job can report, mapped onto our own five (modules/jobs/domain/job.js). A webhook only
// fires on a terminal one, but /status can answer with either of the first two.
const JOB_STATUS_BY_RUNPOD_STATUS = {
  IN_QUEUE: "queued",
  IN_PROGRESS: "running",
  COMPLETED: "succeeded",
  FAILED: "failed",
  TIMED_OUT: "failed",
  CANCELLED: "terminated",
};

/**
 * @param {string} runpodStatus
 * @returns {string | null} null when RunPod reports a status we do not know — the caller
 *   must treat that as "outcome unclear", never as success (apps/lora-studio/api/CLAUDE.md
 *   "Unclear outcomes").
 */
export function toJobStatus(runpodStatus) {
  return JOB_STATUS_BY_RUNPOD_STATUS[runpodStatus] ?? null;
}

// "unhealthy" is deliberately excluded — a worker in that state cannot pick up the
// queue either, so counting it as live would mask the same wedge this guards against.
//
// "idle" is excluded from this list and folded in below instead: RunPod reports an idle
// worker in `ready` as well, so adding both counts the same machine twice. Observed on
// two endpoints at once — one reporting idle 4 / ready 4 for four rented workers, and
// a second endpoint reporting idle 1 / ready 1 / throttled 1 for two — which is how the
// topbar came to say "8 workers up" over four (vstack review comment ctxrmg8).
const LIVE_WORKER_STATES = ["initializing", "running", "throttled"];

/**
 * How many workers are in a state that could pick up work right now. `null` when the
 * health body has no worker counts to read — distinct from `0`, which is a real
 * answer (../service/cycle-endpoint-workers.js polls this to confirm a drain emptied
 * the endpoint; ./endpoint-health.js `classifyEndpointHealth` also weighs queue depth).
 *
 * @param {{ workers?: Record<string, number> } | null | undefined} health
 */
export function countLiveWorkers(health) {
  const workers = health?.workers;
  if (!workers) return null;
  // `max`, not a sum: the two overlap, and which of them is the larger depends on how
  // much of the endpoint is busy. Taking the larger can never report fewer workers than
  // either figure alone, so an endpoint is never called empty while one says otherwise.
  const availableNow = Math.max(workers.ready || 0, workers.idle || 0);
  return LIVE_WORKER_STATES.reduce((sum, state) => sum + (workers[state] || 0), availableNow);
}

