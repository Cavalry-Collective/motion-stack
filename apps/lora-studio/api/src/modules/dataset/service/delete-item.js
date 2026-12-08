import { notFound } from "../../../shared/utils/errors.js";

/** DELETE /items/:id — the row (and its version history) cascades in the database
 * (apps/lora-studio/db/migrations/*_create_workflow_core.cjs); the stored files behind each version are
 * best-effort cleaned up here since the storage port has no cascade of its own. */
export function makeDeleteItem({ datasetItemsRepo, itemVersionsRepo, storagePort }) {
  return async function deleteItem(itemId) {
    const item = await datasetItemsRepo.findById(itemId);
    if (!item) throw notFound("ITEM_NOT_FOUND", "That dataset item was not found.");

    const versions = await itemVersionsRepo.listByItem(itemId);
    await datasetItemsRepo.remove(itemId);
    const locators = versions.flatMap((version) => [version.pathname, version.thumbnailPathname].filter(Boolean));
    await Promise.all(locators.map((locator) => storagePort.remove(locator).catch(() => null)));
  };
}
