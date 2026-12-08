import { z } from "zod";

import { WRITE_TIMEOUT_MS, apiRequest } from "./http";

/**
 * Mirrors the backend's auth module (apps/lora-studio/api/src/modules/auth/controller/routes.js;
 * specs/013-two-factor-sign-in). Sign-in is two steps: the password, then a code from
 * the authenticator, or enrolment when there is none yet. The cookies are httpOnly, so
 * nothing here touches storage.
 */

export const SIGN_IN_STATUSES = [
  "setup-required",
  "signed-out",
  "code-required",
  "enrolment-required",
  "signed-in",
] as const;

export type SignInStatus = (typeof SIGN_IN_STATUSES)[number];

const signInStatusSchema = z.object({ status: z.enum(SIGN_IN_STATUSES) });
const passwordStepSchema = z.object({ status: z.enum(["signed-in", "code-required", "enrolment-required"]) });
const signedOutSchema = z.object({ status: z.string() });
const recoveryCodesSchema = z.object({ recoveryCodes: z.array(z.string()) });

const enrolmentSchema = z.object({
  secret: z.string(),
  otpauthUri: z.string(),
  qrCodeSvg: z.string(),
});

export type Enrolment = z.infer<typeof enrolmentSchema>;

const twoFactorStatusSchema = z.object({
  enrolled: z.boolean(),
  enrolledAt: z.string().nullable(),
  recoveryCodesLeft: z.number().int(),
});

export type TwoFactorStatus = z.infer<typeof twoFactorStatusSchema>;

/**
 * Where the visitor stands: the boot-time check behind the route guards
 * (apps/lora-studio/web/CLAUDE.md "Session & auth UX"). The route is outside the session
 * guard, so it answers rather than 401s.
 */
export async function getSignInStatus(): Promise<SignInStatus> {
  return (await apiRequest("/auth/status", { schema: signInStatusSchema })).status;
}

export async function signIn(password: string): Promise<z.infer<typeof passwordStepSchema>["status"]> {
  const { status } = await apiRequest("/auth/login", {
    method: "POST",
    body: { password },
    schema: passwordStepSchema,
    timeoutMs: WRITE_TIMEOUT_MS,
  });
  return status;
}

/** First-time setup's password. Refused with SETUP_ALREADY_DONE once one exists. */
export async function setUpPassword(password: string): Promise<void> {
  await apiRequest("/auth/setup", { method: "POST", body: { password }, schema: signedOutSchema });
}

const codeStepSchema = z.discriminatedUnion("usedRecoveryCode", [
  z.object({ status: z.literal("signed-in"), usedRecoveryCode: z.literal(false) }),
  z.object({ status: z.literal("signed-in"), usedRecoveryCode: z.literal(true), recoveryCodesLeft: z.number().int() }),
]);

export type CodeStepOutcome = z.infer<typeof codeStepSchema>;

/** Signs in with the second factor; a recovery code also says how many are left. */
export function submitSignInCode(code: string, trustDevice: boolean): Promise<CodeStepOutcome> {
  return apiRequest("/auth/login/code", { method: "POST", body: { code, trustDevice }, schema: codeStepSchema });
}

export function startSignInEnrolment(): Promise<Enrolment> {
  return apiRequest("/auth/login/enrolment", { method: "POST", schema: enrolmentSchema });
}

export async function confirmSignInEnrolment(code: string): Promise<string[]> {
  return (await apiRequest("/auth/login/enrolment/confirm", { method: "POST", body: { code }, schema: recoveryCodesSchema }))
    .recoveryCodes;
}

/** Safe to repeat, so it gets a deadline: a held request otherwise leaves "Signing out…" up for good. */
export async function signOut(): Promise<void> {
  await apiRequest("/auth/logout", { method: "POST", schema: signedOutSchema, timeoutMs: WRITE_TIMEOUT_MS });
}

export function getTwoFactorStatus(): Promise<TwoFactorStatus> {
  return apiRequest("/auth/two-factor", { schema: twoFactorStatusSchema });
}

/** Both factors, asked again before the authenticator or the recovery codes change. */
export type Reauthentication = { password: string; code: string };

export function startReEnrolment(body: Reauthentication): Promise<Enrolment> {
  return apiRequest("/auth/two-factor/enrolment", { method: "POST", body, schema: enrolmentSchema });
}

export async function confirmReEnrolment(code: string): Promise<string[]> {
  return (
    await apiRequest("/auth/two-factor/enrolment/confirm", { method: "POST", body: { code }, schema: recoveryCodesSchema })
  ).recoveryCodes;
}

export async function regenerateRecoveryCodes(body: Reauthentication): Promise<string[]> {
  return (await apiRequest("/auth/two-factor/recovery-codes", { method: "POST", body, schema: recoveryCodesSchema }))
    .recoveryCodes;
}
