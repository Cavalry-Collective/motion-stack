import { ApiError } from "@/services/api-error";

export type SecondFactorErrorKey =
  | "two_factor.invalid_code"
  | "two_factor.code_used"
  | "two_factor.invalid_recovery_code";

const KEY_BY_CODE = new Map<string, SecondFactorErrorKey>([
  ["INVALID_CODE", "two_factor.invalid_code"],
  ["CODE_ALREADY_USED", "two_factor.code_used"],
  ["INVALID_RECOVERY_CODE", "two_factor.invalid_recovery_code"],
]);

/**
 * A refused authenticator or recovery code, said beside the code field rather than
 * under the button. Shared by the sign-in code step and Settings' re-check, which take
 * the same codes (backend check-second-factor.js).
 */
export function secondFactorErrorKey(cause: unknown): SecondFactorErrorKey | null {
  return cause instanceof ApiError ? (KEY_BY_CODE.get(cause.code) ?? null) : null;
}
