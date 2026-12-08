exports.shorthands = undefined;

/**
 * A LoRA's own planner instructions, set from the Dataset
 * stage's Advanced panel. Null means the LoRA uses its family's default from Settings.
 */
exports.up = (pgm) => {
  pgm.addColumn("plans", { planner_prompt: { type: "text" } });
};

exports.down = (pgm) => {
  pgm.dropColumn("plans", "planner_prompt");
};
