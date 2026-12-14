// Rules for removing Test renders. Pure, no I/O (apps/lora-studio/api/CLAUDE.md "Domain").

import { conflict, notFound } from "../../../shared/utils/errors.js";

/** A batch in these states still has a GPU job writing to it. */
const RENDERING_STATUSES = ["queued", "running"];

/** @param {{ status: string }} batch */
export function assertBatchSettled(batch) {
  if (RENDERING_STATUSES.includes(batch.status)) {
    throw conflict(
      "PREVIEW_BATCH_RUNNING",
      "These renders are still in progress. Wait for them to finish, or stop the job first.",
    );
  }
}

/**
 * The batch's renders once `pathname` is taken out. A render is named by its stored
 * pathname because positions shift as renders are removed.
 *
 * @param {{ results: { renders?: { pathname: string }[] } | null }} batch
 * @param {string} pathname
 */
export function rendersWithout(batch, pathname) {
  const renders = batch.results?.renders ?? [];
  const removed = renders.find((render) => render.pathname === pathname);
  if (!removed) throw notFound("PREVIEW_RENDER_NOT_FOUND", "That render is not in this batch.");
  return { removed, remaining: renders.filter((render) => render !== removed) };
}

/**
 * The stored images a delete may remove. A training batch with no job of its own was
 * recorded from the trainer's closing samples, before the test moved to the preview
 * worker. It points at the run's own sample files, which Deliver still lists, so those
 * files stay.
 *
 * @param {{ jobId: string | null, request: { source?: string }, results: { renders?: { pathname: string }[] } | null }} batch
 * @param {{ pathname: string }[]} [renders] The renders being deleted; all of them by default.
 */
export function ownedRenderFiles(batch, renders = batch.results?.renders ?? []) {
  if (batch.request?.source === "training" && !batch.jobId) return [];
  return renders.map((render) => render.pathname);
}
