import pg from "pg";

// One pg.Pool per process, created at boot and handed to repos through the container
// (stacks/vercel-csr/db.md "Repository binding") — a repo never constructs its own client.

/**
 * @param {{ env: { DATABASE_URL: string, DB_POOL_MAX: number } }} deps
 * @returns {pg.Pool}
 */
export function createPool({ env }) {
  return new pg.Pool({ connectionString: env.DATABASE_URL, max: env.DB_POOL_MAX });
}

/**
 * One transaction per use case (apps/lora-studio/api/CLAUDE.md "Service"). Repos take an
 * optional client so several writes share this one.
 *
 * @param {{ pool: pg.Pool }} deps
 */
export function makeWithTransaction({ pool }) {
  return async function withTransaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
}
