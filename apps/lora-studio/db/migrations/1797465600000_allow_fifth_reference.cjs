exports.shorthands = undefined;

/**
 * Lets a LoRA hold five reference photos instead of four. Subject now asks for three to
 * five photos, including a profile and a back view, because real views train better
 * likeness than views the editor has to invent.
 *
 * Additive only: the release before this one never writes position 5.
 *
 * Down restores the 1–4 rule as NOT VALID. Postgres then refuses a new fifth photo but
 * keeps any fifth photo already stored, so reverting never deletes a creator's upload.
 */

const CONSTRAINT = "references_position_check";

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.dropConstraint("references", CONSTRAINT);
  pgm.addConstraint("references", CONSTRAINT, { check: "position BETWEEN 1 AND 5" });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropConstraint("references", CONSTRAINT);
  pgm.sql(`ALTER TABLE "references" ADD CONSTRAINT ${CONSTRAINT} CHECK (position BETWEEN 1 AND 4) NOT VALID`);
};
