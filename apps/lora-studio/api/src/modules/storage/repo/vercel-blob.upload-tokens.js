import { handleUpload } from "@vercel/blob/client";

import { badGateway } from "../../../shared/utils/errors.js";
import {
  GENERATE_CLIENT_TOKEN_EVENT,
  MAX_UPLOAD_BYTES,
  UPLOAD_TOKEN_TTL_MS,
} from "../domain/upload-token-port.js";

// The production UploadTokenPort adapter (../domain/upload-token-port.js). `handleUpload`
// is the SDK's own server half of the client-upload protocol — it validates the event,
// applies the options below, and signs the token with the store's read/write token. It is
// pure crypto, so this never leaves the process.
//
// `request` is only read by the SDK's `blob.upload-completed` branch (signature check)
// and to derive a callback URL; we take neither path — a worker reports its pathnames in
// the job output, so there is nothing for Blob to call back about. The SDK still requires
// the argument, hence the placeholder below.
const UNUSED_REQUEST = { url: "/internal/v1/blob/token", headers: {} };

/** @param {{ env: { BLOB_READ_WRITE_TOKEN: string } }} deps */
export function makeVercelBlobUploadTokens({ env }) {
  return {
    async mint({ pathname, multipart }) {
      try {
        const result = await handleUpload({
          token: env.BLOB_READ_WRITE_TOKEN,
          request: UNUSED_REQUEST,
          body: {
            type: GENERATE_CLIENT_TOKEN_EVENT,
            payload: { pathname, clientPayload: null, multipart },
          },
          onBeforeGenerateToken: async () => ({
            // The worker already decided the pathname and echoes it back in its output;
            // a random suffix would make that echo a lie (apps/lora-studio/workers/CONTRACTS.md).
            addRandomSuffix: false,
            allowOverwrite: true,
            maximumSizeInBytes: MAX_UPLOAD_BYTES,
            validUntil: Date.now() + UPLOAD_TOKEN_TTL_MS,
          }),
        });
        return result.clientToken;
      } catch (cause) {
        throw badGateway(
          "UPLOAD_TOKEN_MINT_FAILED",
          `A Vercel Blob client token could not be minted: ${cause.message}`,
        );
      }
    },
  };
}
