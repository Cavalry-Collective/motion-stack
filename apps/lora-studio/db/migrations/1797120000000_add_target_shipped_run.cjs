exports.shorthands = undefined;

/**
 * The training run whose LoRA a target ships, when the creator picks one other than the
 * newest. Each run is a version with its own test renders and ratings; Publish offers the
 * picked version's files. Null means the newest successful run, which is what every target
 * shipped before this column existed. Deleting a run clears the pick.
 *
 * Additive only: the release before this one never reads it.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("training_targets", {
    shipped_run_id: { type: "uuid", references: "runs", onDelete: "SET NULL" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumn("training_targets", "shipped_run_id");
};
