exports.shorthands = undefined;

/**
 * The base-checkpoint catalogue moves from code into the database, so each instance
 * manages its own through Settings → Checkpoints (specs/014-checkpoint-catalogue).
 *
 * Additive only: the release before this one reads its catalogue from code and never
 * touches this table, so it is safe to apply while that release still runs.
 *
 * - `id` is the slug a training target stores in `training_targets.checkpoint_id`. The
 *   seeded ids match the old in-code catalogue, so existing targets still resolve.
 * - A checkpoint is fetched either from Hugging Face (`hf_repo`) or from a direct
 *   download (`download_url`), never both and never neither.
 * - `is_base` marks what a new target of that family starts from: at most one per family.
 * - The family list is copied from the app's `CHECKPOINT_FAMILIES`. It is a snapshot, so
 *   `tests/migrations.test.js` checks every family the app offers can be stored.
 */
const SEED_CHECKPOINTS = [
  {
    id: "sdxl-1.0",
    display: "SDXL 1.0 base",
    family: "sdxl",
    hf_repo: "stabilityai/stable-diffusion-xl-base-1.0",
    page_url: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0",
    note: null,
  },
  {
    id: "flux-1-dev",
    display: "FLUX.1 dev",
    family: "flux",
    hf_repo: "black-forest-labs/FLUX.1-dev",
    page_url: "https://huggingface.co/black-forest-labs/FLUX.1-dev",
    note: "Gated on Hugging Face. The worker's HF token must have accepted the licence.",
  },
  {
    id: "flux-1-krea-dev",
    display: "FLUX.1 Krea dev",
    family: "krea",
    hf_repo: "black-forest-labs/FLUX.1-Krea-dev",
    page_url: "https://huggingface.co/black-forest-labs/FLUX.1-Krea-dev",
    note: "Gated on Hugging Face. The worker's HF token must have accepted the licence.",
  },
];

exports.up = (pgm) => {
  pgm.createTable("checkpoints", {
    id: { type: "text", primaryKey: true },
    display: { type: "text", notNull: true },
    family: { type: "text", notNull: true },
    hf_repo: { type: "text" },
    download_url: { type: "text" },
    page_url: { type: "text" },
    note: { type: "text" },
    is_base: { type: "boolean", notNull: true, default: false },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("checkpoints", "checkpoints_family_check", {
    check: "family IN ('sdxl', 'flux', 'krea')",
  });
  pgm.addConstraint("checkpoints", "checkpoints_source_check", {
    check: "(hf_repo IS NULL) <> (download_url IS NULL)",
  });
  pgm.createIndex("checkpoints", "family", {
    name: "checkpoints_one_base_per_family",
    unique: true,
    where: "is_base",
  });
  pgm.createTrigger("checkpoints", "checkpoints_set_updated_at", {
    when: "BEFORE",
    operation: "UPDATE",
    level: "ROW",
    function: "set_updated_at",
  });

  for (const checkpoint of SEED_CHECKPOINTS) {
    const values = [
      checkpoint.id,
      checkpoint.display,
      checkpoint.family,
      checkpoint.hf_repo,
      checkpoint.page_url,
      checkpoint.note,
    ].map(sqlLiteral);
    pgm.sql(
      `INSERT INTO checkpoints (id, display, family, hf_repo, page_url, note, is_base)
       VALUES (${values.join(", ")}, true)`,
    );
  }
};

/** @param {string | null} value */
function sqlLiteral(value) {
  return value === null ? "NULL" : `'${value.replace(/'/g, "''")}'`;
}

exports.down = (pgm) => {
  pgm.dropTable("checkpoints");
};

exports.SEED_CHECKPOINTS = SEED_CHECKPOINTS;
