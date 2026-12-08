import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Provider tokens are encrypted at rest with AES-256-GCM, keyed by HKDF over
// SESSION_SECRET (specs/002-wrapper-api/spec.md "Data model"). Deriving rather than
// reusing the raw secret keeps the cookie-signing key and the token key separate, so
// neither can be attacked through the other.
const TOKEN_KEY_SALT = "lora-studio-tokens";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const BLOB_VERSION = 1;

/**
 * @param {string} sessionSecret
 * @returns {Buffer}
 */
export function deriveTokenKey(sessionSecret) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(sessionSecret, "utf8"),
      Buffer.from(TOKEN_KEY_SALT, "utf8"),
      Buffer.alloc(0),
      KEY_BYTES,
    ),
  );
}

/**
 * @param {Buffer} key
 * @returns {{ encrypt: (plaintext: string) => object, decrypt: (blob: object) => string }}
 */
export function makeTokenCipher(key) {
  return {
    encrypt(plaintext) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
      ]);
      return {
        v: BLOB_VERSION,
        iv: iv.toString("base64"),
        ciphertext: ciphertext.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
      };
    },

    decrypt(blob) {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(blob.iv, "base64"),
      );
      decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
      return Buffer.concat([
        decipher.update(Buffer.from(blob.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
