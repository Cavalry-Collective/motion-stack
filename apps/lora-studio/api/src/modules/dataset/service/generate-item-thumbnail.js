import {
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_FILENAME,
  resizeToThumbnail,
} from "../../../shared/utils/thumbnail.js";
import { buildPathname } from "../../storage/domain/storage-port.js";

/**
 * Downscales a freshly generated item version's image so Review's grid can load a small
 * file by default and reserve the full-resolution render for the opened drawer (vstack
 * review comment c4qtjsb: "it takes long time to load these images").
 *
 * Invoked by the RunPod webhook after the version is committed, alongside the fidelity
 * gate — best effort by design: a resize failure must never cost the delivered image,
 * only the fast preview of it (../repo/item-versions.repo.js `thumbnailPathname` stays
 * null and callers fall back to the full-resolution `pathname`).
 */
export function makeGenerateItemThumbnail({ datasetItemsRepo, itemVersionsRepo, storagePort }) {
  return async function generateItemThumbnail({ itemId, versionId }) {
    const item = await datasetItemsRepo.findById(itemId);
    if (!item) return null;
    const version = await itemVersionsRepo.findById(versionId);
    if (!version) return null;

    const image = await storagePort.read(version.pathname);
    if (!image) return null;

    const resized = await resizeToThumbnail(image.buffer);
    if (!resized) return null;

    const pathname = buildPathname({
      workflowId: item.workflowId,
      kind: "items",
      filename: THUMBNAIL_FILENAME,
    });
    const stored = await storagePort.put({
      pathname,
      buffer: resized,
      contentType: THUMBNAIL_CONTENT_TYPE,
    });
    return itemVersionsRepo.setThumbnail(versionId, stored.locator);
  };
}
