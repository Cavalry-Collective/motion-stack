// The settings singleton. Parameterized SQL only, and the row shape stops here — the
// mapper hands inward a domain object (stacks/vercel-csr/db.md "Repository binding").

const COLUMNS = `id, password_hash, tokens_encrypted, endpoints, defaults, worker_limits, session_epoch, created_at, updated_at`;

const toSettings = (row) => ({
  id: row.id,
  passwordHash: row.password_hash,
  tokensEncrypted: row.tokens_encrypted,
  endpoints: row.endpoints,
  defaults: row.defaults,
  workerLimits: row.worker_limits ?? {},
  sessionEpoch: row.session_epoch,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeSettingsRepo({ pool }) {
  return {
    async find(client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM settings WHERE singleton = true`,
      );
      return rows[0] ? toSettings(rows[0]) : null;
    },

    /**
     * First-boot seed. ON CONFLICT makes it idempotent and safe when two instances cold
     * start at once — the singleton constraint decides the winner, not a read-then-write.
     * A null hash leaves the password to first-time setup.
     */
    async insertIfAbsent({ passwordHash }, client = pool) {
      const { rows } = await client.query(
        `INSERT INTO settings (password_hash)
         VALUES ($1)
         ON CONFLICT (singleton) DO NOTHING
         RETURNING ${COLUMNS}`,
        [passwordHash],
      );
      return rows[0] ? toSettings(rows[0]) : null;
    },

    /** Any subset; a null argument leaves that column untouched. */
    async update({ tokensEncrypted = null, endpoints = null, defaults = null }, client = pool) {
      const { rows } = await client.query(
        `UPDATE settings
            SET tokens_encrypted = COALESCE($1::jsonb, tokens_encrypted),
                endpoints        = COALESCE($2::jsonb, endpoints),
                defaults         = COALESCE($3::jsonb, defaults)
          WHERE singleton = true
        RETURNING ${COLUMNS}`,
        [
          tokensEncrypted && JSON.stringify(tokensEncrypted),
          endpoints && JSON.stringify(endpoints),
          defaults && JSON.stringify(defaults),
        ],
      );
      return rows[0] ? toSettings(rows[0]) : null;
    },

    /** Records one pool's intended worker limit, leaving the other pools' as they are. */
    async setWorkerLimit(kind, workersMax, client = pool) {
      const { rows } = await client.query(
        `UPDATE settings
            SET worker_limits = worker_limits || jsonb_build_object($1::text, $2::int)
          WHERE singleton = true
        RETURNING ${COLUMNS}`,
        [kind, workersMax],
      );
      return rows[0] ? toSettings(rows[0]) : null;
    },

    async updatePasswordHash(passwordHash, client = pool) {
      const { rows } = await client.query(
        `UPDATE settings SET password_hash = $1, session_epoch = session_epoch + 1
          WHERE singleton = true RETURNING ${COLUMNS}`,
        [passwordHash],
      );
      return rows[0] ? toSettings(rows[0]) : null;
    },
  };
}
