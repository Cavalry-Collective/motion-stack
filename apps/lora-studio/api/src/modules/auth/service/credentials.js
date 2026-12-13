import { conflict, notFound, tooManyRequests, unauthorized } from "../../../shared/utils/errors.js";
import { generateRecoveryCodes, hashRecoveryCode } from "../../../shared/utils/recovery-codes.js";
import {
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  formatRecoveryCode,
  isCurrent,
} from "../domain/two-factor.js";
import { signInLockoutMs } from "../domain/lockout.js";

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

/** Refuses every attempt while a run of failures has sign-in shut. */
export function requireSignInOpen(credentials, now = Date.now()) {
  const lockedUntil = credentials.signInLockedUntil ? new Date(credentials.signInLockedUntil).getTime() : 0;
  if (lockedUntil <= now) return;
  const retryAfterSeconds = Math.ceil((lockedUntil - now) / 1000);
  const minutes = Math.ceil(retryAfterSeconds / 60);
  throw tooManyRequests(
    "SIGN_IN_LOCKED",
    `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    { retryAfterSeconds },
  );
}

/** Counts a wrong password or code, and shuts sign-in once the run is long enough. */
export async function recordFailedSignIn(credentialsRepo, now = Date.now()) {
  const lockMs = signInLockoutMs(await credentialsRepo.recordFailedSignIn());
  if (lockMs > 0) await credentialsRepo.lockSignInUntil(new Date(now + lockMs));
}

export async function requirePassword(credentials, password, { verifyPassword, credentialsRepo }) {
  if (!credentials.passwordHash) throw setupRequired();
  if (!(await verifyPassword(password, credentials.passwordHash))) {
    await recordFailedSignIn(credentialsRepo);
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
