// Training targets, their runs, preview batches, publishes, and the jobs table that
// backs every asynchronous surface (specs/002-wrapper-api/spec.md "Data model").

exports.shorthands = undefined;

const JOB_TYPES = ["dataset_item", "train", "preview", "publish", "plan", "caption"];
const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "terminated"];

const inList = (column, values) =>
  `${column} IN (${values.map((value) => `'${value}'`).join(", ")})`;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
const timestamps = (pgm) => ({
  created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
});

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
const touchTrigger = (pgm, table) =>
  pgm.createTrigger(table, `${table}_set_updated_at`, {
    when: "BEFORE",
    operation: "UPDATE",
    level: "ROW",
    function: "set_updated_at",
  });

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.createTable("training_targets", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    workflow_id: {
      type: "uuid",
      notNull: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    // LoRAs are architecture-locked: the family decides which defaults and which
    // trainer the run uses (specs master plan "Domain model").
    family: { type: "text", notNull: true },
    checkpoint_id: { type: "text", notNull: true },
    checkpoint_display: { type: "text" },
    params: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    output_name: { type: "text" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("training_targets", "training_targets_family_check", {
    check: inList("family", ["sdxl", "flux"]),
  });
  pgm.createIndex("training_targets", "workflow_id");
  touchTrigger(pgm, "training_targets");

  pgm.createTable("jobs", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    type: { type: "text", notNull: true },
    workflow_id: {
      type: "uuid",
      notNull: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    // The owning item / run / batch / publish. Polymorphic by design, so no FK: the
    // job type names the table it points at.
    subject_id: { type: "uuid" },
    payload: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    runpod_request_id: { type: "text" },
    status: { type: "text", notNull: true, default: "queued" },
    progress: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    result: { type: "jsonb" },
    error: { type: "text" },
    // Per-job secrets gate the webhook and progress callbacks instead of the session.
    webhook_secret: { type: "text", notNull: true },
    progress_secret: { type: "text", notNull: true },
    ...timestamps(pgm),
  });
  pgm.addConstraint("jobs", "jobs_type_check", { check: inList("type", JOB_TYPES) });
  pgm.addConstraint("jobs", "jobs_status_check", {
    check: inList("status", JOB_STATUSES),
  });
  pgm.createIndex("jobs", "workflow_id");
  pgm.createIndex("jobs", "status");
  // The RunPod webhook arrives with the request id, not our job id.
  pgm.createIndex("jobs", "runpod_request_id", {
    where: "runpod_request_id IS NOT NULL",
  });
  touchTrigger(pgm, "jobs");

  pgm.createTable("runs", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    target_id: {
      type: "uuid",
      notNull: true,
      references: "training_targets",
      onDelete: "CASCADE",
    },
    run_number: { type: "integer", notNull: true },
    status: { type: "text", notNull: true, default: "queued" },
    progress: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    files: { type: "jsonb" },
    error: { type: "text" },
    job_id: { type: "uuid", references: "jobs", onDelete: "SET NULL" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("runs", "runs_status_check", { check: inList("status", JOB_STATUSES) });
  pgm.addConstraint("runs", "runs_target_run_number_unique", {
    unique: ["target_id", "run_number"],
  });
  pgm.createIndex("runs", "target_id");
  pgm.createIndex("runs", "job_id");
  touchTrigger(pgm, "runs");

  pgm.createTable("preview_batches", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    workflow_id: {
      type: "uuid",
      notNull: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    target_id: {
      type: "uuid",
      notNull: true,
      references: "training_targets",
      onDelete: "CASCADE",
    },
    request: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    results: { type: "jsonb" },
    status: { type: "text", notNull: true, default: "queued" },
    job_id: { type: "uuid", references: "jobs", onDelete: "SET NULL" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("preview_batches", "preview_batches_status_check", {
    check: inList("status", JOB_STATUSES),
  });
  pgm.createIndex("preview_batches", "workflow_id");
  pgm.createIndex("preview_batches", "target_id");
  touchTrigger(pgm, "preview_batches");

  pgm.createTable("publishes", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    workflow_id: {
      type: "uuid",
      notNull: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    destination: { type: "text", notNull: true },
    listing: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    status: { type: "text", notNull: true, default: "pending" },
    remote_url: { type: "text" },
    error: { type: "text" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("publishes", "publishes_destination_check", {
    check: inList("destination", ["civitai", "tensorart"]),
  });
  pgm.addConstraint("publishes", "publishes_status_check", {
    check: inList("status", ["pending", "succeeded", "failed"]),
  });
  pgm.createIndex("publishes", "workflow_id");
  touchTrigger(pgm, "publishes");
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropTable("publishes");
  pgm.dropTable("preview_batches");
  pgm.dropTable("runs");
  pgm.dropTable("jobs");
  pgm.dropTable("training_targets");
};
