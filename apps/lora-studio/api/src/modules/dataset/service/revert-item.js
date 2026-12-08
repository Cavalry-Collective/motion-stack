import { badRequest, notFound } from "../../../shared/utils/errors.js";

/** POST /items/:id/revert {version_id} — revert only moves the current-version
 * pointer; history is never deleted (specs/2026-07-26-lora-studio-master-plan.md
 * "dataset_item"). */
export function makeRevertItem({ datasetItemsRepo, itemVersionsRepo }) {
  return async function revertItem(itemId, versionId) {
    const item = await datasetItemsRepo.findById(itemId);
    if (!item) throw notFound("ITEM_NOT_FOUND", "That dataset item was not found.");

    const version = await itemVersionsRepo.findById(versionId);
    if (!version || version.itemId !== itemId) {
      throw badRequest("VERSION_NOT_FOUND", "That version does not belong to this item.");
    }

    return datasetItemsRepo.update(itemId, { currentVersionId: version.id, clearAutoCaption: true });
  };
}
