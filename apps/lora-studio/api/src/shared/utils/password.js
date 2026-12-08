import bcrypt from "bcryptjs";

// bcryptjs (pure JavaScript) rather than native bcrypt/argon2: this backend deploys as
// a Vercel Node function with no build step (stacks/vercel-csr/backend.md), so a node-gyp
// or prebuilt-binary dependency is the wrong shape. Cost 10 is bcrypt's own default —
// a few hundred milliseconds in pure JS, paid once per login on a single-user tool.
const COST = 10;

/**
 * @param {string} plaintext
 * @returns {Promise<string>}
 */
export const hashPassword = (plaintext) => bcrypt.hash(plaintext, COST);

/**
 * @param {string} plaintext
 * @param {string} hash
 * @returns {Promise<boolean>}
 */
export const verifyPassword = (plaintext, hash) => bcrypt.compare(plaintext, hash);
