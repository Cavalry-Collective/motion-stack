exports.shorthands = undefined;

/**
 * Why the creator gave a render a thumbs-down, as one of a fixed set of reasons. The
 * Review verdict reads the reasons with the pattern of thumbs across weights to propose
 * one next step. Null means no reason was given; a note may still say why.
 *
 * Additive only: the release before this one never reads it.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("render_ratings", {
    reason: { type: "text", check: "reason IN ('likeness', 'rigid', 'quality', 'prompt', 'leak')" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumn("render_ratings", "reason");
};
