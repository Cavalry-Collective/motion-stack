import { isCurrent } from "../domain/two-factor.js";
import { loadCredentials, requirePassword } from "./credentials.js";

/**
 * The password step. One password, checked against the stored hash; the env value only
 * ever seeded that hash (specs master plan "Auth"). A device trusted in the current
 * epoch goes straight in; every other sign-in continues to the code or to enrolment
 * (specs/013-two-factor-sign-in).
 */
export function makeAuthenticate({ credentialsRepo, verifyPassword }) {
  return async function authenticate({ password, trustedDevice }) {
    const credentials = await loadCredentials(credentialsRepo);
    await requirePassword(credentials, password, verifyPassword);

    const { sessionEpoch } = credentials;
    const enrolled = Boolean(credentials.secretEncrypted);
    if (!enrolled) return { status: "enrolment-required", sessionEpoch };
    if (isCurrent(trustedDevice, { now: Date.now(), sessionEpoch })) return { status: "signed-in", sessionEpoch };
    return { status: "code-required", sessionEpoch };
  };
}
