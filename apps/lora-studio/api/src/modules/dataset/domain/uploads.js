// What the app accepts as an uploaded dataset image. Pure constants — the controller
// enforces the byte cap at the multipart edge and the use case enforces all three
// (../service/upload-items.js), so both rings read the same numbers.

export const ALLOWED_UPLOAD_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp"];

/**
 * A phone or camera photo of a person lands well under this; a raw export or a burst
 * frame does not. Capping here keeps a single request bounded and gives the user a
 * limit they can act on, instead of a request that dies somewhere in the upload.
 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** The same number in the unit the message and the UI say it in. */
export const MAX_UPLOAD_MEGABYTES = MAX_UPLOAD_BYTES / (1024 * 1024);

/**
 * Longest side of the image as stored. Training runs at 1024
 * (../../training/domain/training-params.js `resolution`), and aspect-ratio bucketing at
 * that pixel budget never asks for a side longer than about 1536 — so 2048 keeps every
 * bucket at full detail while a 12 MP camera file stops costing four times the bytes any
 * step of the pipeline reads.
 */
export const MAX_STORED_DIMENSION = 2048;
