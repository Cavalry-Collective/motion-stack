/**
 * Shrinks an image in the browser before it is uploaded.
 *
 * Two reasons, and the second is what makes it necessary rather than nice:
 *
 *   · Nothing downstream reads more than this. Training runs at 1024 and aspect bucketing
 *     never asks for a side longer than about 1536, so the backend stores at most
 *     MAX_DIMENSION either way (dataset/domain/uploads.js `MAX_STORED_DIMENSION`).
 *   · The deployed backend runs as a serverless function, and the platform rejects a
 *     request body over ~4.5 MB before any of our code sees it — with a plain-text
 *     FUNCTION_PAYLOAD_TOO_LARGE page, not the app's error envelope. A phone photo is
 *     routinely larger than that, so sending the original is how a perfectly ordinary
 *     picture failed with a message nobody could act on. A 12 MP photo at this ceiling
 *     lands around a megabyte.
 *
 * Anything already within the ceiling is returned untouched: re-encoding a file that
 * needs no resize would only cost it quality. So is anything this can't decode, or that
 * re-encodes larger than it arrived — the upload is the caller's to make either way.
 */

/** Mirrors the backend's `MAX_STORED_DIMENSION`, which is what it would resize to anyway. */
export const MAX_UPLOAD_DIMENSION = 2048;

/** High enough that the re-encode is invisible at training resolution. Ignored for PNG. */
const RE_ENCODE_QUALITY = 0.92;

/**
 * The pixel size to draw at, or null when the image is already small enough.
 * Split out from the canvas work so the rule is testable without a real one.
 */
export function scaledSize(
  width: number,
  height: number,
  max = MAX_UPLOAD_DIMENSION,
): { width: number; height: number } | null {
  const longestSide = Math.max(width, height);
  if (longestSide <= max || longestSide === 0) return null;

  const scale = max / longestSide;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export async function downscaleForUpload(file: File, max = MAX_UPLOAD_DIMENSION): Promise<File> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }

  const size = scaledSize(bitmap.width, bitmap.height, max);
  if (!size) {
    bitmap.close();
    return file;
  }

  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    return file;
  }
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, file.type, RE_ENCODE_QUALITY),
  );
  if (!blob || blob.size >= file.size) return file;

  return new File([blob], file.name, { type: file.type, lastModified: file.lastModified });
}
