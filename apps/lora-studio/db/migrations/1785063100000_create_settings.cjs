// Migrations are CommonJS (stacks/vercel-csr/db.md "Migrations") — node-pg-migrate
// require()s them and the workspace is "type": "module".

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  // One trigger keeps updated_at honest for every table, so a repo that forgets the
  // column can't silently rot the audit trail (apps/lora-studio/db/CLAUDE.md "Schema conventions").
  pgm.createFunction(
    "set_updated_at",
    [],
    { returns: "trigger", language: "plpgsql", replace: true },
    `
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    `,
  );

  pgm.createTable("settings", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    // The settings row is a singleton (specs/002-wrapper-api/spec.md "Data model").
    // A unique CHECK-pinned boolean makes "exactly one row" a database invariant
    // instead of an application convention, and gives INSERT … ON CONFLICT a target.
    singleton: { type: "boolean", notNull: true, default: true },
    password_hash: { type: "text", notNull: true },
    tokens_encrypted: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    endpoints: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    defaults: { type: "jsonb", notNull: true, default: pgm.func("'{}'::jsonb") },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  pgm.addConstraint("settings", "settings_singleton_unique", { unique: ["singleton"] });
  pgm.addConstraint("settings", "settings_singleton_true", { check: "singleton" });

  pgm.createTrigger("settings", "settings_set_updated_at", {
    when: "BEFORE",
    operation: "UPDATE",
    level: "ROW",
    function: "set_updated_at",
  });
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.dropTable("settings");
  pgm.dropFunction("set_updated_at", []);
};
