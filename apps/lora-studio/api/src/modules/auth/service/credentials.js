import { conflict, notFound, unauthorized } from "../../../shared/utils/errors.js";
import { generateRecoveryCodes, hashRecoveryCode } from "../../../shared/utils/recovery-codes.js";
import {
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  formatRecoveryCode,
  isCurrent,
} from "../domain/two-factor.js";

// Steps the sign-in use cases share. Each use case still owns its own orchestration.

export async function loadCredentials(credentialsRepo) {
  const credentials = await credentialsRepo.find();
  if (!credentials) throw notFound("SETTINGS_NOT_FOUND", "Settings have not been initialised.");
  return credentials;
}

export const setupRequired = () =>
  conflict("SETUP_REQUIRED", "This studio has no password yet. Finish setup first.");

/** The password step passed, recently, and nothing has signed every session out since. */
export function requireCurrentSignIn(credentials, signIn) {
  if (!isCurrent(signIn, { now: Date.now(), sessionEpoch: credentials.sessionEpoch })) {
    throw unauthorized("SIGN_IN_EXPIRED", "Your sign-in timed out. Enter your password again.");
  }
}

export async function requirePassword(credentials, password, verifyPassword) {
  if (!credentials.passwordHash) throw setupRequired();
  if (!(await verifyPassword(password, credentials.passwordHash))) {
    // Copy comes from the approved login mockup (design/login.html).
    throw unauthorized("INVALID_PASSWORD", "That password didn't work. Try again.");
  }
}

/** Ten new codes: the text is returned once for the screen, only the hashes are kept. */
export async function newRecoveryCodes() {
  const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT, { alphabet: RECOVERY_CODE_ALPHABET, length: 10 });
  return {
    recoveryCodes: codes.map(formatRecoveryCode),
    hashes: await Promise.all(codes.map(hashRecoveryCode)),
  };
}
