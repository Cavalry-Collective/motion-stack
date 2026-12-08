exports.shorthands = undefined;

/**
 * The Review stage lets the creator choose what the listing shows.
 *
 * - `preview_batches.listed` holds the pathnames of the batch's renders picked for the
 *   listing. Empty means none picked from that batch.
 * - `workflows.recommended_weight` is the LoRA weight the listing recommends. Null means
 *   the creator has not chosen one.
 *
 * Additive only: the release before this one never reads either column, so it is safe
 * to apply while that release still runs.
 */
exports.up = (pgm) => {
  pgm.addColumn("preview_batches", {
    listed: { type: "text[]", notNull: true, default: pgm.func("'{}'::text[]") },
  });
  pgm.addColumn("workflows", {
    recommended_weight: {
      type: "numeric(3,2)",
      check: "recommended_weight >= 0 AND recommended_weight <= 2",
    },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn("workflows", "recommended_weight");
  pgm.dropColumn("preview_batches", "listed");
};
