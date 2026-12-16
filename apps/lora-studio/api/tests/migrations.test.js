import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, test } from "node:test";

import pg from "pg";

import { RATING_REASONS } from "../src/modules/preview/domain/rating-reasons.js";

import { migrate, testEnv } from "./helpers/harness.js";

// The base up → down → up round-trip gate (apps/lora-studio/db/CLAUDE.md "Prove the down path"), run on
// a scratch database created just for this suite so no other worktree's schema is
// touched (stacks/vercel-csr/db.md conflict register).

const SCRATCH_DATABASE = "lora_studio_migration_roundtrip";
const MIGRATIONS_DIR = new URL("../../db/migrations/", import.meta.url);

const env = testEnv();
const adminUrl = new URL(env.DATABASE_URL);
adminUrl.pathname = "/postgres";
const scratchUrl = new URL(env.DATABASE_URL);
scratchUrl.pathname = `/${SCRATCH_DATABASE}`;

async function onAdmin(work) {
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function tablesIn(databaseUrl) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name <> 'pgmigrations'
        ORDER BY table_name`,
    );
    return rows.map((row) => row.table_name);
  } finally {
    await client.end();
  }
}

// CREATE DATABASE cannot run inside a transaction, so it is its own statement.
await onAdmin(async (client) => {
  await client.query(`DROP DATABASE IF EXISTS ${SCRATCH_DATABASE}`);
  await client.query(`CREATE DATABASE ${SCRATCH_DATABASE}`);
});

after(() => onAdmin((client) => client.query(`DROP DATABASE IF EXISTS ${SCRATCH_DATABASE}`)));

test("migrations apply, revert, and re-apply to the same schema", async () => {
  const url = scratchUrl.toString();

  const applied = await migrate(url, "up");
  assert.ok(applied.length >= 3, "expected every migration to run from zero");

  const afterUp = await tablesIn(url);
  assert.deepEqual(afterUp, [
    "checkpoints",
    "dataset_items",
    "item_versions",
    "jobs",
    "plans",
    "preview_batches",
    "publishes",
    "references",
    "render_ratings",
    "runs",
    "settings",
    "training_targets",
    "workflows",
  ]);

  const reverted = await migrate(url, "down", applied.length);
  assert.equal(reverted.length, applied.length, "every up ships a real down");
  assert.deepEqual(await tablesIn(url), [], "down leaves no tables behind");

  // The shared updated_at trigger function is part of the schema, so it must go too.
  const functions = new pg.Client({ connectionString: url });
  await functions.connect();
  try {
    const { rows } = await functions.query(
      `SELECT proname FROM pg_proc WHERE proname = 'set_updated_at'`,
    );
    assert.deepEqual(rows, [], "down drops the trigger function it created");
  } finally {
    await functions.end();
  }

  const reapplied = await migrate(url, "up");
  assert.equal(reapplied.length, applied.length);
  assert.deepEqual(await tablesIn(url), afterUp, "the round-trip lands on the same schema");
});

// The schema's family CHECKs and the app's family list are written in different places and
// have already drifted once: `training_targets.family` was widened to include krea while
// `workflows.family`, added by a later migration, kept its own frozen copy of sdxl/flux.
// Nothing compared them, so the Start step accepted a Krea workflow that Postgres then
// rejected — a 500 on a family the catalogue offers.
test("every family the app offers can actually be stored", async () => {
  const { FAMILIES } = await import("../src/modules/training/domain/training-params.js");
  const client = new pg.Client({ connectionString: scratchUrl.toString() });
  await client.connect();

  try {
    for (const family of FAMILIES) {
      const { rows } = await client.query(
        `INSERT INTO workflows (name, trigger_word, type, family)
         VALUES ($1, $2, 'character', $3) RETURNING id`,
        [`round-trip ${family}`, `rt${family}`, family],
      );
      // A target carries the family too, and its CHECK is a separate constraint written by
      // a different migration — so both have to be exercised, not just the one that broke.
      await client.query(
        `INSERT INTO training_targets (workflow_id, family, checkpoint_id)
         VALUES ($1, $2, $3)`,
        [rows[0].id, family, `${family}-checkpoint`],
      );
      // The checkpoint catalogue keeps its own copy of the list too.
      await client.query(
        `INSERT INTO checkpoints (id, display, family, hf_repo) VALUES ($1, $1, $2, 'example/repo')`,
        [`round-trip-${family}`, family],
      );
    }
  } finally {
    await client.end();
  }
});

/** True when the scratch database has this column. */
async function hasColumn(table, column) {
  const client = new pg.Client({ connectionString: scratchUrl.toString() });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
      [table, column],
    );
    return rows.length === 1;
  } finally {
    await client.end();
  }
}

/**
 * How many steps down reach back past `migration`: it and every migration after it.
 * Counting from the directory keeps each check right when a later migration lands.
 */
function stepsToRevert(migration) {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".cjs"))
    .sort()
    .filter((file) => file >= `${migration}.cjs`).length;
}

/** Up, down past `migration`, up again — asserting the column follows each step. */
async function assertColumnRoundTrip(migration, table, column) {
  const url = scratchUrl.toString();
  await migrate(url, "up");
  assert.equal(await hasColumn(table, column), true);
  await migrate(url, "down", stepsToRevert(migration));
  assert.equal(await hasColumn(table, column), false);
  await migrate(url, "up");
  assert.equal(await hasColumn(table, column), true);
}

test("a LoRA's planner instructions column comes and goes with its migration", () =>
  assertColumnRoundTrip("1792886400000_add_plan_planner_prompt", "plans", "planner_prompt"));

test("a job's worker id column comes and goes with its migration", () =>
  assertColumnRoundTrip("1792972800000_add_job_worker_id", "jobs", "worker_id"));

test("the version a target ships comes and goes with its migration", () =>
  assertColumnRoundTrip("1797120000000_add_target_shipped_run", "training_targets", "shipped_run_id"));

test("the post-training test's prompt list comes and goes with its migration", () =>
  assertColumnRoundTrip("1797206400000_add_workflow_test_prompts", "workflows", "test_prompts"));

test("a thumbs-down's reason stores every reason the app offers, and comes and goes with its migration", async () => {
  const url = scratchUrl.toString();
  await migrate(url, "up");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query(
      `INSERT INTO workflows (name, trigger_word, type, family) VALUES ('reasons', 'reasons1', 'character', 'sdxl') RETURNING id`,
    );
    const { rows: targets } = await client.query(
      `INSERT INTO training_targets (workflow_id, family, checkpoint_id) VALUES ($1, 'sdxl', 'sdxl-1.0') RETURNING id`,
      [rows[0].id],
    );
    const { rows: batches } = await client.query(
      `INSERT INTO preview_batches (workflow_id, target_id, request) VALUES ($1, $2, '{}'::jsonb) RETURNING id`,
      [rows[0].id, targets[0].id],
    );
    for (const reason of RATING_REASONS) {
      await client.query(`INSERT INTO render_ratings (batch_id, pathname, rating, reason) VALUES ($1, $2, -1, $3)`, [batches[0].id, reason, reason]);
    }
    await assert.rejects(client.query(`INSERT INTO render_ratings (batch_id, pathname, reason) VALUES ($1, 'x', 'other')`, [batches[0].id]));
  } finally {
    await client.end();
  }
  // Reverting the dataset-gap reason keeps the rating and clears only that reason.
  await migrate(url, "down", stepsToRevert("1797379200000_allow_dataset_gap_rating_reason"));
  const reverted = new pg.Client({ connectionString: url });
  await reverted.connect();
  try {
    const { rows } = await reverted.query(`SELECT rating, reason FROM render_ratings WHERE pathname = 'angle'`);
    assert.deepEqual(rows, [{ rating: -1, reason: null }]);
  } finally {
    await reverted.end();
  }
  await assertColumnRoundTrip("1797033600000_add_render_rating_reason", "render_ratings", "reason");
});

test("a LoRA's effort is copied from the size of its composed plan, and comes and goes with its migration", async () => {
  const migration = "1796947200000_add_effort_test_prompt_and_render_ratings";
  const url = scratchUrl.toString();
  await migrate(url, "up");
  await migrate(url, "down", stepsToRevert(migration));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query(
      `INSERT INTO workflows (name, trigger_word, type, family) VALUES ('effort', 'effort1', 'character', 'sdxl') RETURNING id`,
    );
    await client.query(`INSERT INTO plans (workflow_id, recipe) VALUES ($1, '{"focus": 50, "size": "low"}'::jsonb)`, [rows[0].id]);
    await migrate(url, "up");
    const { rows: after } = await client.query(`SELECT effort, test_prompt FROM workflows WHERE id = $1`, [rows[0].id]);
    assert.deepEqual(after[0], { effort: "low", test_prompt: null });
    assert.equal((await tablesIn(url)).includes("render_ratings"), true);
  } finally {
    await client.end();
  }
  await assertColumnRoundTrip(migration, "workflows", "effort");
});

test("saved recipes drop their fixed repeat count for the step budget, and the shipped checkpoint comes and goes", async () => {
  const migration = "1797292800000_budget_repeats_and_shipped_epoch";
  const url = scratchUrl.toString();
  await migrate(url, "up");
  await migrate(url, "down", stepsToRevert(migration));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const recipe = { epochs: 12, repeats: 6, lr: 0.0001 };
    await client.query(
      `INSERT INTO settings (singleton, defaults) VALUES (true, $1::jsonb)
       ON CONFLICT (singleton) DO UPDATE SET defaults = EXCLUDED.defaults`,
      [JSON.stringify({ training_params_sdxl: recipe, planner_prompt: "kept" })],
    );
    const defaults = async () => (await client.query(`SELECT defaults FROM settings`)).rows[0].defaults;
    await migrate(url, "up");
    assert.deepEqual(await defaults(), { training_params_sdxl: { epochs: 12, lr: 0.0001 }, planner_prompt: "kept" });
    await migrate(url, "down", stepsToRevert(migration));
    assert.deepEqual((await defaults()).training_params_sdxl, { epochs: 12, lr: 0.0001, repeats: 10 });
    await migrate(url, "up");
  } finally {
    await client.end();
  }
  await assertColumnRoundTrip(migration, "training_targets", "shipped_epoch");
});

test("a LoRA stores as many reference photos as Subject offers, and reverting keeps a fifth photo already stored", async () => {
  const { MAX_REFERENCES: photos } = await import("../src/modules/workflows/service/add-reference.js");
  const url = scratchUrl.toString();
  await migrate(url, "up");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const workflow = async (name) =>
    (await client.query(`INSERT INTO workflows (name, trigger_word, type, family) VALUES ($1, $1, 'character', 'sdxl') RETURNING id`, [name])).rows[0].id;
  const addPhoto = (workflowId, position) =>
    client.query(`INSERT INTO "references" (workflow_id, position, pathname) VALUES ($1, $2, $3)`, [workflowId, position, `ref-${position}.png`]);
  try {
    const full = await workflow("photos1");
    for (let position = 1; position <= photos; position += 1) await addPhoto(full, position);
    await assert.rejects(addPhoto(await workflow("photos2"), photos + 1));
    await migrate(url, "down", stepsToRevert("1797465600000_allow_fifth_reference"));
    const { rows } = await client.query(`SELECT count(*)::int AS count FROM "references" WHERE workflow_id = $1`, [full]);
    assert.equal(rows[0].count, photos);
    await assert.rejects(addPhoto(await workflow("photos3"), 5));
  } finally {
    await client.end();
  }
  await migrate(url, "up");
});
