import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import {
  ApiError,
  NETWORK_ERROR_CODE,
  PAYLOAD_TOO_LARGE_CODE,
  REQUEST_TIMEOUT_CODE,
  UNEXPECTED_RESPONSE_CODE,
} from "@/services/api-error";

/**
 * Codes the UI has its own copy for. The backend's message is English only, so a
 * code with a key here reads in the chosen language; the RunPod codes also carry the
 * provider's raw words ("fetch failed"), which the user cannot act on.
 */
const COPY_BY_CODE: Record<string, MessageKey> = {
  [NETWORK_ERROR_CODE]: "error.offline",
  [PAYLOAD_TOO_LARGE_CODE]: "error.too_large",
  [REQUEST_TIMEOUT_CODE]: "error.timeout",
  INVALID_PASSWORD: "login.invalid_password",
  NOT_AUTHENTICATED: "error.not_authenticated",
  INVALID_CODE: "two_factor.invalid_code",
  CODE_ALREADY_USED: "two_factor.code_used",
  INVALID_RECOVERY_CODE: "two_factor.invalid_recovery_code",
  SIGN_IN_EXPIRED: "two_factor.sign_in_expired",
  SIGN_IN_LOCKED: "login.locked",
  SETUP_ALREADY_DONE: "setup.already_done",
  RUNPOD_UNREACHABLE: "error.runpod_unreachable",
  RUNPOD_TIMEOUT: "error.runpod_unreachable",
  RUNPOD_REQUEST_FAILED: "error.runpod_unreachable",
  RUNPOD_INVALID_RESPONSE: "error.runpod_unreachable",
  // The planner's own wording names slot ids and internal fields ("edit instruction for S01").
  PLANNER_INVALID_RESPONSE: "error.planner_incomplete",
  PLANNER_INVALID_REFERENCE: "error.planner_incomplete",
  PLANNER_SLOT_UNANSWERED: "error.planner_incomplete",
  // A retry cannot fix either: the pool's worker limit has to go up first.
  RUNPOD_POOL_DISABLED: "error.pool_disabled",
  RUNPOD_SUBMIT_REFUSED: "error.pool_disabled",
  RUNPOD_LIMIT_NOT_STORED: "error.limit_not_stored",
  POOL_RESTORE_FAILED: "error.pool_restore_failed",
  CHECKPOINT_IN_USE: "checkpoints.in_use",
  CHECKPOINT_IS_BASE: "checkpoints.is_base",
  CHECKPOINT_NOT_FOUND: "checkpoints.not_found",
  CHECKPOINT_EXISTS: "checkpoints.id_taken",
  CHECKPOINT_SOURCE_INVALID: "checkpoints.source_invalid",
  CHECKPOINT_UNKNOWN: "checkpoints.unknown",
};

/** GEMINI_NOT_CONFIGURED, RUNPOD_ENDPOINT_NOT_CONFIGURED and the like: fixable in Settings. */
const NOT_CONFIGURED_SUFFIX = "_NOT_CONFIGURED";

/**
 * The one place that turns a caught failure into copy (apps/lora-studio/web/CLAUDE.md
 * "Error copy is user-facing and actionable"). In order:
 *
 * 1. a code the UI has copy for uses that copy;
 * 2. a server-side failure (5xx) uses the caller's fallback, which names the action
 *    that failed — its message is "Something went wrong" or a provider's raw words;
 * 3. a schema validation failure (it carries per-field `details`) uses the fallback,
 *    since "The request was not valid." tells the user nothing;
 * 4. otherwise the backend's own message, which a 4xx writes to be shown
 *    (apps/lora-studio/api/CLAUDE.md "Error responses").
 *
 * Anything that is not an ApiError uses the fallback, so a service-layer message
 * string never reaches the user directly.
 */
export function errorMessage(error: unknown, fallbackKey: MessageKey): string {
  if (!(error instanceof ApiError)) return t(fallbackKey);

  const known = COPY_BY_CODE[error.code];
  if (known) return t(known);
  if (error.code.endsWith(NOT_CONFIGURED_SUFFIX)) return t("error.service_not_configured");
  if (error.code === UNEXPECTED_RESPONSE_CODE || error.status >= 500) return t(fallbackKey);
  if (error.code === "VALIDATION_FAILED" && error.details.length > 0) return t(fallbackKey);
  return error.message;
}

export function errorCorrelationId(error: unknown): string | null {
  return error instanceof ApiError ? error.correlationId : null;
}

/**
 * The error reference to show beside an action's message: only for a failure the user
 * cannot fix (a server error or an answer the app did not expect), where support needs
 * it. A refused request (4xx) already says what to change, and a reference there reads
 * as a fault.
 */
export function shownCorrelationId(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const unexpected = error.status >= 500 || error.code === UNEXPECTED_RESPONSE_CODE;
  return unexpected ? error.correlationId : null;
}

/** True when the request ran out of time rather than failing. */
export function isTimeout(error: unknown): boolean {
  return error instanceof ApiError && error.code === REQUEST_TIMEOUT_CODE;
}

/**
 * What the GPU work was, so the copy can say what to do next. Each surface stores
 * the worker's own line ("invalid_output: …", "inference_failed: CUDA out of
 * memory") and must never show it.
 */
export type WorkerFailureKind = "training" | "image" | "job";

const OUT_OF_MEMORY = /out of memory|outofmemory/i;
/** Failures where the service lost the request rather than the model failing on it. */
const LOST_REQUEST = /^(runpod_failed|timeout|timed_out|invalid_output)\b/i;

const WORKER_FAILURE_COPY: Record<
  WorkerFailureKind,
  { outOfMemory: MessageKey; lost: MessageKey; other: MessageKey }
> = {
  training: {
    outOfMemory: "failure.training_out_of_memory",
    lost: "failure.training_other",
    other: "failure.training_other",
  },
  image: {
    outOfMemory: "failure.image_other",
    lost: "failure.image_lost",
    other: "failure.image_other",
  },
  job: {
    outOfMemory: "failure.job_out_of_memory",
    lost: "failure.job_lost",
    other: "failure.job_other",
  },
};

/**
 * The copy key for a GPU worker's stored error line. A message that sends the creator
 * to Training parameters holds a `{link}` placeholder, so a screen can make that place
 * a link (TrainStage).
 */
export function workerFailureKey(raw: string | null | undefined, kind: WorkerFailureKind): MessageKey {
  const copy = WORKER_FAILURE_COPY[kind];
  const line = raw?.trim() ?? "";
  if (OUT_OF_MEMORY.test(line)) return copy.outOfMemory;
  if (LOST_REQUEST.test(line)) return copy.lost;
  return copy.other;
}

/** Plain, actionable copy for a GPU worker's stored error line. */
export function workerFailureMessage(raw: string | null | undefined, kind: WorkerFailureKind): string {
  return t(workerFailureKey(raw, kind), { link: t("train.params_link") });
}
