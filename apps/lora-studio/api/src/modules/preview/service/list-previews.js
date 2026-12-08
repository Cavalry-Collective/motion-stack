import { notFound } from "../../../shared/utils/errors.js";
import { paginate } from "../../../shared/utils/pagination.js";

/**
 * GET /workflows/:id/previews — newest batch first, each render carrying a loadable URL
 * so the Preview grid needs no second call per image.
 */
export function makeListPreviews({ workflowsRepo, previewBatchesRepo, storagePort }) {
  return async function listPreviews(workflowId, { target_id: targetId, ...query }) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const batches = await previewBatchesRepo.listByWorkflow(workflowId);
    const filtered = targetId ? batches.filter((batch) => batch.targetId === targetId) : batches;

    const withUrls = filtered.map((batch) => ({
      ...batch,
      results: batch.results?.renders
        ? {
            ...batch.results,
            renders: batch.results.renders.map((render) => ({
              ...render,
              url: storagePort.url(render.pathname),
            })),
          }
        : batch.results,
    }));

    return paginate(withUrls, query, { createdAt: "createdAt" });
  };
}
