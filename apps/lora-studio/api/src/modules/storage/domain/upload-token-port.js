// The upload-token port (apps/lora-studio/api/CLAUDE.md "Dependency rule"). Workers hold no Blob
// credentials, so every file they write is authorised by a token this backend mints
// (apps/lora-studio/workers/CONTRACTS.md "Files out").
//
// @typedef {Object} UploadTokenPort
// @property {(input: { pathname: string, multipart: boolean, jobId?: string, prefix?: string }) => Promise<string>} mint
//   Resolves to a `vercel_blob_client_<storeId>_<payload>` token for one exact pathname.
//   `jobId`/`prefix` are what the local-dir adapter scopes its own token to; the
//   vercel-blob adapter ignores them, since a real client token is pathname-scoped by
//   the store itself.
// @property {((input: { jobId: string, prefix: string }) => { token: string, apiUrl: string })} [mintJobToken]
//   **Local-dir only, and the marker for that mode.** Returns the single prefix-scoped
//   token a whole job uploads with, plus the `api_url` that speaks the client-upload
//   protocol — this backend's own mount, because a deployment with no Blob store cannot
//   mint a token Vercel would accept (../repo/local-dir.upload-tokens.js). Synchronous:
//   it is pure crypto. Absent on the vercel-blob adapter, which is how a caller tells
//   the two deployments apart without naming either.

// The only `upload.kind` in the contract.
export const UPLOAD_KIND = "vercel-blob-client-token";

// The event name @vercel/blob's client posts to a handleUpload route, and the one
// apps/lora-studio/workers/common/lorastudio_common/blob.py reproduces.
export const GENERATE_CLIENT_TOKEN_EVENT = "blob.generate-client-token";

// A trained .safetensors is 150-300 MB and CONTRACTS.md requires headroom above 300 MB.
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

// A training run can outlive the SDK's 1 hour default several times over, and a token
// that expires mid-run costs the whole GPU run (apps/lora-studio/workers/CONTRACTS.md "Files out").
export const UPLOAD_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * The `upload` object handed to a worker — one of the contract's two forms, chosen by
 * which deployment this is (apps/lora-studio/workers/CONTRACTS.md "Files out"):
 *
 *   - **Blob store present:** `token_url`, exchanged once per file. A Vercel client token
 *     authorises one exact pathname, and `lora-train` does not know its filenames until
 *     the run is under way, so the exchange cannot be skipped.
 *   - **Local-dir storage:** a pre-minted `token` covering the job's whole prefix, plus
 *     the `api_url` of this backend's own protocol mount. There is no Blob store to mint
 *     against, so the exchange has nothing to return and is left off entirely.
 *
 * @param {{ prefix: string, tokenUrl: string, tokenHeaders: Record<string, string>, token?: string, apiUrl?: string }} input
 */
export function buildUploadTarget({ prefix, tokenUrl, tokenHeaders, token, apiUrl }) {
  const target = { kind: UPLOAD_KIND, prefix, access: "public" };

  if (token) target.token = token;
  else Object.assign(target, { token_url: tokenUrl, token_headers: tokenHeaders });

  if (apiUrl) target.api_url = apiUrl;
  return target;
}
