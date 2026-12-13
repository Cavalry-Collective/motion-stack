// The sign-in credentials on the settings singleton.
// Parameterised SQL only. Every write that must happen once is a conditional UPDATE, so
// two requests racing for it cannot both win.

const COLUMNS = `password_hash, totp_secret_encrypted, totp_pending_secret_encrypted,
  totp_enrolled_at, totp_last_used_step, recovery_codes, session_epoch,
  failed_sign_ins, sign_in_locked_until`;

const toCredentials = (row) => ({
  passwordHash: row.password_hash,
  secretEncrypted: row.totp_secret_encrypted,
  pendingSecretEncrypted: row.totp_pending_secret_encrypted,
  enrolledAt: row.totp_enrolled_at,
  // bigint arrives as a string; a 30-second step count stays well inside a safe integer.
  lastUsedStep: row.totp_last_used_step === null ? null : Number(row.totp_last_used_step),
  recoveryCodes: row.recovery_codes,
  sessionEpoch: row.session_epoch,
  failedSignIns: row.failed_sign_ins,
  signInLockedUntil: row.sign_in_locked_until,
});

export function makeCredentialsRepo({ pool }) {
  return {
    async find(client = pool) {
      const { rows } = await client.query(`SELECT ${COLUMNS} FROM settings WHERE singleton = true`);
      return rows[0] ? toCredentials(rows[0]) : null;
    },

    /** The one value the session guard reads on every request. */
    async readSessionEpoch(client = pool) {
      const { rows } = await client.query(`SELECT session_epoch FROM settings WHERE singleton = true`);
      return rows[0]?.session_epoch ?? null;
    },

    /** First visitor wins: null when a password already exists. */
    async setPasswordIfAbsent(passwordHash, client = pool) {
      const { rows } = await client.query(
        `UPDATE settings SET password_hash = $1
          WHERE singleton = true AND password_hash IS NULL
        RETURNING ${COLUMNS}`,
        [passwordHash],
      );
      return rows[0] ? toCredentials(rows[0]) : null;
    },

    async setPendingSecret(pendingSecretEncrypted, client = pool) {
      await client.query(
        `UPDATE settings SET totp_pending_secret_encrypted = $1::jsonb WHERE singleton = true`,
        [JSON.stringify(pendingSecretEncrypted)],
      );
    },

    /**
     * Moves the pending key into place, records the confirming code's step, stores the
     * new recovery codes and raises the epoch. Null when the pending key changed since
     * it was checked, or when `firstEnrolment` and a key already exists.
     */
    async activatePendingSecret(
      { pendingSecretEncrypted, step, recoveryCodes, firstEnrolment },
      client = pool,
    ) {
      const { rows } = await client.query(
        `UPDATE settings
            SET totp_secret_encrypted = totp_pending_secret_encrypted,
                totp_pending_secret_encrypted = NULL,
                totp_enrolled_at = now(),
                totp_last_used_step = $2,
                recovery_codes = $3::jsonb,
                session_epoch = session_epoch + 1
          WHERE singleton = true
            AND totp_pending_secret_encrypted = $1::jsonb
            AND ($4::boolean = false OR totp_secret_encrypted IS NULL)
        RETURNING ${COLUMNS}`,
        [JSON.stringify(pendingSecretEncrypted), step, JSON.stringify(recoveryCodes), firstEnrolment],
      );
      return rows[0] ? toCredentials(rows[0]) : null;
    },

    /** False when this step or a later one has already signed in. */
    async recordUsedStep(step, client = pool) {
      const { rowCount } = await client.query(
        `UPDATE settings SET totp_last_used_step = $1
          WHERE singleton = true AND (totp_last_used_step IS NULL OR totp_last_used_step < $1)`,
        [step],
      );
      return rowCount === 1;
    },

    /**
     * How many recovery codes are left after spending this one, or null when the code
     * was already spent by a request that got there first.
     */
    async spendRecoveryCode(entry, client = pool) {
      const { rows } = await client.query(
        `UPDATE settings
            SET recovery_codes = (
              SELECT COALESCE(jsonb_agg(code), '[]'::jsonb)
                FROM jsonb_array_elements(recovery_codes) AS code
               WHERE code <> $1::jsonb
            )
          WHERE singleton = true AND recovery_codes @> jsonb_build_array($1::jsonb)
        RETURNING jsonb_array_length(recovery_codes) AS codes_left`,
        [JSON.stringify(entry)],
      );
      return rows[0] ? rows[0].codes_left : null;
    },

    /** Counts one more wrong password or code, and says how many there now are in a row. */
    async recordFailedSignIn(client = pool) {
      const { rows } = await client.query(
        `UPDATE settings SET failed_sign_ins = failed_sign_ins + 1
          WHERE singleton = true
        RETURNING failed_sign_ins`,
      );
      return rows[0]?.failed_sign_ins ?? 0;
    },

    /** Shuts sign-in until `until`. Never shortens a lock already in place. */
    async lockSignInUntil(until, client = pool) {
      await client.query(
        `UPDATE settings
            SET sign_in_locked_until = GREATEST(COALESCE(sign_in_locked_until, $1), $1)
          WHERE singleton = true`,
        [until],
      );
    },

    async clearFailedSignIns(client = pool) {
      await client.query(
        `UPDATE settings SET failed_sign_ins = 0, sign_in_locked_until = NULL
          WHERE singleton = true AND (failed_sign_ins <> 0 OR sign_in_locked_until IS NOT NULL)`,
      );
    },

    async replaceRecoveryCodes(recoveryCodes, client = pool) {
      const { rows } = await client.query(
        `UPDATE settings
            SET recovery_codes = $1::jsonb, session_epoch = session_epoch + 1
          WHERE singleton = true
        RETURNING ${COLUMNS}`,
        [JSON.stringify(recoveryCodes)],
      );
      return rows[0] ? toCredentials(rows[0]) : null;
    },
  };
}
