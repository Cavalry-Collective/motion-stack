import { notFound } from "../../../shared/utils/errors.js";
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
export function makeDeletePreviewRender({ workflowsRepo, previewBatchesRepo, storagePort, withTransaction }) {
  return async function deletePreviewRender(workflowId, batchId, { pathname }) {
    const files = await withTransaction(async (client) => {
      const batch = await lockBatchOnWorkflow({ workflowsRepo, previewBatchesRepo }, workflowId, batchId, client);
      assertBatchSettled(batch);
      const { removed, remaining } = rendersWithout(batch, pathname);

      if (remaining.length === 0) await previewBatchesRepo.remove(batch.id, client);
      else await previewBatchesRepo.update(batch.id, { results: { ...batch.results, renders: remaining } }, client);
      return ownedRenderFiles(batch, [removed]);
    });
    await removeFiles(storagePort, files);
  };
}
