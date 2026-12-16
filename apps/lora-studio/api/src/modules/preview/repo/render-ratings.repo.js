const toRating = (row) => ({
  pathname: row.pathname,
  rating: row.rating,
  reason: row.reason,
  feedback: row.feedback,
});

/** The creator's thumbs and notes on single renders, keyed by batch and pathname. */
export function makeRenderRatingsRepo({ pool }) {
  return {
    /** Ratings for these batches, grouped by batch id. */
    async listByBatches(batchIds, client = pool) {
      if (batchIds.length === 0) return new Map();
      const { rows } = await client.query(
        `SELECT batch_id, pathname, rating, reason, feedback FROM render_ratings WHERE batch_id = ANY($1::uuid[]) ORDER BY created_at`,
        [batchIds],
      );
      const byBatch = new Map();
      for (const row of rows) {
        if (!byBatch.has(row.batch_id)) byBatch.set(row.batch_id, []);
        byBatch.get(row.batch_id).push(toRating(row));
      }
      return byBatch;
    },

    /** Writes every field as given; a rating with none of them is removed instead. */
    async set({ batchId, pathname, rating, reason = null, feedback }, client = pool) {
      if (rating === null && reason === null && feedback === null) {
        await this.remove(batchId, pathname, client);
        return { pathname, rating: null, reason: null, feedback: null };
      }
      const { rows } = await client.query(
        `INSERT INTO render_ratings (batch_id, pathname, rating, reason, feedback)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (batch_id, pathname) DO UPDATE
           SET rating = EXCLUDED.rating, reason = EXCLUDED.reason, feedback = EXCLUDED.feedback
         RETURNING pathname, rating, reason, feedback`,
        [batchId, pathname, rating, reason, feedback],
      );
      return toRating(rows[0]);
    },

    async remove(batchId, pathname, client = pool) {
      await client.query(`DELETE FROM render_ratings WHERE batch_id = $1 AND pathname = $2`, [batchId, pathname]);
    },
  };
}
