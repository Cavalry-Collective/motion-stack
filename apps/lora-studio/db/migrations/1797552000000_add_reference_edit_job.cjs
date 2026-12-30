exports.shorthands = undefined;

// A reference photo can be edited with Qwen before the dataset is built. The job
// type is only a label the ledger accepts; the check is a snapshot of the list.
exports.up = (pgm) => {
  pgm.dropConstraint("jobs", "jobs_type_check");
  pgm.addConstraint("jobs", "jobs_type_check", {
    check:
      "type IN ('dataset_item', 'dataset_batch', 'train', 'preview', 'publish', 'plan', 'caption', 'reference_edit')",
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint("jobs", "jobs_type_check");
  pgm.addConstraint("jobs", "jobs_type_check", {
    check: "type IN ('dataset_item', 'dataset_batch', 'train', 'preview', 'publish', 'plan', 'caption')",
  });
};
