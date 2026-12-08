exports.shorthands = undefined;

/**
 * Two-step sign-in and first-time setup (specs/013-two-factor-sign-in).
 *
 * Additive only, so it is safe to apply while the release before it still runs: that
 * code names its settings columns explicitly and always writes a password hash.
 *
 * - password_hash becomes nullable: a fresh install without APP_PASSWORD has no
 *   password until its first visitor sets one on the Setup screen.
 * - totp_secret_encrypted / totp_pending_secret_encrypted hold the authenticator key,
 *   encrypted like provider tokens. The pending one waits for its confirming code.
 * - totp_last_used_step is the last 30-second step that signed in; a code from that
 *   step or earlier is refused, so a code works once.
 * - recovery_codes holds the scrypt hashes of the unused recovery codes.
 * - session_epoch is carried in every session and trusted-device cookie. Raising it
 *   signs out every other session.
 */
exports.up = (pgm) => {
  pgm.alterColumn("settings", "password_hash", { notNull: false });
  pgm.addColumns("settings", {
    totp_secret_encrypted: { type: "jsonb" },
    totp_pending_secret_encrypted: { type: "jsonb" },
    totp_enrolled_at: { type: "timestamptz" },
    totp_last_used_step: { type: "bigint" },
    recovery_codes: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
    session_epoch: { type: "integer", notNull: true, default: 0 },
  });
};

// Restoring NOT NULL fails while a fresh install is still waiting for its first password.
// That is deliberate: setting a placeholder hash would open the app to a guessable value.
exports.down = (pgm) => {
  pgm.dropColumns("settings", [
    "totp_secret_encrypted",
    "totp_pending_secret_encrypted",
    "totp_enrolled_at",
    "totp_last_used_step",
    "recovery_codes",
    "session_epoch",
  ]);
  pgm.alterColumn("settings", "password_hash", { notNull: true });
};
