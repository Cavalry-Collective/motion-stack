const COLUMNS = `id, workflow_id, destination, listing, status, remote_url, error,
                 created_at, updated_at`;

const toPublish = (row) => ({
  id: row.id,
  workflowId: row.workflow_id,
  destination: row.destination,
  listing: row.listing,
  status: row.status,
  remoteUrl: row.remote_url,
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makePublishesRepo({ pool }) {
  return {
    async insert({ workflowId, destination, listing = {} }, client = pool) {
      const { rows } = await client.query(
        `INSERT INTO publishes (workflow_id, destination, listing)
         VALUES ($1, $2, $3::jsonb)
         RETURNING ${COLUMNS}`,
        [workflowId, destination, JSON.stringify(listing)],
      );
      return toPublish(rows[0]);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(`SELECT ${COLUMNS} FROM publishes WHERE id = $1`, [id]);
      return rows[0] ? toPublish(rows[0]) : null;
    },

    async listByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM publishes WHERE workflow_id = $1 ORDER BY created_at DESC`,
        [workflowId],
      );
      return rows.map(toPublish);
    },

    /** Which of these workflows have a recorded link on any site (specs/010-redesign R8). */
    async publishedWorkflowIds(workflowIds, client = pool) {
      if (workflowIds.length === 0) return new Set();
      const { rows } = await client.query(
        `SELECT DISTINCT workflow_id FROM publishes
          WHERE workflow_id = ANY($1::uuid[]) AND status = 'succeeded' AND remote_url IS NOT NULL`,
        [workflowIds],
      );
      return new Set(rows.map((row) => row.workflow_id));
    },

    async findLatestByDestination(workflowId, destination, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM publishes WHERE workflow_id = $1 AND destination = $2
          ORDER BY created_at DESC LIMIT 1`,
        [workflowId, destination],
      );
      return rows[0] ? toPublish(rows[0]) : null;
    },

    /** Writes exactly what it is given, so a link can be cleared (`update` cannot write null). */
    async setOutcome(id, { status, remoteUrl, error }, client = pool) {
      const { rows } = await client.query(
        `UPDATE publishes SET status = $2, remote_url = $3, error = $4 WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, status, remoteUrl, error],
      );
      return rows[0] ? toPublish(rows[0]) : null;
    },

    async update(id, { status = null, remoteUrl = null, error = null }, client = pool) {
      const { rows } = await client.query(
        `UPDATE publishes
            SET status     = COALESCE($2, status),
                remote_url = COALESCE($3, remote_url),
                error      = COALESCE($4, error)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, status, remoteUrl, error],
      );
      return rows[0] ? toPublish(rows[0]) : null;
    },
  };
}
