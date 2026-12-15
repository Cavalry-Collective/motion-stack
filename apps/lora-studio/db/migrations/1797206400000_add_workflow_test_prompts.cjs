exports.shorthands = undefined;

/**
 * The prompts the post-training test renders, as the creator listed them on Train: one to
 * four, each rendered at three weights. Null means the defaults, the first caption (or the
 * older single `test_prompt`) and one prompt in a setting the dataset never showed.
 *
 * Additive only: the release before this one never reads it. `test_prompt` stays until a
 * later release stops reading it.
 */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.addColumn("workflows", {
    test_prompts: { type: "text[]", check: "array_length(test_prompts, 1) BETWEEN 1 AND 4" },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumn("workflows", "test_prompts");
};
