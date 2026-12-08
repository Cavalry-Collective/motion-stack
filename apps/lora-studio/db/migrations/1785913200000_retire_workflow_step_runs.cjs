// Retires the wizard "runs" sub-step. Training status now lives in the Targets table, so
// there is no Runs screen and no step for a workflow to park on.
//
// A workflow already on `runs` moves back to `targets`, which is the screen that renders
// its runs from now on. `down` cannot undo that move — `targets` and `runs` become the
// same value on the way up, so nothing records which rows were which. The down path
// restores the CHECK so the old code can write `runs` again; it deliberately leaves the
// rows where they are, and a workflow that was on `runs` simply shows Targets, one step
// earlier than it had reached.

exports.shorthands = undefined;

const WORKFLOW_STEPS_BEFORE = [
  "start",
  "model",
  "source",
  "references",
  "plan",
  "review",
  "upload",
  "captions",
  "trigger",
  "targets",
  "runs",
  "preview",
  "deliver",
];

const WORKFLOW_STEPS = WORKFLOW_STEPS_BEFORE.filter((step) => step !== "runs");

const inList = (column, values) =>
  `${column} IN (${values.map((value) => `'${value}'`).join(", ")})`;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`UPDATE workflows SET current_step = 'targets' WHERE current_step = 'runs'`);
  pgm.dropConstraint("workflows", "workflows_current_step_check");
  pgm.addConstraint("workflows", "workflows_current_step_check", {
    check: inList("current_step", WORKFLOW_STEPS),
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropConstraint("workflows", "workflows_current_step_check");
  pgm.addConstraint("workflows", "workflows_current_step_check", {
    check: inList("current_step", WORKFLOW_STEPS_BEFORE),
  });
};
