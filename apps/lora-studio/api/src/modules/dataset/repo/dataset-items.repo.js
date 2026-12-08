const COLUMNS = `id, workflow_id, slot_id, label, instruction, caption, tags, source_reference_id,
                 status, error, current_version_id, caption_edited, created_at, updated_at`;

const toItem = (row) => ({
  id: row.id,
  workflowId: row.workflow_id,
  slotId: row.slot_id,
  label: row.label,
  instruction: row.instruction,
  caption: row.caption,
  tags: row.tags,
  sourceReferenceId: row.source_reference_id,
  status: row.status,
  error: row.error,
  currentVersionId: row.current_version_id,
  // Set whenever a human edits caption/tags through PATCH /items/:id; cleared back to
  // false whenever a caption job (re)writes the item, so a later job with
  // overwrite_edited=false knows to leave it alone (apps/lora-studio/db/migrations/*_add_dataset_item_caption_edited.cjs).
  captionEdited: row.caption_edited,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const emptySummary = () => ({ total: 0, captioned: 0, byStatus: {} });

/**
 * One grouped scan for however many workflows are asked about. `total` and `captioned`
 * are summed across the status groups rather than queried separately — they partition
 * the same rows, so the arithmetic is exact and it saves a second round trip.
 *
 * @returns {Promise<Map<string, { total: number, captioned: number, byStatus: Record<string, number> }>>}
 *   keyed by workflow id; a workflow with no items is absent from the map.
 */
async function summariesForWorkflows(workflowIds, client) {
  if (workflowIds.length === 0) return new Map();

  const { rows } = await client.query(
    `SELECT workflow_id,
            status,
            count(*)::int AS count,
            count(*) FILTER (WHERE caption IS NOT NULL AND caption <> '')::int AS captioned
       FROM dataset_items
      WHERE workflow_id = ANY($1::uuid[])
   GROUP BY workflow_id, status`,
    [workflowIds],
  );

  const summaries = new Map();
  for (const row of rows) {
    const summary = summaries.get(row.workflow_id) ?? emptySummary();
    summary.total += row.count;
    summary.captioned += row.captioned;
    summary.byStatus[row.status] = row.count;
    summaries.set(row.workflow_id, summary);
  }
  return summaries;
}

export function makeDatasetItemsRepo({ pool }) {
  return {
    async insert(
      {
        workflowId,
        slotId = null,
        label = null,
        instruction = null,
        caption = null,
        tags = [],
        sourceReferenceId = null,
        status = "pending",
      },
      client = pool,
    ) {
      const { rows } = await client.query(
        `INSERT INTO dataset_items
           (workflow_id, slot_id, label, instruction, caption, tags, source_reference_id, status)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         RETURNING ${COLUMNS}`,
        [
          workflowId,
          slotId,
          label,
          instruction,
          caption,
          JSON.stringify(tags),
          sourceReferenceId,
          status,
        ],
      );
      return toItem(rows[0]);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM dataset_items WHERE id = $1`,
        [id],
      );
      return rows[0] ? toItem(rows[0]) : null;
    },

    /** @param {string | null} status Optional status filter for the Review grid. */
    async listByWorkflow(workflowId, { status = null } = {}, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS}
           FROM dataset_items
          WHERE workflow_id = $1
            AND ($2::text IS NULL OR status = $2)
       ORDER BY created_at`,
        [workflowId, status],
      );
      return rows.map(toItem);
    },

    async update(
      id,
      {
        instruction = null,
        label = null,
        caption = null,
        tags = null,
        status = null,
        error = null,
        currentVersionId = null,
        sourceReferenceId = null,
        captionEdited = null,
        // COALESCE can only leave a column alone or overwrite it — it has no way to write
        // an explicit NULL. Regenerating an item that previously failed has to clear the
        // stale reason, so that one intent gets its own flag rather than a sentinel value.
        clearError = false,
        // A new current image makes a written caption describe the wrong picture. One the
        // creator edited is theirs and stays.
        clearAutoCaption = false,
      },
      client = pool,
    ) {
      const { rows } = await client.query(
        `UPDATE dataset_items
            SET instruction        = COALESCE($2, instruction),
                label              = COALESCE($3, label),
                caption            = CASE WHEN $12 AND NOT caption_edited THEN NULL ELSE COALESCE($4, caption) END,
                tags               = COALESCE($5::jsonb, tags),
                status             = COALESCE($6, status),
                error              = CASE WHEN $10 THEN NULL ELSE COALESCE($7, error) END,
                current_version_id = COALESCE($8, current_version_id),
                caption_edited     = COALESCE($9, caption_edited),
                source_reference_id = COALESCE($11, source_reference_id)
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [
          id,
          instruction,
          label,
          caption,
          tags && JSON.stringify(tags),
          status,
          error,
          currentVersionId,
          captionEdited,
          clearError,
          sourceReferenceId,
          clearAutoCaption,
        ],
      );
      return rows[0] ? toItem(rows[0]) : null;
    },

    /**
     * A generation attempt ended (worker error, or the job was terminated) without
     * producing a usable result. Whether that makes the item "failed" depends on
     * whether it already has an image: a regenerate attempt that fails or is
     * terminated leaves the prior successful version in place, so the item is still
     * "generated", not "failed" (vstack review comments ccudrnb, ck2j4r5: "as long as
     * there's an image here, it's not failed"). Only an item with no image at all
     * becomes "failed". Either way this is the terminal state — it must not leave the
     * item sitting at "generating" forever, which is why this sets a definite status
     * rather than leaving it alone. One conditional statement so a concurrent
     * webhook/terminate call can't race a separate read-then-write.
     */
    async recordGenerationFailure(id, message, client = pool) {
      const { rows } = await client.query(
        `UPDATE dataset_items
            SET status = CASE WHEN current_version_id IS NULL THEN 'failed' ELSE 'generated' END,
                error  = $2
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, message],
      );
      return rows[0] ? toItem(rows[0]) : null;
    },

    /** Every item of a workflow, with their versions (the foreign key cascades). */
    async removeByWorkflow(workflowId, client = pool) {
      await client.query(`DELETE FROM dataset_items WHERE workflow_id = $1`, [workflowId]);
    },

    async remove(id, client = pool) {
      const { rowCount } = await client.query(`DELETE FROM dataset_items WHERE id = $1`, [id]);
      return rowCount > 0;
    },

    /**
     * Cheap counts for the workflows-table stage line and the Review/Captions headers —
     * status breakdown plus how many items already carry a caption. Batched: the
     * workflows table asks for a whole page at once, and a query per row is what made
     * that endpoint slow enough to notice against a remote database.
     *
     * Returns a Map keyed by workflow id; an id with no items is absent, so callers
     * that need the zero shape supply it (`summary` below).
     */
    summariesForWorkflows: (workflowIds, client = pool) =>
      summariesForWorkflows(workflowIds, client),

    /** Each workflow's first generated image, for Home's thumbnails: one query for the page. */
    async firstImagesForWorkflows(workflowIds, client = pool) {
      if (workflowIds.length === 0) return new Map();
      const { rows } = await client.query(
        `SELECT DISTINCT ON (i.workflow_id) i.workflow_id, v.pathname, v.thumbnail_pathname
           FROM dataset_items i JOIN item_versions v ON v.id = i.current_version_id
          WHERE i.workflow_id = ANY($1::uuid[]) AND i.status = 'generated'
          ORDER BY i.workflow_id, i.created_at`,
        [workflowIds],
      );
      return new Map(rows.map((row) => [row.workflow_id, { pathname: row.pathname, thumbnailPathname: row.thumbnail_pathname }]));
    },

    async summary(workflowId, client = pool) {
      const summaries = await summariesForWorkflows([workflowId], client);
      return summaries.get(workflowId) ?? emptySummary();
    },
  };
}
