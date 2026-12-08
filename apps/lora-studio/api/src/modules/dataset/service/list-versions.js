import { notFound } from "../../../shared/utils/errors.js";
import { paginate } from "../../../shared/utils/pagination.js";

export function makeListVersions({ datasetItemsRepo, itemVersionsRepo, storagePort }) {
  return async function listVersions(itemId, query) {
    const item = await datasetItemsRepo.findById(itemId);
    if (!item) throw notFound("ITEM_NOT_FOUND", "That dataset item was not found.");

    const versions = await itemVersionsRepo.listByItem(itemId);
    const withUrls = versions.map((version) => ({
      ...version,
      url: storagePort.url(version.pathname),
      current: version.id === item.currentVersionId,
    }));
    return paginate(withUrls, query, { created_at: "createdAt" });
  };
}
