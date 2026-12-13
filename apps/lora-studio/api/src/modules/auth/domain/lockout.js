/**
 * How long sign-in stays shut after a run of failures. Wrong passwords and wrong codes
 * count together, and only a completed sign-in resets the count. Four mistakes cost
 * nothing, so the owner mistyping is not punished; from the fifth the wait doubles,
 * which turns guessing a six-digit code from hours into years. Pure.
 */
const FREE_FAILURES = 4;
const FIRST_LOCK_MS = 60_000;
const LONGEST_LOCK_MS = 60 * 60_000;

export function signInLockoutMs(failuresInARow) {
  if (failuresInARow <= FREE_FAILURES) return 0;
  return Math.min(FIRST_LOCK_MS * 2 ** (failuresInARow - FREE_FAILURES - 1), LONGEST_LOCK_MS);
}
