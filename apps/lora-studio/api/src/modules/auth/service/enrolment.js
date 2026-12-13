import { conflict } from "../../../shared/utils/errors.js";
import { authenticatorUri, matchAuthenticatorCode, readSecondFactorCode } from "../domain/two-factor.js";
import { invalidCode } from "./check-second-factor.js";
import { loadCredentials, newRecoveryCodes, requireCurrentSignIn, requirePassword, requireSignInOpen } from "./credentials.js";

// Enrolling an authenticator is two calls: start issues a new key, kept pending;
// confirm checks a code from it and only then makes it the key that signs in. Sign-in
// enrolment is for an account with no authenticator yet. Re-enrolment, from Settings,
// asks for the password and a current code first.

const alreadyEnrolled = () =>
  conflict("TWO_FACTOR_ALREADY_ENROLLED", "Two-step sign-in is already set up. Enter a code to sign in.");
const notStarted = () => conflict("ENROLMENT_NOT_STARTED", "Start setting up the authenticator again.");

async function startEnrolment({ credentialsRepo, tokenCipher, authenticatorSecrets, renderQrCode }) {
  const secret = authenticatorSecrets.generate();
  await credentialsRepo.setPendingSecret(tokenCipher.encrypt(secret));
  const uri = authenticatorUri(secret);
  return { secret, otpauthUri: uri, qrCodeSvg: await renderQrCode(uri) };
}

async function confirmEnrolment({ credentialsRepo, tokenCipher }, credentials, input, { firstEnrolment }) {
  if (!credentials.pendingSecretEncrypted) throw notStarted();
  const code = readSecondFactorCode(input);
  if (code?.kind !== "authenticator") throw invalidCode();

  // A new key has never signed in, so no earlier step counts against it.
  const match = matchAuthenticatorCode({
    secret: tokenCipher.decrypt(credentials.pendingSecretEncrypted),
    code: code.value,
    now: Date.now(),
    lastUsedStep: null,
  });
  if (match.outcome !== "accepted") throw invalidCode();

  const { recoveryCodes, hashes } = await newRecoveryCodes();
  const activated = await credentialsRepo.activatePendingSecret({
    pendingSecretEncrypted: credentials.pendingSecretEncrypted,
    step: match.step,
    recoveryCodes: hashes,
    firstEnrolment,
  });
  // Another request changed the key between the check and the write.
  if (!activated) throw firstEnrolment ? alreadyEnrolled() : notStarted();
  return { recoveryCodes, sessionEpoch: activated.sessionEpoch };
}

export function makeStartSignInEnrolment(deps) {
  return async function startSignInEnrolment({ signIn }) {
    const credentials = await loadCredentials(deps.credentialsRepo);
    requireCurrentSignIn(credentials, signIn);
    requireSignInOpen(credentials);
    if (credentials.secretEncrypted) throw alreadyEnrolled();
    return startEnrolment(deps);
  };
}

export function makeConfirmSignInEnrolment(deps) {
  return async function confirmSignInEnrolment({ code, signIn }) {
    const credentials = await loadCredentials(deps.credentialsRepo);
    requireCurrentSignIn(credentials, signIn);
    requireSignInOpen(credentials);
    if (credentials.secretEncrypted) throw alreadyEnrolled();
    return confirmEnrolment(deps, credentials, code, { firstEnrolment: true });
  };
}

export function makeStartReEnrolment(deps) {
  return async function startReEnrolment({ password, code }) {
    const credentials = await loadCredentials(deps.credentialsRepo);
    requireSignInOpen(credentials);
    await requirePassword(credentials, password, deps);
    await deps.checkSecondFactor(credentials, code);
    return startEnrolment(deps);
  };
}

export function makeConfirmReEnrolment(deps) {
  return async function confirmReEnrolment({ code }) {
    const credentials = await loadCredentials(deps.credentialsRepo);
    return confirmEnrolment(deps, credentials, code, { firstEnrolment: false });
  };
}
