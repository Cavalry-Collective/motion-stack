exports.shorthands = undefined;

/**
 * Adds `angle` to the reasons a thumbs-down can carry: the render fails at an angle or
 * framing the dataset never showed. A retrain cannot fix that, so Train sends the creator
 * to Dataset instead of proposing new training parameters.
 *
 * Additive only: the release before this one never writes `angle`.
 *
 * Down clears `angle` back to no reason before it restores the narrower list, since the
 * old CHECK would refuse those rows. The rating and its note stay.
 */

const CONSTRAINT = "render_ratings_reason_check";

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.dropConstraint("render_ratings", CONSTRAINT);
  pgm.addConstraint("render_ratings", CONSTRAINT, {
    check: "reason IN ('likeness', 'rigid', 'quality', 'prompt', 'leak', 'angle')",
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.sql(`UPDATE render_ratings SET reason = NULL WHERE reason = 'angle'`);
  pgm.dropConstraint("render_ratings", CONSTRAINT);
  pgm.addConstraint("render_ratings", CONSTRAINT, {
    check: "reason IN ('likeness', 'rigid', 'quality', 'prompt', 'leak')",
  });
};
