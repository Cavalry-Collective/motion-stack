import { conflict } from "../../../shared/utils/errors.js";
import { signInStatus } from "../domain/two-factor.js";
import { loadCredentials, requireCurrentSignIn } from "./credentials.js";

/** Where the visitor stands, so the frontend shows Setup, sign-in, the code or the app. */
export function makeGetSignInStatus({ credentialsRepo }) {
  return async function getSignInStatus({ session, signIn }) {
    const credentials = await loadCredentials(credentialsRepo);
    return signInStatus(
      {
        hasPassword: Boolean(credentials.passwordHash),
        enrolled: Boolean(credentials.secretEncrypted),
        sessionEpoch: credentials.sessionEpoch,
      },
      { session, signIn, now: Date.now() },
    );
  };
}

/**
 * First-time setup's password step. The first visitor wins: the database writes the
 * password only while none exists, so of two visitors at once exactly one succeeds.
 */
export function makeSetUpPassword({ credentialsRepo, hashPassword }) {
  return async function setUpPassword({ password }) {
    const credentials = await credentialsRepo.setPasswordIfAbsent(await hashPassword(password));
    if (!credentials) throw conflict("SETUP_ALREADY_DONE", "This studio already has a password. Sign in instead.");
    return { sessionEpoch: credentials.sessionEpoch };
  };
}

/**
 * The code step: an authenticator code or a recovery code completes the sign-in. A
 * recovery code also reports how many are left, so the owner can act before running out.
 */
export function makeVerifySignInCode({ credentialsRepo, checkSecondFactor }) {
  return async function verifySignInCode({ code, signIn }) {
    const credentials = await loadCredentials(credentialsRepo);
    requireCurrentSignIn(credentials, signIn);
    const outcome = await checkSecondFactor(credentials, code);
    return { sessionEpoch: credentials.sessionEpoch, ...outcome };
  };
}
