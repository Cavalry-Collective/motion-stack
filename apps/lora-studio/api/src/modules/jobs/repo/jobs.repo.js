const COLUMNS = `id, type, workflow_id, subject_id, payload, runpod_request_id, status, progress,
                 result, error, webhook_secret, progress_secret, worker_id, created_at, updated_at`;

const toJob = (row) => ({
  id: row.id,
  type: row.type,
  workflowId: row.workflow_id,
  subjectId: row.subject_id,
  payload: row.payload,
  runpodRequestId: row.runpod_request_id,
  status: row.status,
  progress: row.progress,
  result: row.result,
  error: row.error,
  webhookSecret: row.webhook_secret,
  progressSecret: row.progress_secret,
  workerId: row.worker_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeJobsRepo({ pool }) {
  return {
    async insert(
      { type, workflowId, subjectId = null, payload = {}, webhookSecret, progressSecret },
      client = pool,
    ) {
      const { rows } = await client.query(
        `INSERT INTO jobs (type, workflow_id, subject_id, payload, webhook_secret, progress_secret)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)
         RETURNING ${COLUMNS}`,
        [type, workflowId, subjectId, JSON.stringify(payload), webhookSecret, progressSecret],
      );
      return toJob(rows[0]);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(`SELECT ${COLUMNS} FROM jobs WHERE id = $1`, [id]);
      return rows[0] ? toJob(rows[0]) : null;
    },

    /** The RunPod webhook identifies the work by its request id, not by our job id. */
    async findByRunpodRequestId(runpodRequestId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM jobs WHERE runpod_request_id = $1`,
        [runpodRequestId],
      );
      return rows[0] ? toJob(rows[0]) : null;
    },

    async listByWorkflow(workflowId, { status = null } = {}, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS}
           FROM jobs
          WHERE workflow_id = $1
            AND ($2::text IS NULL OR status = $2)
       ORDER BY created_at DESC`,
        [workflowId, status],
      );
      return rows.map(toJob);
    },

    /**
     * Status breakdown for the workflows-table job counts, for a whole page of rows in
     * one scan — the table asks about every workflow it renders, and a query per row is
     * what made that endpoint slow against a remote database.
     *
     * Returns a Map keyed by workflow id; a workflow with no jobs is absent.
     */
    async countsForWorkflows(workflowIds, client = pool) {
      if (workflowIds.length === 0) return new Map();

      const { rows } = await client.query(
        `SELECT workflow_id, status, count(*)::int AS count
           FROM jobs
          WHERE workflow_id = ANY($1::uuid[])
       GROUP BY workflow_id, status`,
        [workflowIds],
      );

      const counts = new Map();
      for (const row of rows) {
        const byStatus = counts.get(row.workflow_id) ?? {};
        byStatus[row.status] = row.count;
        counts.set(row.workflow_id, byStatus);
      }
      return counts;
    },

    /**
     * What the topbar's jobs menu lists, newest first, carrying the name of the workflow
     * each job belongs to: every job still in flight, plus every failure nobody has dealt
     * with yet. A failure stays until it is dismissed or re-run, or until the user moves on:
     * once a newer job or a new workflow is started, an older failure is past news here.
     * The workflow's own screens still show it.
     */
    async listForMenu(client = pool) {
      // Named columns, not the shared list: that one carries `webhook_secret` and
      // `progress_secret`, and this row is one mapping away from the topbar.
      const { rows } = await client.query(
        `SELECT j.id, j.type, j.workflow_id, j.status, j.progress, j.created_at, j.payload,
                j.error, j.subject_id,
                w.name AS workflow_name, w.current_step
           FROM jobs j
           JOIN workflows w ON w.id = j.workflow_id
          WHERE j.status NOT IN ('succeeded', 'failed', 'terminated')
             OR (j.status = 'failed' AND j.dismissed_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM jobs newer WHERE newer.created_at > j.updated_at)
                 AND NOT EXISTS (SELECT 1 FROM workflows fresh WHERE fresh.created_at > j.updated_at))
          ORDER BY j.created_at DESC`,
      );
      return rows.map((row) => ({
        id: row.id,
        type: row.type,
        workflowId: row.workflow_id,
        workflowName: row.workflow_name,
        currentStep: row.current_step,
        status: row.status,
        progress: row.progress,
        createdAt: row.created_at,
        error: row.error,
        subjectId: row.subject_id,
        payload: row.payload ?? null,
        queueDiagnostics: row.payload?.diagnostics ?? [],
        ...(row.type === "dataset_batch" ? { progressLabel: "images" } : {}),
      }));
    },

    /** Takes a dealt-with failure off the menu. Already-dismissed stays dismissed. */
    async markDismissed(id, client = pool) {
      const { rows } = await client.query(
        `UPDATE jobs
            SET dismissed_at = now()
          WHERE id = $1 AND status = 'failed' AND dismissed_at IS NULL
      RETURNING ${COLUMNS}`,
        [id],
      );
      return rows[0] ? toJob(rows[0]) : null;
    },

    /**
     * Every open job in the system, in full — what the reconcile sweep works from.
     * `listForMenu` above cannot serve it: that one is trimmed for the topbar and
     * drops the request id, payload and webhook secret reconciling a job needs.
     */
    async listNonTerminalAll(client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS}
           FROM jobs
          WHERE status NOT IN ('succeeded', 'failed', 'terminated')`,
      );
      return rows.map(toJob);
    },

    /**
     * Every open job submitted to one RunPod endpoint, with its LoRA's name — what
     * Settings → Workers joins its workers to. Named columns: no secrets leave here.
     */
    async listOpenOnEndpoint(endpointId, client = pool) {
      const { rows } = await client.query(
        `SELECT j.id, j.type, j.workflow_id, j.status, j.runpod_request_id, j.worker_id,
                w.name AS workflow_name
           FROM jobs j
           JOIN workflows w ON w.id = j.workflow_id
          WHERE j.status NOT IN ('succeeded', 'failed', 'terminated')
            AND j.payload->>'endpointId' = $1`,
        [endpointId],
      );
      return rows.map((row) => ({
        id: row.id,
        type: row.type,
        workflowId: row.workflow_id,
        workflowName: row.workflow_name,
        status: row.status,
        runpodRequestId: row.runpod_request_id,
        workerId: row.worker_id,
      }));
    },

    /** Every job that hasn't reached a terminal status — what terminate-jobs targets. */
    async listNonTerminalByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS}
           FROM jobs
          WHERE workflow_id = $1
            AND status NOT IN ('succeeded', 'failed', 'terminated')`,
        [workflowId],
      );
      return rows.map(toJob);
    },

    async update(
      id,
      {
        status = null,
        payload = null,
        progress = null,
        result = null,
        error = null,
        runpodRequestId = null,
        workerId = null,
      },
      client = pool,
    ) {
      const { rows } = await client.query(
        `UPDATE jobs
            SET status            = COALESCE($2, status),
                payload           = COALESCE($3::jsonb, payload),
                progress          = COALESCE($4::jsonb, progress),
                result            = COALESCE($5::jsonb, result),
                error             = COALESCE($6, error),
                runpod_request_id = COALESCE($7, runpod_request_id),
                worker_id         = COALESCE($8, worker_id)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [
          id,
          status,
          payload && JSON.stringify(payload),
          progress && JSON.stringify(progress),
          result && JSON.stringify(result),
          error,
          runpodRequestId,
          workerId,
        ],
      );
      return rows[0] ? toJob(rows[0]) : null;
    },

    /**
     * Closes a job out, but only if nothing has closed it already. RunPod retries a
     * webhook up to twice more, and a user can terminate a job mid-flight, so "is this
     * still open?" and "claim it" have to be one statement rather than a read followed by
     * a write (apps/lora-studio/api/CLAUDE.md "Concurrency"). Returns null when the job was
     * already terminal — the caller then treats the delivery as a duplicate.
     */
    async transitionIfPending(
      id,
      { status, result = null, error = null, runpodRequestId = null, workerId = null },
      client = pool,
    ) {
      const { rows } = await client.query(
        `UPDATE jobs
            SET status            = $2,
                result            = COALESCE($3::jsonb, result),
                error             = $4,
                runpod_request_id = COALESCE($5, runpod_request_id),
                worker_id         = COALESCE($6, worker_id)
          WHERE id = $1
            AND status NOT IN ('succeeded', 'failed', 'terminated')
        RETURNING ${COLUMNS}`,
        [id, status, result && JSON.stringify(result), error, runpodRequestId, workerId],
      );
      return rows[0] ? toJob(rows[0]) : null;
    },
  };
}
