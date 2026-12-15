import { DEFAULT_CLOTHING_MODE } from "../domain/workflow.js";

const COLUMNS = `id, name, trigger_word, type, family, source_mode, current_step, description, clothing_mode, clothing_description, recommended_weight, effort, test_prompt, test_prompts, created_at, updated_at`;

const toWorkflow = (row) => ({
  id: row.id,
  name: row.name,
  triggerWord: row.trigger_word,
  type: row.type,
  family: row.family,
  sourceMode: row.source_mode,
  currentStep: row.current_step,
  description: row.description,
  clothingMode: row.clothing_mode,
  clothingDescription: row.clothing_description,
  // numeric comes back from pg as a string.
  recommendedWeight: row.recommended_weight === null ? null : Number(row.recommended_weight),
  effort: row.effort,
  testPrompt: row.test_prompt,
  // The post-training test's prompts as the creator listed them; null means the defaults.
  testPrompts: row.test_prompts,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function makeWorkflowsRepo({ pool }) {
  return {
    async insert(
      {
        name,
        triggerWord = null,
        type,
        family = null,
        description = null,
        clothingMode = null,
        clothingDescription = null,
        effort = null,
      },
      client = pool,
    ) {
      const { rows } = await client.query(
        `INSERT INTO workflows (name, trigger_word, type, family, description, clothing_mode, clothing_description, effort)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${COLUMNS}`,
        [name, triggerWord, type, family, description, clothingMode ?? DEFAULT_CLOTHING_MODE, clothingDescription, effort],
      );
      return toWorkflow(rows[0]);
    },

    /** Names that are a version of `stem` ("stem v2", "stem v3"…), for picking the next one. */
    async listVersionNames(stem, client = pool) {
      const { rows } = await client.query(
        `SELECT name FROM workflows WHERE starts_with(lower(name), lower($1) || ' v')`,
        [stem],
      );
      return rows.map((row) => row.name);
    },

    async findById(id, client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM workflows WHERE id = $1`,
        [id],
      );
      return rows[0] ? toWorkflow(rows[0]) : null;
    },

    /** Most-recently-touched first — the order the workflows table renders. */
    async list(client = pool) {
      const { rows } = await client.query(
        `SELECT ${COLUMNS} FROM workflows ORDER BY updated_at DESC`,
      );
      return rows.map(toWorkflow);
    },

    /**
     * Any subset; an omitted field leaves its column untouched. `testPrompts` alone can be
     * cleared: null hands the test back to the defaults, so undefined is the only "leave it".
     */
    async update(
      id,
      {
        name = null,
        triggerWord = null,
        type = null,
        family = null,
        sourceMode = null,
        currentStep = null,
        description = null,
        clothingMode = null,
        clothingDescription = null,
        recommendedWeight = null,
        effort = null,
        testPrompts = undefined,
      },
      client = pool,
    ) {
      const { rows } = await client.query(
        `UPDATE workflows
            SET name         = COALESCE($2, name),
                trigger_word = COALESCE($3, trigger_word),
                family       = COALESCE($4, family),
                source_mode  = COALESCE($5, source_mode),
                current_step = COALESCE($6, current_step),
                description  = COALESCE($7, description),
                type         = COALESCE($8, type),
                clothing_mode        = COALESCE($9, clothing_mode),
                clothing_description = COALESCE($10, clothing_description),
                recommended_weight   = COALESCE($11, recommended_weight),
                effort               = COALESCE($12, effort),
                test_prompts         = CASE WHEN $13::boolean THEN $14::text[] ELSE test_prompts END
          WHERE id = $1
        RETURNING ${COLUMNS}`,
        [id, name, triggerWord, family, sourceMode, currentStep, description, type, clothingMode, clothingDescription, recommendedWeight, effort, testPrompts !== undefined, testPrompts ?? null],
      );
      return rows[0] ? toWorkflow(rows[0]) : null;
    },

    /** References, plans, items, targets, jobs and the rest cascade with the row. */
    async remove(id, client = pool) {
      const { rowCount } = await client.query(`DELETE FROM workflows WHERE id = $1`, [id]);
      return rowCount > 0;
    },
  };
}
