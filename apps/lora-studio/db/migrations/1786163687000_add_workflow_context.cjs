// The context-informed axis suggestion feature (specs/2026-08-08-context-informed-axis-
// suggestion.md): an optional script/storyboard/scene the user pastes on Start, used to
// suggest which coverage axes matter and pre-fill their values. Kept separate from the
// existing `description` column — that one is a short human label with its own
// (currently unused) purpose; `context` is model-facing narrative input, and
// overloading one column for both would make either use wrong.

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("workflows", {
    context: { type: "text" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("workflows", ["context"]);
};
