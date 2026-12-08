import { createHmac, hkdfSync } from "node:crypto";

import { secretsMatch } from "./secrets.js";

// The bearer token a worker presents to the backend's own Blob-protocol mount
// (modules/storage/controller/blob-routes.js), used only when this deployment stores
// files locally and therefore has no Vercel Blob store to mint a real client token
// against (modules/storage/repo/local-dir.upload-tokens.js; apps/lora-studio/workers/CONTRACTS.md
// "`api_url` — where the protocol is spoken").
//
// The signing key is derived from SESSION_SECRET exactly as file-sig.js and
// token-cipher.js derive theirs — HKDF with a salt of its own, so an upload token can
// never be replayed as a file signature or a token-encryption key, or vice versa.
const BLOB_UPLOAD_SALT = "lora-studio-blob-upload";
const KEY_BYTES = 32;

// apps/lora-studio/workers/common/lorastudio_common/blob.py reads the store id out of the token as its
// fourth `_`-separated segment and sends it as `x-vercel-blob-store-id`, so a local token
// has to keep that shape even though there is no store behind it.
const TOKEN_PREFIX = "vercel_blob_client_local_";

/** @param {string} sessionSecret */
export function deriveBlobUploadKey(sessionSecret) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(sessionSecret, "utf8"),
      Buffer.from(BLOB_UPLOAD_SALT, "utf8"),
      Buffer.alloc(0),
      KEY_BYTES,
    ),
  );
}

/**
 * A token authorising writes anywhere under one job's upload prefix. Unlike a Vercel
 * client token it covers the whole prefix rather than one exact pathname — `lora-train`
 * writes a number of files that is only known while the job runs — and it carries no
 * expiry, so a job payload is a deterministic value that a requeue can replay verbatim.
 * Rotating SESSION_SECRET invalidates every outstanding token.
 *
 * @param {Buffer} key
 * @param {{ jobId: string, prefix: string }} claims
 */
export function mintBlobUploadToken(key, { jobId, prefix }) {
  const body = Buffer.from(JSON.stringify({ jobId, prefix }), "utf8").toString("base64url");
  return `${TOKEN_PREFIX}${body}.${sign(key, body)}`;
}

/**
 * The claims a token carries, or null if it is not one of ours. Comparison is
 * timing-safe (secretsMatch, ./secrets.js) because the token is a write credential.
 *
 * @param {Buffer} key
 * @param {unknown} token
 * @returns {{ jobId: string, prefix: string } | null}
 */
export function readBlobUploadToken(key, token) {
  if (typeof token !== "string" || !token.startsWith(TOKEN_PREFIX)) return null;

  const [body, presented, ...rest] = token.slice(TOKEN_PREFIX.length).split(".");
  if (!body || !presented || rest.length > 0) return null;
  if (!secretsMatch(presented, sign(key, body))) return null;

  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof claims?.jobId !== "string" || typeof claims?.prefix !== "string") return null;
    return { jobId: claims.jobId, prefix: claims.prefix };
  } catch {
    // A signature can only cover bytes we wrote, so this is unreachable in practice —
    // but a malformed payload is simply not a token rather than a 500.
    return null;
  }
}

/**
 * Whether `pathname` is inside `prefix` — the one authorisation rule the token carries,
 * shared so the mint side and the write side cannot disagree about it.
 *
 * @param {string} prefix
 * @param {string} pathname
 */
export function pathnameWithinPrefix(prefix, pathname) {
  if (!prefix || !pathname.startsWith(`${prefix}/`)) return false;
  // `..` as a whole segment only — a file may legitimately be called `v1..png`. The
  // storage adapter refuses an escape as well (modules/storage/repo/local-dir.storage.js);
  // this is the same rule stated where the authorisation is, not only where the write is.
  return !pathname.split("/").includes("..");
}

/**
 * @param {Buffer} key
 * @param {string} body
 */
function sign(key, body) {
  return createHmac("sha256", key).update(body).digest("hex");
}
