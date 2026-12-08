/** @type {import("node-pg-migrate").MigrationBuilder} */
exports.up = (pgm) => {
  pgm.dropConstraint("training_targets", "training_targets_family_check");
  pgm.addConstraint("training_targets", "training_targets_family_check", {
    check: "family IN ('sdxl', 'flux', 'krea')",
  });
};

/** @type {import("node-pg-migrate").MigrationBuilder} */
exports.down = (pgm) => {
  // Rows with family=krea must be cleared before narrowing the check again.
  pgm.sql(`DELETE FROM training_targets WHERE family = 'krea'`);
  pgm.dropConstraint("training_targets", "training_targets_family_check");
  pgm.addConstraint("training_targets", "training_targets_family_check", {
    check: "family IN ('sdxl', 'flux')",
  });
};
