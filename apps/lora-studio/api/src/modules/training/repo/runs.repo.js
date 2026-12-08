const COLUMNS = `id, target_id, run_number, status, progress, files, error, job_id,
                 created_at, updated_at`;

// The workflow listing joins training_targets, so its columns need qualifying.
const JOINED_COLUMNS = `runs.id, runs.target_id, runs.run_number, runs.status, runs.progress,
                        runs.files, runs.error, runs.job_id, runs.created_at, runs.updated_at`;

const toRun = (row) => ({
  id: row.id,
  targetId: row.target_id,
  runNumber: row.run_number,
  status: row.status,
  progress: row.progress,
  files: row.files,
  error: row.error,
  jobId: row.job_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeRunsRepo({ pool }) {
  return {
    /**
     * Run numbers are per target and gap-free, so they are derived from the target's own
     * rows; the (target_id, run_number) unique constraint is what makes a concurrent
     * requeue fail loudly instead of duplicating a number.
     */
    async insert({ targetId, jobId = null }, client = pool) {
      const { rows } = await client.query(
        `INSERT INTO runs (target_id, run_number, job_id)
         VALUES ($1,
                 (SELECT COALESCE(MAX(run_number), 0) + 1 FROM runs WHERE target_id = $1),
                 $2)
         RETURNING ${COLUMNS}`,
        [targetId, jobId],
      );
      return toRun(rows[0]);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(`SELECT ${COLUMNS} FROM runs WHERE id = $1`, [id]);
      return rows[0] ? toRun(rows[0]) : null;
    },

    async listByTarget(targetId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM runs WHERE target_id = $1 ORDER BY run_number`,
        [targetId],
      );
      return rows.map(toRun);
    },

    /**
     * The run a preview batch renders from: the newest one that actually produced files.
     * Newest by run_number rather than by created_at — a requeue always takes the next
     * number, so the ordering is the user's own sequence.
     */
    async findLatestSucceededByTarget(targetId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS}
           FROM runs
          WHERE target_id = $1 AND status = 'succeeded'
       ORDER BY run_number DESC
          LIMIT 1`,
        [targetId],
      );
      return rows[0] ? toRun(rows[0]) : null;
    },

    /** Every run of every target on the workflow — what the Runs sub-step lists. */
    async listByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${JOINED_COLUMNS}
           FROM runs
           JOIN training_targets ON training_targets.id = runs.target_id
          WHERE training_targets.workflow_id = $1
       ORDER BY runs.created_at`,
        [workflowId],
      );
      return rows.map(toRun);
    },

    async update(
      id,
      { status = null, progress = null, files = null, error = null, jobId = null },
      client = pool,
    ) {
      const { rows } = await client.query(
        `UPDATE runs
            SET status   = COALESCE($2, status),
                progress = COALESCE($3::jsonb, progress),
                files    = COALESCE($4::jsonb, files),
                error    = COALESCE($5, error),
                job_id   = COALESCE($6, job_id)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, status, progress && JSON.stringify(progress), files && JSON.stringify(files), error, jobId],
      );
      return rows[0] ? toRun(rows[0]) : null;
    },
  };
}
