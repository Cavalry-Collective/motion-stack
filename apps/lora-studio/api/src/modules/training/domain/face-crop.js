// Pure rules for the face crop a character LoRA trains on beside each reference photo —
// no I/O (apps/lora-studio/api/CLAUDE.md "Domain"). Gemini reports where the face is; this
// module owns the prompt, the answer's shape and the crop it turns into, including the
// crop used when no face is found.

/** Structured-output schema for Gemini (title doubles as the fixture lookup key). */
export const FACE_BOX_SCHEMA = {
  title: "FaceBox",
  type: "object",
  properties: {
    found: { type: "boolean" },
    ymin: { type: "number" },
    xmin: { type: "number" },
    ymax: { type: "number" },
    xmax: { type: "number" },
  },
  required: ["found"],
};

export const FACE_BOX_PROMPT = `Find the main person's face in the attached PHOTO.
Return its bounding box as ymin, xmin, ymax, xmax, each from 0 to 1000 relative to the image height and width.
The box covers forehead to chin and ear to ear.
If no face is visible, return found: false.
Return JSON only.`;

/** The crop is this many times the face's longer side, so it holds the head and some neck. */
export const FACE_CROP_SCALE = 2;

/** A box smaller than this share of the image, on either side, is noise rather than a face. */
const MIN_FACE_SHARE = 0.02;

/** Without a face, the crop is this share of the shorter side, centred across and high up. */
const FALLBACK_SIDE_SHARE = 0.6;
const FALLBACK_CENTRE_HEIGHT = 0.3;

/**
 * The face box in pixels, or null when the answer names no usable face.
 *
 * @param {{ width: number, height: number, answer: Record<string, unknown> | null }} input
 */
export function faceBoxInPixels({ width, height, answer }) {
  if (!answer?.found) return null;
  const [ymin, xmin, ymax, xmax] = ["ymin", "xmin", "ymax", "xmax"].map((key) => Number(answer[key]));
  const inRange = (value) => Number.isFinite(value) && value >= 0 && value <= 1000;
  if (![ymin, xmin, ymax, xmax].every(inRange) || ymin >= ymax || xmin >= xmax) return null;
  if ((ymax - ymin) / 1000 < MIN_FACE_SHARE || (xmax - xmin) / 1000 < MIN_FACE_SHARE) return null;
  return {
    left: (xmin / 1000) * width,
    top: (ymin / 1000) * height,
    width: ((xmax - xmin) / 1000) * width,
    height: ((ymax - ymin) / 1000) * height,
  };
}

/**
 * The square to crop: twice the face's longer side around its centre, kept inside the
 * photo. With no face, a square of 60% of the shorter side, centred across the photo and
 * a third of the way down, where a portrait's face usually sits.
 *
 * @param {{ width: number, height: number, face: { left: number, top: number, width: number, height: number } | null }} input
 * @returns {{ left: number, top: number, width: number, height: number, detected: boolean }}
 */
export function faceCropBox({ width, height, face }) {
  const shorter = Math.min(width, height);
  const side = Math.max(1, Math.min(shorter, Math.round(face ? Math.max(face.width, face.height) * FACE_CROP_SCALE : shorter * FALLBACK_SIDE_SHARE)));
  const centreX = face ? face.left + face.width / 2 : width / 2;
  const centreY = face ? face.top + face.height / 2 : height * FALLBACK_CENTRE_HEIGHT;
  const clamp = (value, limit) => Math.min(Math.max(0, Math.round(value)), limit - side);
  return {
    left: clamp(centreX - side / 2, width),
    top: clamp(centreY - side / 2, height),
    width: side,
    height: side,
    detected: Boolean(face),
  };
}
