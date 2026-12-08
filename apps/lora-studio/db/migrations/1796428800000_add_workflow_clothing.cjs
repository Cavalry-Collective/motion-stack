exports.shorthands = undefined;

/**
 * What a character LoRA's training images wear (specs/012-clothing-choice). Plain fitted
 * clothing by default, so the dataset teaches the person and their build rather than
 * one outfit; `keep` keeps the reference photos' clothing, `custom` uses
 * `clothing_description`. Only character LoRAs read it.
 */
exports.up = (pgm) => {
  pgm.addColumns("workflows", {
    clothing_mode: {
      type: "text",
      notNull: true,
      default: "plain_fitted",
      check: "clothing_mode IN ('keep', 'plain_fitted', 'custom')",
    },
    clothing_description: { type: "text" },
  });
};

exports.down = (pgm) => {
  pgm.dropColumns("workflows", ["clothing_mode", "clothing_description"]);
};
