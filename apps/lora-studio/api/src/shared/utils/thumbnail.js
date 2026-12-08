import sharp from "sharp";

/**
 * The grid-sized derivative every image the app stores gets, so a tile loads a small file
 * instead of the full-resolution original. Shared rather than per-module because three
 * upload/generation paths now produce one — a generated version
 * (modules/dataset/service/generate-item-thumbnail.js), an uploaded dataset item
 * (modules/dataset/service/upload-items.js) and a reference
 * (modules/workflows/service/add-reference.js) — and a thumbnail that differs by which
 * path made it would be a difference nobody chose.
 */

// Long enough that a tile still looks sharp on a wide monitor, small enough that the
// point of the feature holds: originals are stored at up to MAX_STORED_DIMENSION (2048),
// so this is a real reduction on every path.
export const THUMBNAIL_MAX_DIMENSION = 480;
export const THUMBNAIL_CONTENT_TYPE = "image/webp";

/** The filename `buildPathname` is given for a thumbnail, so the shape is one decision. */
export const THUMBNAIL_FILENAME = "thumb.webp";

/**
 * Resizes to a THUMBNAIL_MAX_DIMENSION long edge, never enlarging a smaller image.
 *
 * Returns null instead of throwing when sharp cannot read the bytes: every caller treats
 * the thumbnail as best-effort, because losing the fast preview must never cost the
 * upload or the delivered image it was made from.
 *
 * @param {Buffer} buffer
 * @returns {Promise<Buffer | null>}
 */
export async function resizeToThumbnail(buffer) {
  try {
    return await sharp(buffer)
      .resize({
        width: THUMBNAIL_MAX_DIMENSION,
        height: THUMBNAIL_MAX_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    return null;
  }
}
