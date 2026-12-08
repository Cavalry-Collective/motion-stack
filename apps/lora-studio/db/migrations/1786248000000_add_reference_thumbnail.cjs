// The References grid loaded the full stored upload — up to a 2048 px long edge — into a
// box at most 256 px tall, so four references pulled several megabytes to paint four small
// tiles. A reference now gets the same grid-sized derivative a dataset item version
// already has (apps/lora-studio/api/src/shared/utils/thumbnail.js), stored beside it and recorded
// here. Nullable: every reference uploaded before this has none, and the resize is best
// effort, so callers fall back to `pathname`.
//
// "references" is a reserved SQL keyword. node-pg-migrate quotes the identifiers it is
// given, so the plain name is right here — it is the repo's hand-written SQL that has to
// quote it (apps/lora-studio/api/src/modules/workflows/repo/references.repo.js).

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("references", {
    thumbnail_pathname: { type: "text" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("references", ["thumbnail_pathname"]);
};
