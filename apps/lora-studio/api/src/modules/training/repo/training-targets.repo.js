const COLUMNS = `id, workflow_id, family, checkpoint_id, checkpoint_display, params, output_name,
                 shipped_run_id, shipped_epoch, created_at, updated_at`;

const toTarget = (row) => ({
  id: row.id,
  workflowId: row.workflow_id,
  family: row.family,
  checkpointId: row.checkpoint_id,
  checkpointDisplay: row.checkpoint_display,
  params: row.params,
  outputName: row.output_name,
  shippedRunId: row.shipped_run_id,
  shippedEpoch: row.shipped_epoch,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeTrainingTargetsRepo({ pool }) {
  return {
    async insert(
      {
        workflowId,
        family,
        checkpointId,
        checkpointDisplay = null,
        params = {},
        outputName = null,
      },
      client = pool,
    ) {
      const { rows } = await client.query(
        `INSERT INTO training_targets
           (workflow_id, family, checkpoint_id, checkpoint_display, params, output_name)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING ${COLUMNS}`,
        [workflowId, family, checkpointId, checkpointDisplay, JSON.stringify(params), outputName],
      );
      return toTarget(rows[0]);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM training_targets WHERE id = $1`,
        [id],
      );
      return rows[0] ? toTarget(rows[0]) : null;
    },

    async countByCheckpoint(checkpointId, client = pool) {
      const { rows } = await client.query(
        `SELECT count(*)::int AS count FROM training_targets WHERE checkpoint_id = $1`,
        [checkpointId],
      );
      return rows[0].count;
    },

    async listByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM training_targets WHERE workflow_id = $1 ORDER BY created_at`,
        [workflowId],
      );
      return rows.map(toTarget);
    },

    async update(id, { params = null, outputName = null }, client = pool) {
      const { rows } = await client.query(
        `UPDATE training_targets
            SET params      = COALESCE($2::jsonb, params),
                output_name = COALESCE($3, output_name)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, params && JSON.stringify(params), outputName],
      );
      return rows[0] ? toTarget(rows[0]) : null;
    },

    /** Which run's LoRA the target ships, and which of its checkpoints; null goes back to the newest run's last. */
    async setShippedRun(id, runId, epoch = null, client = pool) {
      const { rows } = await client.query(
        `UPDATE training_targets SET shipped_run_id = $2, shipped_epoch = $3 WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, runId, epoch],
      );
      return rows[0] ? toTarget(rows[0]) : null;
    },

    async remove(id, client = pool) {
      const { rowCount } = await client.query(`DELETE FROM training_targets WHERE id = $1`, [id]);
      return rowCount > 0;
    },
  };
}
