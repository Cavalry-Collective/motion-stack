exports.shorthands = undefined;

/**
 * The RunPod worker a job ran on (specs/010-redesign FR-028, research R11). RunPod's
 * worker list does not say what each worker is doing, so Settings → Workers joins its
 * workers to jobs on this. Null until RunPod has named the worker.
 */
exports.up = (pgm) => {
  pgm.addColumn("jobs", { worker_id: { type: "text" } });
};

exports.down = (pgm) => {
  pgm.dropColumn("jobs", "worker_id");
};
