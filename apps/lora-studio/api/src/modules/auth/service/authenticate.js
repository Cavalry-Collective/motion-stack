import { isCurrent } from "../domain/two-factor.js";
import { loadCredentials, requirePassword, requireSignInOpen } from "./credentials.js";

/**
 * The password step. One password, checked against the stored hash; the env value only
 * ever seeded that hash. A device trusted in the current epoch goes straight in, even
 * while repeated failures have sign-in shut, so a stranger's guessing cannot lock the
 * owner out. Every other sign-in continues to the code or to enrolment.
 */
export function makeAuthenticate({ credentialsRepo, verifyPassword }) {
  return async function authenticate({ password, trustedDevice }) {
    const credentials = await loadCredentials(credentialsRepo);
    const { sessionEpoch } = credentials;
    const trusted = isCurrent(trustedDevice, { now: Date.now(), sessionEpoch });
    if (!trusted) requireSignInOpen(credentials);
    await requirePassword(credentials, password, { verifyPassword, credentialsRepo });

    const enrolled = Boolean(credentials.secretEncrypted);
    if (!enrolled) return { status: "enrolment-required", sessionEpoch };
    if (trusted) {
      await credentialsRepo.clearFailedSignIns();
      return { status: "signed-in", sessionEpoch };
    }
    return { status: "code-required", sessionEpoch };
  };
}
