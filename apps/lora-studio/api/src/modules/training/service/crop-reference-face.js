import { cropToPng, readImageSize } from "../../../shared/utils/image-crop.js";
import { FACE_BOX_PROMPT, FACE_BOX_SCHEMA, faceBoxInPixels, faceCropBox } from "../domain/face-crop.js";

/**
 * Cuts the face out of one reference photo for the training dataset
 * (../domain/face-crop.js). Gemini's fast tier says where the face is. When it cannot
 * answer, or finds no face, the crop falls back to the upper centre of the photo, so a
 * judge outage never stops training.
 *
 * Answers null only when the photo itself cannot be read, and the run then trains without
 * that face crop.
 */
export function makeCropReferenceFace({ geminiPort }) {
  return async function cropReferenceFace(photo) {
    const size = await readImageSize(photo.buffer);
    if (!size) return null;
    let answer = null;
    try {
      answer = await geminiPort.generateJson(FACE_BOX_PROMPT, FACE_BOX_SCHEMA, {
        images: [{ key: "PHOTO", buffer: photo.buffer, contentType: photo.contentType }],
        tier: "fast",
      });
    } catch {
      answer = null;
    }
    const box = faceCropBox({ ...size, face: faceBoxInPixels({ ...size, answer }) });
    const buffer = await cropToPng(photo.buffer, { left: box.left, top: box.top, width: box.width, height: box.height });
    return buffer ? { buffer, detected: box.detected } : null;
  };
}
