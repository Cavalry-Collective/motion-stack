/**
 * The rules a new password meets, shared by Settings → Access and first-time setup.
 * Checked here so a field can say what to fix before anything is sent; the backend
 * checks them again.
 */

/** The backend's own floor (changePasswordSchema and setupSchema `min(8)`). */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * design/settings.html "Access": the confirmation must repeat the new password. An
 * empty confirmation does not, so a password typed only once is never sent.
 */
export function passwordMismatch(next: string, confirm: string): boolean {
  return next !== confirm;
}

export function passwordTooShort(next: string): boolean {
  return next !== "" && next.length < MIN_PASSWORD_LENGTH;
}

export type NewPasswordErrors = {
  next: "required" | "too-short" | null;
  confirm: "required" | "mismatch" | null;
};

/** What is wrong with each field, in the order a form checks them on submit. */
export function newPasswordErrors(next: string, confirm: string): NewPasswordErrors {
  return {
    next: next === "" ? "required" : passwordTooShort(next) ? "too-short" : null,
    confirm: confirm === "" ? "required" : passwordMismatch(next, confirm) ? "mismatch" : null,
  };
}
