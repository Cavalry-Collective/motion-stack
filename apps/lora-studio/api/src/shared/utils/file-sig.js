import { createHmac, hkdfSync } from "node:crypto";

import { secretsMatch } from "./secrets.js";

// Every job input URL handed to a RunPod worker (reference images, dataset zips, LoRA
// files) has to be fetchable with no session — the worker behind the tunnel has no
// browser cookie. The local-dir storage adapter (../../modules/storage/repo/
// local-dir.storage.js) signs those URLs with an HMAC over the pathname; the files route
// (../../modules/storage/controller/routes.js) accepts either a session or a valid sig
// for the exact pathname requested.
//
// The signing key is derived from SESSION_SECRET the same way token-cipher.js derives its
// encryption key — HKDF with a distinct salt, so this key can never be swapped in for the
// token-cipher key (or vice versa) even though both start from the same secret.
const FILE_SIG_SALT = "lora-studio-files";
const KEY_BYTES = 32;

/** @param {string} sessionSecret */
export function deriveFileSigKey(sessionSecret) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(sessionSecret, "utf8"),
      Buffer.from(FILE_SIG_SALT, "utf8"),
      Buffer.alloc(0),
      KEY_BYTES,
    ),
  );
}

/**
 * @param {Buffer} key
 * @param {string} pathname
 */
export function signPathname(key, pathname) {
  return createHmac("sha256", key).update(pathname).digest("hex");
}

/**
 * Whether `presented` is a valid sig for exactly this pathname, compared without leaking
 * timing (secretsMatch, ../secrets.js).
 *
 * @param {Buffer} key
 * @param {string} pathname
 * @param {unknown} presented
 */
export function pathnameSigValid(key, pathname, presented) {
  if (typeof presented !== "string" || presented.length === 0) return false;
  return secretsMatch(presented, signPathname(key, pathname));
}
