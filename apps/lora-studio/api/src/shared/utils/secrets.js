import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Per-job secrets gate the webhook and progress callbacks instead of the session
// (specs/002-wrapper-api/spec.md "Data model" — jobs.webhook_secret / progress_secret).

/** @param {number} [bytes] */
export function randomSecret(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Compares a presented secret against the stored one without leaking its content through
 * timing. Both sides are hashed to a fixed width first: timingSafeEqual throws on a length
 * mismatch, and branching on that would itself be an oracle.
 *
 * @param {unknown} presented
 * @param {unknown} expected
 */
export function secretsMatch(presented, expected) {
  if (typeof presented !== "string" || typeof expected !== "string") return false;

  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(presented), digest(expected));
}
