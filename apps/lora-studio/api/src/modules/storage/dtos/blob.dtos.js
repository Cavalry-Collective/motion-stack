import { z } from "zod";

// The edge contract of this backend's Vercel Blob protocol mount
// (../controller/blob-routes.js). The caller is
// apps/lora-studio/workers/common/lorastudio_common/blob.py, so the shapes here are its, not ours.

// `?pathname=<urlencoded>` on both the single PUT and every mpu call. The ceiling is the
// store's own, mirrored by blob.py's MAX_PATHNAME_LENGTH and by the token route's DTO.
export const blobPathnameQuerySchema = z.object({
  pathname: z.string().min(1).max(950),
});

// `x-mpu-action` selects the step; the rest ride along from the create reply.
export const blobMpuHeadersSchema = z.object({
  "x-mpu-action": z.enum(["create", "upload", "complete"]),
  "x-mpu-upload-id": z.string().min(1).optional(),
  "x-mpu-part-number": z.coerce.number().int().positive().optional(),
});
