// Widen `workflows.family` to accept 'krea', matching `training_targets.family`.
//
// The two constraints were written by different migrations and drifted.
// `1785063600000_add_training_family_krea` widened targets to sdxl/flux/krea;
// `1785816800000_add_workflow_training_family` added the workflow column later and froze
// its own copy of the list at sdxl/flux. Nothing compared them.
//
// Spec 008 makes that drift a live 500: the Start-step DTO validates `family` against
// `FAMILIES` from `training/domain/training-params.js`, which now reads sdxl/flux/krea, so
// the API accepts a Krea workflow and Postgres then rejects the insert. An operator cannot
// start a Krea workflow at all — and family is a Start-step decision, so no Krea target or
// preview can exist downstream of it either.
//
// Additive: widening a CHECK never rejects a row the old one allowed, so this runs safely
// before the code that depends on it (root `CLAUDE.md`, deployment note).

exports.shorthands = undefined;

const inList = (column, values) =>
  `${column} IN (${values.map((value) => `'${value}'`).join(", ")})`;

const WIDENED = ["sdxl", "flux", "krea"];
const PREVIOUS = ["sdxl", "flux"];

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.dropConstraint("workflows", "workflows_family_check");
  pgm.addConstraint("workflows", "workflows_family_check", {
    check: `family IS NULL OR ${inList("family", WIDENED)}`,
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  // Narrowing rejects rows the widened check allowed, so they have to go first. The
  // sibling targets migration deletes them; a workflow carries the operator's whole run,
  // so this clears the family instead — NULL is valid under both checks, and the column
  // is nullable by design for exactly this reason (see 1785816800000). The workflow
  // survives the rollback and the app re-asks for a family at the Start step.
  pgm.sql(`UPDATE workflows SET family = NULL WHERE family = 'krea'`);
  pgm.dropConstraint("workflows", "workflows_family_check");
  pgm.addConstraint("workflows", "workflows_family_check", {
    check: `family IS NULL OR ${inList("family", PREVIOUS)}`,
  });
};
