const COLUMNS = `id, item_id, pathname, thumbnail_pathname, seed, params, fidelity, created_at, updated_at`;

const toVersion = (row) => ({
  id: row.id,
  itemId: row.item_id,
  pathname: row.pathname,
  // Set by the best-effort thumbnail step after the version is committed
  // (../service/generate-item-thumbnail.js) — null until then, or forever on a resize
  // failure, since the full-resolution `pathname` is what a viewer falls back to.
  thumbnailPathname: row.thumbnail_pathname,
  // bigint arrives as a string from pg; seeds are identifiers, not arithmetic.
  seed: row.seed,
  params: row.params,
  // The fidelity gate's verdict for this version, or null where the gate never ran
  // (reuse/upload versions, pre-gate history) — ../domain/fidelity.js.
  fidelity: row.fidelity,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeItemVersionsRepo({ pool }) {
  return {
    async insert({ itemId, pathname, seed = null, params = {} }, client = pool) {
      const { rows } = await client.query(
        `INSERT INTO item_versions (item_id, pathname, seed, params)
         VALUES ($1, $2, $3, $4::jsonb)
         RETURNING ${COLUMNS}`,
        [itemId, pathname, seed, JSON.stringify(params)],
      );
      return toVersion(rows[0]);
    },

    /** Newest first — the version history a Review card opens. */
    async listByItem(itemId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM item_versions WHERE item_id = $1 ORDER BY created_at DESC`,
        [itemId],
      );
      return rows.map(toVersion);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM item_versions WHERE id = $1`,
        [id],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async setFidelity(id, fidelity, client = pool) {
      const { rows } = await client.query(
        `UPDATE item_versions SET fidelity = $2::jsonb WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, JSON.stringify(fidelity)],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },

    async setThumbnail(id, thumbnailPathname, client = pool) {
      const { rows } = await client.query(
        `UPDATE item_versions SET thumbnail_pathname = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, thumbnailPathname],
      );
      return rows[0] ? toVersion(rows[0]) : null;
    },
  };
}
