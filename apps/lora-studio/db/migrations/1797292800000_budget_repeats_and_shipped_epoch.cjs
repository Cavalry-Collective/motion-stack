exports.shorthands = undefined;

/**
 * Training length moves from a fixed repeat count to a step budget set from the photo
 * count (api training-params.js `budgetRepeats`). Each saved recipe in Settings carried
 * the old fixed count, which would keep overriding the budget, so it is cleared. An
 * operator can still set a count again in Settings → Training.
 *
 * Down restores the old house default of 10 to every recipe that has none.
 *
 * It also adds the checkpoint a target ships, by epoch. Null ships the run's last one.
 */

const RECIPE_KEYS = ["training_params_sdxl", "training_params_flux", "training_params_krea"];

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  for (const key of RECIPE_KEYS) {
    pgm.sql(`
      UPDATE settings
         SET defaults = jsonb_set(defaults, '{${key}}', (defaults -> '${key}') - 'repeats')
       WHERE jsonb_typeof(defaults -> '${key}') = 'object'
    `);
  }
  pgm.addColumn("training_targets", {
    shipped_epoch: { type: "integer", check: "shipped_epoch > 0" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumn("training_targets", "shipped_epoch");
  for (const key of RECIPE_KEYS) {
    pgm.sql(`
      UPDATE settings
         SET defaults = jsonb_set(defaults, '{${key},repeats}', '10'::jsonb)
       WHERE jsonb_typeof(defaults -> '${key}') = 'object'
         AND NOT (defaults -> '${key}') ? 'repeats'
    `);
  }
};
