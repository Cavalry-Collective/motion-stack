// Adds the wizard "trigger" sub-step (trigger-word generation after the dataset
// is ready) to workflows.current_step's CHECK list.

exports.shorthands = undefined;

const WORKFLOW_STEPS = [
  "start",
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

const WORKFLOW_STEPS_BEFORE = WORKFLOW_STEPS.filter((step) => step !== "trigger");

const inList = (column, values) =>
  `${column} IN (${values.map((value) => `'${value}'`).join(", ")})`;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.dropConstraint("workflows", "workflows_current_step_check");
  pgm.addConstraint("workflows", "workflows_current_step_check", {
    check: inList("current_step", WORKFLOW_STEPS),
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  // Any workflow parked on the new step must move before the CHECK tightens.
  pgm.sql(`UPDATE workflows SET current_step = 'captions' WHERE current_step = 'trigger'`);
  pgm.dropConstraint("workflows", "workflows_current_step_check");
  pgm.addConstraint("workflows", "workflows_current_step_check", {
    check: inList("current_step", WORKFLOW_STEPS_BEFORE),
  });
};
