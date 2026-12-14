exports.shorthands = undefined;

/**
 * Three choices the studio now keeps:
 *
 * - `workflows.effort` is how much the creator wants to spend on this LoRA, chosen on the
 *   Subject stage. It sets the dataset size and the size of the post-training test
 *   renders. Null means the app default. A character plan composed before this column
 *   existed keeps its size, so the backfill copies `plans.recipe.size` across.
 * - `workflows.test_prompt` is the image prompt the post-training test renders. Null means
 *   the default caption.
 * - `render_ratings` holds the creator's thumbs up or down, and an optional note, on one
 *   render of a preview batch. A render is an entry in the batch's results, not a row, so
 *   a rating is keyed by the batch and the render's pathname.
 *
 * Additive only: the release before this one never reads any of it, so it is safe to
 * apply while that release still runs.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("workflows", {
    effort: { type: "text", check: "effort IN ('low', 'standard', 'max')" },
    test_prompt: { type: "text", check: "char_length(test_prompt) <= 2000" },
  });
  pgm.sql(`
    UPDATE workflows w
       SET effort = p.recipe->>'size'
      FROM plans p
     WHERE p.workflow_id = w.id
       AND p.recipe->>'size' IN ('low', 'standard', 'max')
  `);

  pgm.createTable("render_ratings", {
    batch_id: { type: "uuid", notNull: true, references: "preview_batches", onDelete: "CASCADE" },
    pathname: { type: "text", notNull: true },
    rating: { type: "smallint", check: "rating IN (-1, 1)" },
    feedback: { type: "text", check: "char_length(feedback) <= 300" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("render_ratings", "render_ratings_pkey", { primaryKey: ["batch_id", "pathname"] });
  pgm.createTrigger("render_ratings", "render_ratings_set_updated_at", {
    when: "BEFORE",
    operation: "UPDATE",
    level: "ROW",
    function: "set_updated_at",
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropTable("render_ratings");
  pgm.dropColumn("workflows", ["effort", "test_prompt"]);
};
