import { TOTP } from "otpauth";

// The rules of two-step sign-in (specs/013-two-factor-sign-in). Pure: every value that
// changes with time or comes from storage is passed in.

/** RFC 6238 as every authenticator app implements it: SHA-1, 6 digits, 30 s steps. */
export const AUTHENTICATOR = Object.freeze({ algorithm: "SHA1", digits: 6, period: 30 });

/** One step either side of now, so a phone up to 30 s fast or slow still signs in. */
export const DRIFT_STEPS = 1;

export const RECOVERY_CODE_COUNT = 10;

/** How long the password step stays good while the code is fetched. */
export const SIGN_IN_TTL_MS = 10 * 60 * 1000;

export const TRUSTED_DEVICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The name authenticator apps show above the code. */
export const AUTHENTICATOR_ISSUER = "LoRA Studio";
const AUTHENTICATOR_LABEL = "owner";

const AUTHENTICATOR_CODE = /^\d{6}$/;
// Ten characters from RECOVERY_CODE_ALPHABET, typed with or without the dash.
const RECOVERY_CODE = /^[a-z2-9]{10}$/;

/** No 0/o, 1/l/i: a recovery code is read off paper and typed by hand. */
export const RECOVERY_CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/**
 * What the code field holds, after the spaces and dashes people type are removed.
 *
 * @param {string} input
 * @returns {{ kind: "authenticator" | "recovery", value: string } | null}
 */
export function readSecondFactorCode(input) {
  const value = input.replace(/[\s-]/g, "").toLowerCase();
  if (AUTHENTICATOR_CODE.test(value)) return { kind: "authenticator", value };
  if (RECOVERY_CODE.test(value)) return { kind: "recovery", value };
  return null;
}

/** @param {string} code ten characters from RECOVERY_CODE_ALPHABET */
export const formatRecoveryCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/**
 * Checks a 6-digit code against the authenticator key. A code from a step that already
 * signed in is "reused", so one code opens one session. otpauth compares in constant time.
 *
 * @param {{ secret: string, code: string, now: number, lastUsedStep: number | null }} input
 * @returns {{ outcome: "accepted", step: number } | { outcome: "reused" } | { outcome: "invalid" }}
 */
export function matchAuthenticatorCode({ secret, code, now, lastUsedStep }) {
  const totp = new TOTP({ ...AUTHENTICATOR, secret });
  const delta = totp.validate({
    token: code,
    timestamp: now,
    window: DRIFT_STEPS,
    afterCounter: lastUsedStep ?? undefined,
  });
  if (delta !== null) return { outcome: "accepted", step: totp.counter({ timestamp: now }) + delta };

  if (lastUsedStep === null) return { outcome: "invalid" };
  const seenBefore = totp.validate({ token: code, timestamp: now, window: DRIFT_STEPS });
  return seenBefore === null ? { outcome: "invalid" } : { outcome: "reused" };
}

/** The otpauth:// address an authenticator app reads from the QR code. */
export function authenticatorUri(secret) {
  return new TOTP({ ...AUTHENTICATOR, issuer: AUTHENTICATOR_ISSUER, label: AUTHENTICATOR_LABEL, secret }).toString();
}

/**
 * A cookie payload counts only until it expires and only for the epoch it was issued
 * in. Raising the epoch is how every other session and trusted device is ended.
 *
 * @param {unknown} payload
 * @param {{ now: number, sessionEpoch: number }} current
 */
export function isCurrent(payload, { now, sessionEpoch }) {
  return (
    typeof payload === "object" &&
    payload !== null &&
    typeof payload.expiresAt === "number" &&
    payload.expiresAt > now &&
    payload.epoch === sessionEpoch
  );
}

/**
 * Where a visitor stands, for the screen that decides what to show.
 *
 * @param {{ hasPassword: boolean, enrolled: boolean, sessionEpoch: number }} credentials
 * @param {{ session: unknown, signIn: unknown, now: number }} cookies
 * @returns {"setup-required" | "signed-in" | "code-required" | "enrolment-required" | "signed-out"}
 */
export function signInStatus(credentials, { session, signIn, now }) {
  if (!credentials.hasPassword) return "setup-required";
  const current = { now, sessionEpoch: credentials.sessionEpoch };
  if (credentials.enrolled && isCurrent(session, current)) return "signed-in";
  if (isCurrent(signIn, current)) return credentials.enrolled ? "code-required" : "enrolment-required";
  return "signed-out";
}
