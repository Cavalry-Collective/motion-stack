exports.shorthands = undefined;

/** New character LoRAs keep the reference photos' clothing unless the creator picks other clothing. */
exports.up = (pgm) => {
  pgm.alterColumn("workflows", "clothing_mode", { default: "keep" });
};

exports.down = (pgm) => {
  pgm.alterColumn("workflows", "clothing_mode", { default: "plain_fitted" });
};
