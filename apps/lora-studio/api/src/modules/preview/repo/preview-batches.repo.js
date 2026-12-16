const COLUMNS = `id, workflow_id, target_id, request, results, status, job_id, listed, created_at, updated_at`;

const toBatch = (row) => ({
  id: row.id,
  workflowId: row.workflow_id,
  targetId: row.target_id,
  request: row.request,
  results: row.results,
  status: row.status,
  jobId: row.job_id,
  listed: row.listed,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makePreviewBatchesRepo({ pool }) {
  return {
    async insert({ workflowId, targetId, request = {}, jobId = null }, client = pool) {
      const { rows } = await client.query(
        `INSERT INTO preview_batches (workflow_id, target_id, request, job_id)
         VALUES ($1, $2, $3::jsonb, $4)
         RETURNING ${COLUMNS}`,
        [workflowId, targetId, JSON.stringify(request), jobId],
      );
      return toBatch(rows[0]);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM preview_batches WHERE id = $1`,
        [id],
      );
      return rows[0] ? toBatch(rows[0]) : null;
    },

    /** Holds the row until the caller's transaction ends, so a delete works on current renders. */
    async findByIdForUpdate(id, client) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM preview_batches WHERE id = $1 FOR UPDATE`,
        [id],
      );
      return rows[0] ? toBatch(rows[0]) : null;
    },

    async remove(id, client = pool) {
      await client.query(`DELETE FROM preview_batches WHERE id = $1`, [id]);
    },

    /** Newest first — the Preview step shows the latest batch on top. */
    async listByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM preview_batches WHERE workflow_id = $1 ORDER BY created_at DESC`,
        [workflowId],
      );
      return rows.map(toBatch);
    },

    async setListed(id, pathnames, client = pool) {
      const { rows } = await client.query(
        `UPDATE preview_batches SET listed = $2::text[] WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, pathnames],
      );
      return rows[0] ? toBatch(rows[0]) : null;
    },

    /**
     * Merges the likeness scores into `results.likeness` in one statement, so a render
     * deleted while the judge ran is not written back.
     */
    async setLikeness(id, likeness, client = pool) {
      const { rows } = await client.query(
        `UPDATE preview_batches
            SET results = COALESCE(results, '{}'::jsonb) || jsonb_build_object('likeness', $2::jsonb)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, JSON.stringify(likeness)],
      );
      return rows[0] ? toBatch(rows[0]) : null;
    },

    async update(id, { status = null, results = null, jobId = null }, client = pool) {
      const { rows } = await client.query(
        `UPDATE preview_batches
            SET status  = COALESCE($2, status),
                results = COALESCE($3::jsonb, results),
                job_id  = COALESCE($4, job_id)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, status, results && JSON.stringify(results), jobId],
      );
      return rows[0] ? toBatch(rows[0]) : null;
    },
  };
}
