exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.dropConstraint("jobs", "jobs_type_check");
  pgm.addConstraint("jobs", "jobs_type_check", {
    check: "type IN ('dataset_item', 'dataset_batch', 'train', 'preview', 'publish', 'plan', 'caption')",
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint("jobs", "jobs_type_check");
  pgm.addConstraint("jobs", "jobs_type_check", {
    check: "type IN ('dataset_item', 'train', 'preview', 'publish', 'plan', 'caption')",
  });
};
