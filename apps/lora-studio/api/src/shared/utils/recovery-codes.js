import { randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

// Recovery codes are stored as scrypt hashes, never as text (specs/013-two-factor-sign-in).
// scrypt is built into node:crypto, so it needs no native build on a Vercel function.
// bcrypt, which the password uses, costs a few hundred milliseconds in pure JS, and a
// recovery code may be checked against all ten stored hashes.
const scryptAsync = promisify(scrypt);
const KEY_BYTES = 32;
const SALT_BYTES = 16;

/**
 * @param {number} count
 * @param {{ alphabet: string, length: number }} shape
 * @returns {string[]}
 */
export function generateRecoveryCodes(count, { alphabet, length }) {
  return Array.from({ length: count }, () =>
    Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join(""),
  );
}

/**
 * @param {string} code
 * @returns {Promise<{ salt: string, hash: string }>}
 */
export async function hashRecoveryCode(code) {
  const salt = randomBytes(SALT_BYTES);
  const hash = await scryptAsync(code, salt, KEY_BYTES);
  return { salt: salt.toString("base64"), hash: hash.toString("base64") };
}

/**
 * The stored entry the code matches, or null. Every entry is checked, so the time
 * taken does not reveal which position matched.
 *
 * @param {string} code
 * @param {Array<{ salt: string, hash: string }>} entries
 */
export async function findRecoveryCode(code, entries) {
  let match = null;
  for (const entry of entries) {
    const candidate = await scryptAsync(code, Buffer.from(entry.salt, "base64"), KEY_BYTES);
    if (timingSafeEqual(candidate, Buffer.from(entry.hash, "base64")) && match === null) match = entry;
  }
  return match;
}
