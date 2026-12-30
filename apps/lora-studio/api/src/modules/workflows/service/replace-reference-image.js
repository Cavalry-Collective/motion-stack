import { badGateway } from "../../../shared/utils/errors.js";
import {
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_FILENAME,
  resizeToThumbnail,
} from "../../../shared/utils/thumbnail.js";
import { buildPathname } from "../../storage/domain/storage-port.js";

/**
 * Points a reference at the photo a Qwen edit stored, and builds its grid thumbnail.
 * The previous locators are returned so the caller can delete them after the row
 * commits. A missing reference means the photo was removed while the edit ran: the
 * new file is dropped and there is nothing to swap.
 *
 * @param {{ referencesRepo, storagePort }} deps
 */
export function makePrepareReferenceReplacement({ referencesRepo, storagePort }) {
  return async function prepareReferenceReplacement(referenceId, pathname) {
    const reference = await referencesRepo.findById(referenceId);
    if (!reference) {
      await storagePort.remove(pathname).catch(() => null);
      return null;
    }

    const stored = await storagePort.read(pathname);
    if (!stored?.buffer?.length) {
      throw badGateway("REFERENCE_EDIT_MISSING", "The edited photo was not stored.");
    }

    // Same best effort as the upload: a thumbnail failure leaves the grid on the
    // full photo rather than failing an edit that already succeeded.
    const resized = await resizeToThumbnail(stored.buffer);
    const thumbnail = resized
      ? await storagePort.put({
          pathname: buildPathname({
            workflowId: reference.workflowId,
            kind: "references",
            filename: THUMBNAIL_FILENAME,
          }),
          buffer: resized,
          contentType: THUMBNAIL_CONTENT_TYPE,
        })
      : null;

    return {
      pathname,
      thumbnailPathname: thumbnail?.locator ?? null,
      previousPathname: reference.pathname,
      previousThumbnail: reference.thumbnailPathname,
    };
  };
}
