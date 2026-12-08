import { Secret } from "otpauth";

/**
 * The key every test-mode enrolment receives (add-ons/test-mode/README.md: "return a
 * fixed test value"). The e2e journeys compute codes from it; verification is the same
 * code path as production.
 */
export const TEST_MODE_AUTHENTICATOR_SECRET = "LORASTUDIOTESTMODESECRET";

/** 20 random bytes, the size RFC 4226 recommends for an HMAC-SHA1 key. */
export function makeRandomAuthenticatorSecrets() {
  return { generate: () => new Secret({ size: 20 }).base32 };
}

export function makeFixedAuthenticatorSecrets() {
  return { generate: () => TEST_MODE_AUTHENTICATOR_SECRET };
}
