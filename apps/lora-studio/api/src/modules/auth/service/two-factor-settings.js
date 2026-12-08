import { loadCredentials, newRecoveryCodes, requirePassword } from "./credentials.js";

/** What Settings → Access shows. Never the key or the codes themselves. */
export function makeGetTwoFactorStatus({ credentialsRepo }) {
  return async function getTwoFactorStatus() {
    const credentials = await loadCredentials(credentialsRepo);
    return {
      enrolled: Boolean(credentials.secretEncrypted),
      enrolledAt: credentials.enrolledAt ? credentials.enrolledAt.toISOString() : null,
      recoveryCodesLeft: credentials.recoveryCodes.length,
    };
  };
}

/**
 * Ten new recovery codes replace every old one. Asks for the password and a current
 * code, and signs out every other session (specs/013-two-factor-sign-in US4, US5).
 */
export function makeRegenerateRecoveryCodes({ credentialsRepo, verifyPassword, checkSecondFactor }) {
  return async function regenerateRecoveryCodes({ password, code }) {
    const credentials = await loadCredentials(credentialsRepo);
    await requirePassword(credentials, password, verifyPassword);
    await checkSecondFactor(credentials, code);

    const { recoveryCodes, hashes } = await newRecoveryCodes();
    const updated = await credentialsRepo.replaceRecoveryCodes(hashes);
    return { recoveryCodes, sessionEpoch: updated.sessionEpoch };
  };
}
