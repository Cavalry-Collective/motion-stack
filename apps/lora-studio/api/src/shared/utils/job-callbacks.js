// The callback surface a GPU job is handed when it is submitted: where RunPod posts the
// result, where the worker posts progress, and where it mints upload tokens. Pure string
// building — no I/O, no framework (apps/lora-studio/api/CLAUDE.md "Folder layout").
//
// It lives in shared/ rather than in either module because both sides need it and neither
// owns it: the dataset module writes these URLs into a job input, the jobs module's
// controller reads the request back off them.

import { absoluteUrl } from "./urls.js";

// apps/lora-studio/workers/CONTRACTS.md fixes X-Job-Secret for progress; `upload.token_headers` is
// backend-defined, so the token route reuses the same pair plus the job id.
export const JOB_SECRET_HEADER = "x-job-secret";
export const JOB_ID_HEADER = "x-job-id";

export const RUNPOD_WEBHOOK_PATH = "/internal/v1/webhooks/runpod";
export const UPLOAD_TOKEN_PATH = "/internal/v1/blob/token";
// This backend's own mount of the Vercel Blob client-upload protocol, handed to workers
// as `upload.api_url` in place of vercel.com when files are stored locally
// (../../modules/storage/controller/blob-routes.js; apps/lora-studio/workers/CONTRACTS.md "`api_url` —
// where the protocol is spoken"). The worker appends `/?pathname=…` and `/mpu?pathname=…`
// to it, so it must carry no trailing slash.
export const BLOB_API_PATH = "/internal/v1/blob";

/**
 * RunPod posts the job result here. The job id and its webhook secret ride in the query
 * string because RunPod sends the worker's payload as the body and offers no way to add
 * headers of our own (specs/002-wrapper-api/spec.md "Jobs & callbacks").
 *
 * @param {string} baseUrl APP_BASE_URL
 * @param {{ id: string, webhookSecret: string }} job
 */
export function buildRunpodWebhookUrl(baseUrl, job) {
  const url = new URL(RUNPOD_WEBHOOK_PATH, baseUrl);
  url.searchParams.set("job", job.id);
  url.searchParams.set("secret", job.webhookSecret);
  return url.toString();
}

/**
 * @param {string} baseUrl
 * @param {{ id: string }} job
 */
export function buildProgressUrl(baseUrl, job) {
  return absoluteUrl(baseUrl, `/internal/v1/jobs/${job.id}/progress`);
}

/** @param {string} baseUrl */
export function buildUploadTokenUrl(baseUrl) {
  return absoluteUrl(baseUrl, UPLOAD_TOKEN_PATH);
}

/** @param {string} baseUrl */
export function buildBlobApiUrl(baseUrl) {
  return absoluteUrl(baseUrl, BLOB_API_PATH);
}

/**
 * The headers a worker replays on every token request. The progress secret is the
 * worker's own credential (the webhook secret is RunPod's), so both worker-initiated
 * callbacks are gated by the same one.
 *
 * @param {{ id: string, progressSecret: string }} job
 */
export function buildUploadTokenHeaders(job) {
  return { [JOB_ID_HEADER]: job.id, [JOB_SECRET_HEADER]: job.progressSecret };
}

/**
 * The upload half of a job's callbacks, in the one shape every job builder consumes.
 *
 * `local` is what `uploadTokenPort.mintJobToken` returned, or null when this deployment
 * has a real Blob store (../../modules/storage/domain/upload-token-port.js). It is minted
 * by the caller rather than here so this module stays a pure string builder — which of
 * the contract's two `upload` forms results is then decided in one place,
 * `buildUploadTarget`.
 *
 * @param {string} baseUrl APP_BASE_URL
 * @param {{ id: string, progressSecret: string }} job
 * @param {{ token: string, apiUrl: string } | null} [local]
 */
export function buildUploadCallbacks(baseUrl, job, local = null) {
  return {
    tokenUrl: buildUploadTokenUrl(baseUrl),
    tokenHeaders: buildUploadTokenHeaders(job),
    uploadToken: local?.token,
    uploadApiUrl: local?.apiUrl,
  };
}
