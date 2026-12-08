// Captions overwrite-protection (specs/002-wrapper-api/spec.md "chunk B scope" —
// "respects overwrite-protection (hand-edited captions skipped unless flag)") needs a
// durable marker distinct from the plan slots' own `hand_edited` (that one lives in
// plans.slots jsonb and only covers dataset-expand instructions). A manual
// PATCH /items/:id always sets this; a caption job always clears it back to false for
// the items it (re)writes.

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("dataset_items", {
    caption_edited: { type: "boolean", notNull: true, default: false },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("dataset_items", ["caption_edited"]);
};
