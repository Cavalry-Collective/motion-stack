import sharp from "sharp";

import { badRequest, notFound } from "../../../shared/utils/errors.js";
import {
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_FILENAME,
  resizeToThumbnail,
} from "../../../shared/utils/thumbnail.js";
import { buildPathname } from "../../storage/domain/storage-port.js";
import {
  ALLOWED_UPLOAD_CONTENT_TYPES,
  MAX_STORED_DIMENSION,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MEGABYTES,
} from "../domain/uploads.js";

const ALLOWED_CONTENT_TYPES = new Set(ALLOWED_UPLOAD_CONTENT_TYPES);

/** sharp's format name for each content type this route accepts. */
const SHARP_FORMAT = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
};

/**
 * Shrinks an image whose longest side is above what any step of the pipeline reads, and
 * hands back the original bytes untouched when it is already within reach — re-encoding
 * a file that needs no resize would only cost it quality. The format is preserved, so the
 * stored object still matches the content type recorded beside it.
 *
 * Bytes sharp cannot read are stored as they arrived: the resize is an optimisation, and
 * failing an upload the app has always accepted would be a different change from the one
 * this function exists to make.
 */
async function downscaleForTraining({ buffer, contentType }) {
  try {
    const { width, height } = await sharp(buffer).metadata();
    if (Math.max(width ?? 0, height ?? 0) <= MAX_STORED_DIMENSION) return buffer;

    return await sharp(buffer)
      .resize({
        width: MAX_STORED_DIMENSION,
        height: MAX_STORED_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toFormat(SHARP_FORMAT[contentType])
      .toBuffer();
  } catch {
    return buffer;
  }
}

/**
 * POST /workflows/:id/uploads — Upload-mode's dataset source: each file becomes an item
 * with status "generated" and an empty caption (the Captions sub-step fills it in),
 * plus its own single version so it fits the same version-history shape expand mode
 * uses (specs/002-wrapper-api/spec.md "chunk B scope"). The 10–200 count rule is
 * enforced at train time, not here, per spec.
 *
 * `truncated` is set by the controller when the multipart edge stopped reading a file at
 * MAX_UPLOAD_BYTES — the buffer is then a prefix of the real file, not a small image, so
 * it is rejected on the same rule as a file that arrived whole and oversized.
 */
export function makeUploadItems({ workflowsRepo, datasetItemsRepo, itemVersionsRepo, storagePort }) {
  return async function uploadItems(workflowId, files) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    if (files.length === 0) {
      throw badRequest("UPLOAD_FILES_REQUIRED", "Attach at least one image file.");
    }

    const created = [];
    for (const file of files) {
      if (!ALLOWED_CONTENT_TYPES.has(file.contentType)) {
        throw badRequest("UPLOAD_INVALID_TYPE", `${file.filename} is not a PNG, JPEG, or WebP image.`);
      }

      if (file.truncated || file.buffer.length > MAX_UPLOAD_BYTES) {
        throw badRequest(
          "UPLOAD_FILE_TOO_LARGE",
          `${file.filename} is larger than the ${MAX_UPLOAD_MEGABYTES} MB limit. Resize or re-export it and try again.`,
        );
      }

      const buffer = await downscaleForTraining(file);

      const pathname = buildPathname({ workflowId, kind: "uploads", filename: file.filename });
      const stored = await storagePort.put({ pathname, buffer, contentType: file.contentType });

      const item = await datasetItemsRepo.insert({
        workflowId,
        label: file.filename,
        status: "generated",
      });
      const version = await itemVersionsRepo.insert({ itemId: item.id, pathname: stored.locator });
      const withVersion = await datasetItemsRepo.update(item.id, { currentVersionId: version.id });

      // The same grid-sized derivative a generated version gets, so Captions and Review
      // load small files whichever way the dataset was sourced (../service/
      // generate-item-thumbnail.js). Best effort on the same terms: a resize that fails
      // leaves thumbnail_pathname null and every caller falls back to the stored image,
      // which is a slower tile, not a lost upload.
      const resized = await resizeToThumbnail(buffer);
      const thumbnail = resized
        ? await storagePort.put({
            pathname: buildPathname({ workflowId, kind: "uploads", filename: THUMBNAIL_FILENAME }),
            buffer: resized,
            contentType: THUMBNAIL_CONTENT_TYPE,
          })
        : null;
      if (thumbnail) await itemVersionsRepo.setThumbnail(version.id, thumbnail.locator);
      const thumbnailLocator = thumbnail?.locator ?? null;

      created.push({
        ...withVersion,
        url: storagePort.url(stored.locator),
        thumbnailUrl: thumbnailLocator ? storagePort.url(thumbnailLocator) : null,
      });
    }

    return created;
  };
}
