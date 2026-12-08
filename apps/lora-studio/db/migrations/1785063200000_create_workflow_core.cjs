// The wizard's core: a workflow, its references, its plan, and the dataset items the
// plan expands into (specs/002-wrapper-api/spec.md "Data model").

exports.shorthands = undefined;

const WORKFLOW_TYPES = [
  "character",
  "clothing",
  "expression",
  "pose",
  "camera_angle",
  "object",
  "location",
];

// The addressable wizard sub-steps a workflow can be resumed at
// (specs/2026-07-26-lora-studio-master-plan.md "Wizard").
const WORKFLOW_STEPS = [
  "start",
  "source",
  "references",
  "plan",
  "review",
  "upload",
  "captions",
  "targets",
  "runs",
  "preview",
  "deliver",
];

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
  pgm.createTable("workflows", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    name: { type: "text", notNull: true },
    trigger_word: { type: "text" },
    type: { type: "text", notNull: true },
    // Null until the Source sub-step is answered.
    source_mode: { type: "text" },
    current_step: { type: "text", notNull: true, default: "start" },
    description: { type: "text" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("workflows", "workflows_type_check", {
    check: inList("type", WORKFLOW_TYPES),
  });
  pgm.addConstraint("workflows", "workflows_source_mode_check", {
    check: "source_mode IS NULL OR source_mode IN ('dataset_expand', 'upload_dataset')",
  });
  pgm.addConstraint("workflows", "workflows_current_step_check", {
    check: inList("current_step", WORKFLOW_STEPS),
  });
  // The workflows table lists most-recently-touched first.
  pgm.createIndex("workflows", [{ name: "updated_at", sort: "DESC" }]);
  touchTrigger(pgm, "workflows");

  // "references" is a reserved SQL keyword, so every statement touching it quotes the
  // identifier; the name is the spec's (specs/002-wrapper-api/spec.md "Data model").
  pgm.createTable("references", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    workflow_id: {
      type: "uuid",
      notNull: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    position: { type: "integer", notNull: true },
    pathname: { type: "text", notNull: true },
    label: { type: "text" },
    ...timestamps(pgm),
  });
  // Max 4 references per workflow is a product rule the database also holds.
  pgm.addConstraint("references", "references_position_check", {
    check: "position BETWEEN 1 AND 4",
  });
  pgm.addConstraint("references", "references_workflow_position_unique", {
    unique: ["workflow_id", "position"],
  });
  pgm.createIndex("references", "workflow_id");
  touchTrigger(pgm, "references");

  pgm.createTable("plans", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    // 1:1 with the workflow — the unique constraint is the relationship.
    workflow_id: {
      type: "uuid",
      notNull: true,
      unique: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    model: { type: "text" },
    axes: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
    image_count: { type: "integer", notNull: true, default: 30 },
    slots: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
    generated_at: { type: "timestamptz" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("plans", "plans_image_count_check", { check: "image_count > 0" });
  touchTrigger(pgm, "plans");

  pgm.createTable("dataset_items", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    workflow_id: {
      type: "uuid",
      notNull: true,
      references: "workflows",
      onDelete: "CASCADE",
    },
    slot_id: { type: "text" },
    label: { type: "text" },
    // Null for uploaded items — they are not the product of an edit instruction.
    instruction: { type: "text" },
    caption: { type: "text" },
    tags: { type: "jsonb", notNull: true, default: pgm.func("'[]'::jsonb") },
    source_reference_id: {
      type: "uuid",
      references: '"references"',
      onDelete: "SET NULL",
    },
    status: { type: "text", notNull: true, default: "pending" },
    error: { type: "text" },
    ...timestamps(pgm),
  });
  pgm.addConstraint("dataset_items", "dataset_items_status_check", {
    check: inList("status", ["pending", "generating", "generated", "failed"]),
  });
  pgm.createIndex("dataset_items", "workflow_id");
  pgm.createIndex("dataset_items", ["workflow_id", "status"]);
  touchTrigger(pgm, "dataset_items");

  pgm.createTable("item_versions", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    item_id: {
      type: "uuid",
      notNull: true,
      references: "dataset_items",
      onDelete: "CASCADE",
    },
    pathname: { type: "text", notNull: true },
    // Seeds exceed int4 on several samplers.
    seed: { type: "bigint" },
    params: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    ...timestamps(pgm),
  });
  pgm.createIndex("item_versions", "item_id");
  touchTrigger(pgm, "item_versions");

  // Added after item_versions exists: the two tables reference each other, and revert
  // is a move of this pointer rather than a delete of history.
  pgm.addColumns("dataset_items", {
    current_version_id: {
      type: "uuid",
      references: "item_versions",
      onDelete: "SET NULL",
    },
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropColumns("dataset_items", ["current_version_id"]);
  pgm.dropTable("item_versions");
  pgm.dropTable("dataset_items");
  pgm.dropTable("plans");
  pgm.dropTable("references");
  pgm.dropTable("workflows");
};
