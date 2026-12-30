// "references" is a reserved SQL keyword, so the identifier is quoted in every
// statement here (see apps/lora-studio/db/migrations/*_create_workflow_core.cjs).
const COLUMNS = `id, workflow_id, position, pathname, thumbnail_pathname, label, created_at, updated_at`;

const toReference = (row) => ({
  id: row.id,
  workflowId: row.workflow_id,
  position: row.position,
  pathname: row.pathname,
  // The grid-sized derivative made when the reference was uploaded
  // (../service/add-reference.js) — null on anything uploaded before that existed, or
  // where the resize failed, so callers fall back to `pathname`.
  thumbnailPathname: row.thumbnail_pathname,
  label: row.label,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeReferencesRepo({ pool }) {
  return {
    async insert(
      { workflowId, position, pathname, thumbnailPathname = null, label = null },
      client = pool,
    ) {
      const { rows } = await client.query(
        `INSERT INTO "references" (workflow_id, position, pathname, thumbnail_pathname, label)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${COLUMNS}`,
        [workflowId, position, pathname, thumbnailPathname, label],
      );
      return toReference(rows[0]);
    },

    /** Each workflow's first reference, for Home's thumbnails: one query for the page. */
    async firstForWorkflows(workflowIds, client = pool) {
      if (workflowIds.length === 0) return new Map();
      const { rows } = await client.query(
        `SELECT DISTINCT ON (workflow_id) workflow_id, pathname, thumbnail_pathname
           FROM "references" WHERE workflow_id = ANY($1::uuid[])
          ORDER BY workflow_id, position`,
        [workflowIds],
      );
      return new Map(rows.map((row) => [row.workflow_id, { pathname: row.pathname, thumbnailPathname: row.thumbnail_pathname }]));
    },

    async listByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM "references" WHERE workflow_id = $1 ORDER BY position`,
        [workflowId],
      );
      return rows.map(toReference);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM "references" WHERE id = $1`,
        [id],
      );
      return rows[0] ? toReference(rows[0]) : null;
    },

    async remove(id, client = pool) {
      const { rowCount } = await client.query(`DELETE FROM "references" WHERE id = $1`, [id]);
      return rowCount > 0;
    },

    /** Swaps the stored photo after an edit. The previous locators are the caller's to delete. */
    async replaceImage(id, { pathname, thumbnailPathname }, client = pool) {
      const { rows } = await client.query(
        `UPDATE "references" SET pathname = $2, thumbnail_pathname = $3 WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, pathname, thumbnailPathname],
      );
      return rows[0] ? toReference(rows[0]) : null;
    },
  };
}
