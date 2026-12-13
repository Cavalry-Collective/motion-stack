import { unauthorized } from "../../../shared/utils/errors.js";
import { findRecoveryCode } from "../../../shared/utils/recovery-codes.js";
import { matchAuthenticatorCode, readSecondFactorCode } from "../domain/two-factor.js";
import { recordFailedSignIn, requireSignInOpen } from "./credentials.js";

export const invalidCode = () => unauthorized("INVALID_CODE", "That code didn't work. Check your authenticator app and try again.");

// One answer for a spent code and a wrong one, so the reply never confirms that a guess
// was once a real code. Someone typing a recovery code has no authenticator to check.
const invalidRecoveryCode = () =>
  unauthorized(
    "INVALID_RECOVERY_CODE",
    "That recovery code was already used or is wrong. Each recovery code works once. Try another one.",
  );

/**
 * The second step, shared by sign-in and by the Settings actions that ask for it again.
 * Accepts a code from the authenticator or an unused recovery code, and spends it: the
 * same code never passes twice. Says whether a recovery code was spent, and how many
 * are left, so sign-in can tell the owner.
 *
 * @returns {Promise<{ usedRecoveryCode: false } | { usedRecoveryCode: true, recoveryCodesLeft: number }>}
 */
export function makeCheckSecondFactor({ credentialsRepo, tokenCipher }) {
  return async function checkSecondFactor(credentials, input) {
    requireSignInOpen(credentials);
    try {
      const outcome = await check(credentials, input);
      await credentialsRepo.clearFailedSignIns();
      return outcome;
    } catch (error) {
      // Only a wrong or spent code counts, not a database fault.
      if (error.statusCode === 401) await recordFailedSignIn(credentialsRepo);
      throw error;
    }
  };

  async function check(credentials, input) {
    const code = readSecondFactorCode(input);
    if (!code || !credentials.secretEncrypted) throw invalidCode();

    if (code.kind === "recovery") {
      const entry = await findRecoveryCode(code.value, credentials.recoveryCodes);
      const recoveryCodesLeft = entry ? await credentialsRepo.spendRecoveryCode(entry) : null;
      if (recoveryCodesLeft === null) throw invalidRecoveryCode();
      return { usedRecoveryCode: true, recoveryCodesLeft };
    }

    const match = matchAuthenticatorCode({
      secret: tokenCipher.decrypt(credentials.secretEncrypted),
      code: code.value,
      now: Date.now(),
      lastUsedStep: credentials.lastUsedStep,
    });
    if (match.outcome === "invalid") throw invalidCode();
    if (match.outcome === "reused" || !(await credentialsRepo.recordUsedStep(match.step))) {
      throw unauthorized("CODE_ALREADY_USED", "That code was already used. Wait for the next one.");
    }
    return { usedRecoveryCode: false };
  }
}
