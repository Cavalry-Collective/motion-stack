exports.shorthands = undefined;

/**
 * A character plan composed by recipe (specs/009-plan-composition) records the one
 * setting the operator moved: the Focus position. Null means the plan was built from
 * axes, which every other workflow type still is. The composed slots themselves live in
 * the existing `slots` jsonb, so no slot table changes.
 */
exports.up = (pgm) => {
  pgm.addColumn("plans", { recipe: { type: "jsonb" } });
};

exports.down = (pgm) => {
  pgm.dropColumn("plans", "recipe");
};
