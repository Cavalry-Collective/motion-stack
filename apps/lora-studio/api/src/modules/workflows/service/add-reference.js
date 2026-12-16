import { badRequest, notFound } from "../../../shared/utils/errors.js";
import {
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_FILENAME,
  resizeToThumbnail,
} from "../../../shared/utils/thumbnail.js";
import { buildPathname } from "../../storage/domain/storage-port.js";

/**
 * Subject asks a character for 3 to 5 photos, including a profile and a back view. The
 * database's references_position_check holds the same ceiling.
 */
export const MAX_REFERENCES = 5;
const ALLOWED_CONTENT_TYPES = new Set(["image/png", "image/jpeg"]);
const MAX_BYTES = 20 * 1024 * 1024;

/**
 * @param {{ workflowsRepo, referencesRepo, storagePort }} deps
 */
export function makeAddReference({ workflowsRepo, referencesRepo, storagePort }) {
  return async function addReference(workflowId, { buffer, filename, contentType, label }) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
      throw badRequest("REFERENCE_INVALID_TYPE", "References must be PNG or JPEG.");
    }
    if (buffer.length > MAX_BYTES) {
      throw badRequest("REFERENCE_TOO_LARGE", "References must be 20MB or smaller.");
    }

    const existing = await referencesRepo.listByWorkflow(workflowId);
    if (existing.length >= MAX_REFERENCES) {
      throw badRequest("REFERENCES_FULL", `A workflow can have at most ${MAX_REFERENCES} references.`);
    }

    const usedPositions = new Set(existing.map((reference) => reference.position));
    const position = Array.from({ length: MAX_REFERENCES }, (_, index) => index + 1).find((candidate) => !usedPositions.has(candidate));

    const pathname = buildPathname({ workflowId, kind: "references", filename });
    const stored = await storagePort.put({ pathname, buffer, contentType });

    // The References grid draws this in a box at most 256 px tall, while the stored file
    // runs to a 2048 px long edge — so it loads the small derivative and keeps the full
    // upload for what actually reads it (the planner and the edit model). Best effort:
    // a resize failure leaves the thumbnail null and the grid falls back to the original,
    // because a slower tile is not a reason to fail the upload.
    const resized = await resizeToThumbnail(buffer);
    const thumbnail = resized
      ? await storagePort.put({
          pathname: buildPathname({ workflowId, kind: "references", filename: THUMBNAIL_FILENAME }),
          buffer: resized,
          contentType: THUMBNAIL_CONTENT_TYPE,
        })
      : null;

    const reference = await referencesRepo.insert({
      workflowId,
      position,
      pathname: stored.locator,
      thumbnailPathname: thumbnail?.locator ?? null,
      label: label || null,
    });
    return {
      ...reference,
      url: storagePort.url(reference.pathname),
      thumbnailUrl: reference.thumbnailPathname
        ? storagePort.url(reference.thumbnailPathname)
        : null,
    };
  };
}
