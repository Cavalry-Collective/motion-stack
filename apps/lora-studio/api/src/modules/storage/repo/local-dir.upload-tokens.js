import { badGateway } from "../../../shared/utils/errors.js";
import { buildBlobApiUrl } from "../../../shared/utils/job-callbacks.js";
import {
  deriveBlobUploadKey,
  mintBlobUploadToken,
} from "../../../shared/utils/local-blob-token.js";

// The local-dir counterpart of ./vercel-blob.upload-tokens.js, selected whenever the
// local-dir storage adapter is (no BLOB_READ_WRITE_TOKEN, or test mode).
//
// A Vercel Blob client token can only be signed by a real store's read/write token, so
// this deployment has none to hand out. It used to say so up front and fail the mint —
// which is precisely what broke the first run of real GPU workers against a local backend
// (UPLOAD_TOKENS_UNAVAILABLE, after minutes of GPU time). So instead the backend *serves
// the client-upload protocol itself* (../controller/blob-routes.js) and signs its own
// bearer token for it: the worker's protocol code is untouched, only `upload.api_url` and
// who signed the token differ (apps/lora-studio/workers/CONTRACTS.md "`api_url` — where the protocol is
// spoken").
//
// The token is scoped to one job and to that job's whole upload prefix, so a job that
// cannot name its files up front (`lora-train`) still needs exactly one.

/** @param {{ env: { SESSION_SECRET: string, APP_BASE_URL: string } }} deps */
export function makeLocalDirUploadTokens({ env }) {
  // Derived once per adapter, like the file-sig key in ./local-dir.storage.js.
  const key = deriveBlobUploadKey(env.SESSION_SECRET);
  const apiUrl = buildBlobApiUrl(env.APP_BASE_URL);

  /** @param {{ jobId: string, prefix: string }} claims */
  function mintJobToken({ jobId, prefix }) {
    if (!jobId || !prefix) {
      throw badGateway(
        "UPLOAD_TOKENS_UNAVAILABLE",
        "A local upload token has to be scoped to a job and its upload prefix.",
      );
    }
    return { token: mintBlobUploadToken(key, { jobId, prefix }), apiUrl };
  }

  return {
    // The token_url exchange still answers, so a worker replaying an older payload — or
    // one that asks anyway — gets a usable token rather than a 502.
    async mint({ jobId, prefix }) {
      return mintJobToken({ jobId, prefix }).token;
    },

    mintJobToken,
  };
}
