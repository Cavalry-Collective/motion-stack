import sharp from "sharp";

/**
 * The two image operations likeness work needs beyond a thumbnail: cutting a region out of
 * a photo, and shrinking a render before it is sent to a judge. Each returns null instead
 * of throwing when sharp cannot read the bytes, so every caller decides what a bad image
 * costs it.
 */

/**
 * @param {Buffer} buffer
 * @returns {Promise<{ width: number, height: number } | null>}
 */
export async function readImageSize(buffer) {
  try {
    const { width, height } = await sharp(buffer).rotate().toBuffer({ resolveWithObject: true }).then(({ info }) => info);
    return width && height ? { width, height } : null;
  } catch {
    return null;
  }
}

/**
 * Cuts the region out of the image, upright, as a PNG.
 *
 * @param {Buffer} buffer
 * @param {{ left: number, top: number, width: number, height: number }} region
 * @returns {Promise<Buffer | null>}
 */
export async function cropToPng(buffer, region) {
  try {
    const upright = await sharp(buffer).rotate().toBuffer();
    return await sharp(upright).extract(region).png().toBuffer();
  } catch {
    return null;
  }
}

/**
 * Shrinks to a `maxDimension` long edge as a JPEG, never enlarging.
 *
 * @param {Buffer} buffer
 * @param {number} maxDimension
 * @returns {Promise<Buffer | null>}
 */
export async function downscaleToJpeg(buffer, maxDimension) {
  try {
    return await sharp(buffer)
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  }
}
