import { badRequest, notFound } from "../../../shared/utils/errors.js";
import { assertBatchSettled, ownedRenderFiles, rendersWithout } from "../domain/preview-batch.js";

async function lockBatchOnWorkflow({ workflowsRepo, previewBatchesRepo }, workflowId, batchId, client) {
  const workflow = await workflowsRepo.findById(workflowId, client);
  if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

  const batch = await previewBatchesRepo.findByIdForUpdate(batchId, client);
  if (!batch || batch.workflowId !== workflowId) {
    throw notFound("PREVIEW_BATCH_NOT_FOUND", "Those renders are not on this workflow.");
  }
  return batch;
}

// The storage port has no cascade, and the row is already gone when this runs, so a
// file that will not delete is left behind rather than failing a delete that happened
// (the same trade as modules/dataset/service/delete-item.js).
function removeFiles(storagePort, pathnames) {
  return Promise.all(pathnames.map((pathname) => storagePort.remove(pathname).catch(() => null)));
}

/** DELETE /workflows/:id/previews/:batchId — the whole batch, once its job has finished. */
export function makeDeletePreviewBatch({ workflowsRepo, previewBatchesRepo, storagePort, withTransaction }) {
  return async function deletePreviewBatch(workflowId, batchId) {
    const files = await withTransaction(async (client) => {
      const batch = await lockBatchOnWorkflow({ workflowsRepo, previewBatchesRepo }, workflowId, batchId, client);
      assertBatchSettled(batch);
      await previewBatchesRepo.remove(batch.id, client);
      return ownedRenderFiles(batch);
    });
    await removeFiles(storagePort, files);
  };
}

/**
 * DELETE /workflows/:id/previews/:batchId/renders?pathname= — one finished render. The
 * batch goes with its last render, so the Test grid never keeps an empty batch.
 */
export function makeDeletePreviewRender({ workflowsRepo, previewBatchesRepo, renderRatingsRepo, storagePort, withTransaction }) {
  return async function deletePreviewRender(workflowId, batchId, { pathname }) {
    const files = await withTransaction(async (client) => {
      const batch = await lockBatchOnWorkflow({ workflowsRepo, previewBatchesRepo }, workflowId, batchId, client);
      assertBatchSettled(batch);
      const { removed, remaining } = rendersWithout(batch, pathname);

      if (remaining.length === 0) await previewBatchesRepo.remove(batch.id, client);
      else {
        await renderRatingsRepo.remove(batch.id, pathname, client);
        await previewBatchesRepo.update(batch.id, { results: { ...batch.results, renders: remaining } }, client);
        if (batch.listed.includes(pathname)) {
          await previewBatchesRepo.setListed(batch.id, batch.listed.filter((listed) => listed !== pathname), client);
        }
      }
      return ownedRenderFiles(batch, [removed]);
    });
    await removeFiles(storagePort, files);
  };
}

/**
 * PUT /workflows/:id/previews/:batchId/listed — which of a finished batch's renders go on
 * the listing. The list replaces the one stored.
 */
export function makeSetListedRenders({ workflowsRepo, previewBatchesRepo, withTransaction }) {
  return async function setListedRenders(workflowId, batchId, { pathnames }) {
    return withTransaction(async (client) => {
      const batch = await lockBatchOnWorkflow({ workflowsRepo, previewBatchesRepo }, workflowId, batchId, client);
      assertBatchSettled(batch);
      const rendered = new Set((batch.results?.renders ?? []).map((render) => render.pathname));
      const unknown = pathnames.find((pathname) => !rendered.has(pathname));
      if (unknown) throw badRequest("RENDER_NOT_IN_BATCH", "That image is not in this batch.");
      return previewBatchesRepo.setListed(batch.id, [...new Set(pathnames)], client);
    });
  };
}

/**
 * PUT /workflows/:id/previews/:batchId/ratings — the creator's verdict on one finished
 * render. It is a record for the next retrain; it changes no setting by itself.
 */
export function makeRateRender({ workflowsRepo, previewBatchesRepo, renderRatingsRepo, withTransaction }) {
  return async function rateRender(workflowId, batchId, { pathname, rating, reason = null, feedback }) {
    return withTransaction(async (client) => {
      const batch = await lockBatchOnWorkflow({ workflowsRepo, previewBatchesRepo }, workflowId, batchId, client);
      assertBatchSettled(batch);
      if (!(batch.results?.renders ?? []).some((render) => render.pathname === pathname)) {
        throw badRequest("RENDER_NOT_IN_BATCH", "That image is not in this batch.");
      }
      return renderRatingsRepo.set({ batchId: batch.id, pathname, rating, reason, feedback }, client);
    });
  };
}
