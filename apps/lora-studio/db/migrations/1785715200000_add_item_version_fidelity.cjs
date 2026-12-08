// The dataset fidelity gate (apps/lora-studio/api/src/modules/dataset/domain/fidelity.js)
// scores every generated item version against its source reference — identity, skin
// texture, physique, style. The verdict is per *version* (a regenerate produces a new
// version with its own verdict), so it lives beside the version's params rather than on
// the item. Nullable: reuse/upload versions and pre-gate history have no verdict.

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumns("item_versions", {
    fidelity: { type: "jsonb" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("item_versions", ["fidelity"]);
};
