import { badRequest, unauthorized } from "../../../shared/utils/errors.js";
import { secretsMatch } from "../../../shared/utils/secrets.js";
import { isTerminal } from "../domain/job.js";

/**
 * POST /internal/v1/blob/token — the backend half of the Vercel Blob client-upload
 * exchange, for workers instead of browsers (apps/lora-studio/workers/CONTRACTS.md "Files out";
 * apps/lora-studio/workers/common/lorastudio_common/blob.py `_token_for`). The worker posts the same body
 * @vercel/blob's browser client posts and expects the same `{clientToken}` reply.
 *
 * Two things are checked before a token is signed, because a client token authorises a
 * real write to our store:
 *   - the caller presents the job's progress secret (its own credential — the webhook
 *     secret is RunPod's), and the job is still running;
 *   - the pathname it asks for is inside that job's own upload prefix, so a leaked secret
 *     cannot be used to overwrite another workflow's files (apps/lora-studio/api/CLAUDE.md
 *     "Ownership").
 */
export function makeMintUploadToken({ jobsRepo, uploadTokenPort }) {
  return async function mintUploadToken({ jobId, secret, pathname, multipart }) {
    const job = jobId ? await jobsRepo.findById(jobId) : null;
    if (!job || !secretsMatch(secret, job.progressSecret)) {
      throw unauthorized("JOB_CALLBACK_NOT_AUTHORISED", "This callback is not authorised.");
    }
    if (isTerminal(job.status)) {
      throw unauthorized("JOB_ALREADY_FINISHED", "This job has already finished.");
    }

    // A batch writes every item in one worker run, so its scope is the prefix recorded when
    // it was submitted (../../dataset/service/submit-dataset-batch.js) rather than any one
    // item's. A single-item job still scopes to the prefix on its own input.
    const prefix = job.payload?.uploadPrefix ?? job.payload?.input?.upload?.prefix;
    if (!prefix || !pathname.startsWith(`${prefix}/`)) {
      throw badRequest("UPLOAD_PATHNAME_NOT_ALLOWED", "That pathname is outside this job's upload prefix.");
    }

    // The job and its prefix ride along because a deployment with no Blob store signs its
    // own prefix-scoped token instead of a Vercel one (modules/storage/repo/
    // local-dir.upload-tokens.js); the vercel-blob adapter ignores them.
    return uploadTokenPort.mint({ pathname, multipart, jobId: job.id, prefix });
  };
}
