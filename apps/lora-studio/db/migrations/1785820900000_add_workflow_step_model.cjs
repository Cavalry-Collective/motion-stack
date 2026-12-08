// Adds the wizard "model" sub-step — choosing the training architecture, which follows
// Choose LoRA type and precedes every dataset step (specs/005-choose-training-family).

exports.shorthands = undefined;

const WORKFLOW_STEPS = [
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

const WORKFLOW_STEPS_BEFORE = WORKFLOW_STEPS.filter((step) => step !== "model");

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
  // Anything parked on the new step moves back to Start before the CHECK tightens.
  pgm.sql(`UPDATE workflows SET current_step = 'start' WHERE current_step = 'model'`);
  pgm.dropConstraint("workflows", "workflows_current_step_check");
  pgm.addConstraint("workflows", "workflows_current_step_check", {
    check: inList("current_step", WORKFLOW_STEPS_BEFORE),
  });
};
