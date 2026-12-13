exports.shorthands = undefined;

/**
 * Sign-in slows down after repeated failures, so the password and the authenticator code
 * cannot be guessed at speed. The count lives in the database because the backend runs
 * as many short-lived instances that share nothing else.
 *
 * - `failed_sign_ins` counts wrong passwords and codes in a row. A success resets it.
 * - `sign_in_locked_until` refuses every attempt until that time. Null means open.
 *
 * Additive only: the release before this one never reads either column, so it is safe
 * to apply while that release still runs.
 */
exports.up = (pgm) => {
  pgm.addColumn("settings", {
    failed_sign_ins: { type: "integer", notNull: true, default: 0 },
    sign_in_locked_until: { type: "timestamptz" },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn("settings", ["failed_sign_ins", "sign_in_locked_until"]);
};
