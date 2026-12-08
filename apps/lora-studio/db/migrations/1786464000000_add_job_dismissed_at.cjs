exports.shorthands = undefined;

/**
 * A failed job stays in the topbar's jobs menu until an operator deals with it, so the
 * menu needs to know which failures have been dealt with. Null means "still listed".
 */
exports.up = (pgm) => {
  pgm.addColumn("jobs", { dismissed_at: { type: "timestamptz" } });
  // The topbar asks for undismissed failures on every poll; every other job is already
  // covered by the status index.
  pgm.createIndex("jobs", "status", {
    name: "jobs_undismissed_failures_idx",
    where: "status = 'failed' AND dismissed_at IS NULL",
  });
};

exports.down = (pgm) => {
  pgm.dropIndex("jobs", "status", { name: "jobs_undismissed_failures_idx" });
  pgm.dropColumn("jobs", "dismissed_at");
};
