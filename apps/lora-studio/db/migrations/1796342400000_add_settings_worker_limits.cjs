exports.shorthands = undefined;

/**
 * The worker limit the owner intends for each RunPod pool (specs/011-reliable-generation).
 * RunPod lowers an idle endpoint's limit to 0 after 7 days; the app restores this value
 * before submitting. Keyed by pool kind; a missing kind uses the app's default.
 */
exports.up = (pgm) => {
  pgm.addColumn("settings", {
    worker_limits: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn("settings", "worker_limits");
};
