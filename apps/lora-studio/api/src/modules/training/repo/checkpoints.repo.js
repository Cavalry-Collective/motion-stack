import { conflict } from "../../../shared/utils/errors.js";

// The checkpoint catalogue adapter (../domain/checkpoints.js "CheckpointsRepo").

const COLUMNS = `id, display, family, hf_repo, download_url, page_url, note, is_base, created_at, updated_at`;

const UNIQUE_VIOLATION = "23505";

/** @returns {import('../domain/checkpoints.js').Checkpoint} */
const toCheckpoint = (row) => ({
  id: row.id,
  display: row.display,
  family: row.family,
  hfRepo: row.hf_repo,
  downloadUrl: row.download_url,
  pageUrl: row.page_url,
  note: row.note,
  base: row.is_base,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** @returns {import('../domain/checkpoints.js').CheckpointsRepo} */
export function makeCheckpointsRepo({ pool }) {
  return {
    async list(client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM checkpoints ORDER BY family, is_base DESC, display`,
      );
      return rows.map(toCheckpoint);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(`SELECT ${COLUMNS} FROM checkpoints WHERE id = $1`, [id]);
      return rows[0] ? toCheckpoint(rows[0]) : null;
    },

    async findBase(family, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM checkpoints WHERE family = $1 AND is_base`,
        [family],
      );
      return rows[0] ? toCheckpoint(rows[0]) : null;
    },

    async insert({ id, display, family, hfRepo, downloadUrl, pageUrl, note, base }, client = pool) {
      try {
        const { rows } = await client.query(
          `INSERT INTO checkpoints (id, display, family, hf_repo, download_url, page_url, note, is_base)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING ${COLUMNS}`,
          [id, display, family, hfRepo, downloadUrl, pageUrl, note, base],
        );
        return toCheckpoint(rows[0]);
      } catch (cause) {
        // The primary key is the only unique constraint an insert can hit: the service
        // clears the family's base first, in the same transaction.
        if (cause.code === UNIQUE_VIOLATION && cause.constraint === "checkpoints_pkey") {
          throw conflict("CHECKPOINT_EXISTS", `A checkpoint with id "${id}" already exists.`);
        }
        throw cause;
      }
    },

    async update(id, { display, family, hfRepo, downloadUrl, pageUrl, note, base }, client = pool) {
      const { rows } = await client.query(
        `UPDATE checkpoints
            SET display = $2, family = $3, hf_repo = $4, download_url = $5, page_url = $6,
                note = $7, is_base = $8
          WHERE id = $1
          RETURNING ${COLUMNS}`,
        [id, display, family, hfRepo, downloadUrl, pageUrl, note, base],
      );
      return rows[0] ? toCheckpoint(rows[0]) : null;
    },

    async clearBase(family, client = pool) {
      await client.query(`UPDATE checkpoints SET is_base = false WHERE family = $1 AND is_base`, [family]);
    },

    async remove(id, client = pool) {
      await client.query(`DELETE FROM checkpoints WHERE id = $1`, [id]);
    },
  };
}
