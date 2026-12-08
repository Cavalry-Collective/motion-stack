const COLUMNS = `id, workflow_id, model, axes, image_count, slots, recipe, planner_prompt, generated_at, created_at, updated_at`;

const toPlan = (row) => ({
  id: row.id,
  workflowId: row.workflow_id,
  model: row.model,
  axes: row.axes,
  imageCount: row.image_count,
  slots: row.slots,
  recipe: row.recipe,
  plannerPrompt: row.planner_prompt,
  generatedAt: row.generated_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makePlansRepo({ pool }) {
  return {
    async findByWorkflow(workflowId, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM plans WHERE workflow_id = $1`,
        [workflowId],
      );
      return rows[0] ? toPlan(rows[0]) : null;
    },

    /**
     * A workflow has exactly one plan, so regenerating writes the same row — the unique
     * workflow_id is the conflict target rather than a read-then-branch in the service.
     */
    async upsert(
      { workflowId, model = null, axes = null, imageCount = null, slots = null, recipe = null, generatedAt = null },
      client = pool,
    ) {
      const { rows } = await client.query(
        `INSERT INTO plans (workflow_id, model, axes, image_count, slots, generated_at, recipe)
         VALUES ($1, $2, COALESCE($3::jsonb, '[]'::jsonb), COALESCE($4, 30),
                 COALESCE($5::jsonb, '[]'::jsonb), $6, $7::jsonb)
         ON CONFLICT (workflow_id) DO UPDATE
            SET model        = COALESCE(EXCLUDED.model, plans.model),
                axes         = COALESCE($3::jsonb, plans.axes),
                image_count  = COALESCE($4, plans.image_count),
                slots        = COALESCE($5::jsonb, plans.slots),
                generated_at = COALESCE(EXCLUDED.generated_at, plans.generated_at),
                recipe       = COALESCE($7::jsonb, plans.recipe)
         RETURNING ${COLUMNS}`,
        [
          workflowId,
          model,
          axes && JSON.stringify(axes),
          imageCount,
          slots && JSON.stringify(slots),
          generatedAt,
          recipe && JSON.stringify(recipe),
        ],
      );
      return toPlan(rows[0]);
    },

    /** Its own write, since `upsert` cannot tell "leave it" from "clear it" — null resets. */
    async setPlannerPrompt(workflowId, plannerPrompt, client = pool) {
      const { rows } = await client.query(
        `INSERT INTO plans (workflow_id, planner_prompt)
         VALUES ($1, $2)
         ON CONFLICT (workflow_id) DO UPDATE SET planner_prompt = EXCLUDED.planner_prompt
         RETURNING ${COLUMNS}`,
        [workflowId, plannerPrompt],
      );
      return toPlan(rows[0]);
    },
  };
}
