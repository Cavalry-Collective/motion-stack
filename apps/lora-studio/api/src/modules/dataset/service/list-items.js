import { notFound } from "../../../shared/utils/errors.js";
import { paginate } from "../../../shared/utils/pagination.js";

async function withCurrentVersionUrl(item, { itemVersionsRepo, storagePort }) {
  if (!item.currentVersionId) return { ...item, url: null, thumbnailUrl: null, fidelity: null };
  const version = await itemVersionsRepo.findById(item.currentVersionId);
  return {
    ...item,
    url: version ? storagePort.url(version.pathname) : null,
    // Null until the best-effort resize lands, or forever on a resize failure — Review's
    // grid falls back to `url` either way (../service/generate-item-thumbnail.js).
    thumbnailUrl: version?.thumbnailPathname ? storagePort.url(version.thumbnailPathname) : null,
    // The gate's verdict for the version the tile shows, so Review can badge drift
    // (../domain/fidelity.js; null where the gate never ran).
    fidelity: version?.fidelity ?? null,
  };
}

export function makeListItems({
  workflowsRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  storagePort,
  reconcileWorkflowJobs,
}) {
  return async function listItems(workflowId, query) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    // Same safety net as listJobs: Review polls both; reconciling here means item
    // tiles flip off "generating" in the same response that would have shown them stuck.
    await reconcileWorkflowJobs(workflowId);

    const items = await datasetItemsRepo.listByWorkflow(workflowId, { status: query.status ?? null });
    const withUrls = await Promise.all(
      items.map((item) => withCurrentVersionUrl(item, { itemVersionsRepo, storagePort })),
    );
    return paginate(withUrls, query, { created_at: "createdAt", updated_at: "updatedAt" });
  };
}
