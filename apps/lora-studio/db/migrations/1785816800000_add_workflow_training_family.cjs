// A workflow now records which training family it is for, chosen at the Start step.
// Captioning reads it (SDXL learns from tags, Flux from prose), so it has to be known
// long before Targets, which is where the family used to be decided.
//
// Nullable on purpose. `apps/lora-studio/db/CLAUDE.md` requires expand → migrate → contract for NOT NULL
// on a populated table, and separates schema from backfill: this migration only adds the
// shape. `apps/lora-studio/db/backfills/backfill-workflow-family.js` fills existing rows, and the app
// refuses to leave the Start step without a family — so new rows are never null in
// practice while old ones stay readable.

exports.shorthands = undefined;

const FAMILIES = ["sdxl", "flux"];

const inList = (column, values) =>
  `${column} IN (${values.map((value) => `'${value}'`).join(", ")})`;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("workflows", { family: { type: "text" } });
  pgm.addConstraint("workflows", "workflows_family_check", {
    check: `family IS NULL OR ${inList("family", FAMILIES)}`,
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropConstraint("workflows", "workflows_family_check");
  pgm.dropColumn("workflows", "family");
};
