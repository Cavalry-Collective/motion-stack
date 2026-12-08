import { downscaleForUpload } from "../wizard/downscale-image";

/** The prompt writer only needs to see the pose and setting, so a small copy is enough. */
const REFERENCE_MAX_DIMENSION = 1024;

export type ReferenceImage = { data: string; contentType: string; previewUrl: string };

/**
 * A reference photo for the prompt writer: shrunk in the browser so the request stays
 * well under the serverless body limit, then base64-encoded for the JSON body.
 */
export async function readReferenceImage(file: File): Promise<ReferenceImage> {
  const small = await downscaleForUpload(file, REFERENCE_MAX_DIMENSION);
  const previewUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the image."));
    reader.readAsDataURL(small);
  });
  return { data: previewUrl.slice(previewUrl.indexOf(",") + 1), contentType: small.type, previewUrl };
}
