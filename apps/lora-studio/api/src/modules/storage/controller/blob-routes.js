import { blobMpuHeadersSchema, blobPathnameQuerySchema } from "../dtos/blob.dtos.js";

// A single PUT carries a whole file up to blob.py's MULTIPART_THRESHOLD_BYTES (100 MB);
// above that it splits into 8 MiB parts. So the limit has to clear 100 MB, not 8 MiB,
// with a little headroom — anything bigger arrives multipart by construction.
export const BLOB_BODY_LIMIT_BYTES = 128 * 1024 * 1024;

/**
 * This backend's mount of the Vercel Blob client-upload protocol, for deployments with no
 * Blob store (../service/receive-blob-upload.js; apps/lora-studio/workers/CONTRACTS.md "`api_url` — where
 * the protocol is spoken"). Two routes, because that is all
 * apps/lora-studio/workers/common/lorastudio_common/blob.py calls:
 *
 *     PUT  /internal/v1/blob/?pathname=…      body = file bytes
 *     POST /internal/v1/blob/mpu?pathname=…   x-mpu-action: create|upload|complete
 *
 * Both are in the session guard's allowlist (shared/aspects/auth.js): the caller is a
 * session-less GPU worker, authorised instead by the bearer token this backend minted for
 * its job (shared/utils/local-blob-token.js), checked by the use case behind them.
 */
export function blobRoutes({ receiveBlobUpload }) {
  return async function routes(app) {
    // Bodies here are opaque bytes — a .safetensors part, a PNG, or (on `complete`) a
    // JSON parts list a worker sends as `application/json`. One raw parser for every
    // content type, including the missing one requests sends with a file body, keeps that
    // from being three code paths. Content-type parsers are encapsulated per plugin, so
    // this replaces nothing outside these two routes.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: BLOB_BODY_LIMIT_BYTES },
      (_request, body, done) => done(null, body),
    );

    const options = { bodyLimit: BLOB_BODY_LIMIT_BYTES };

    app.put("/blob/", options, async (request) =>
      receiveBlobUpload.put({
        authorization: request.headers.authorization,
        pathname: blobPathnameQuerySchema.parse(request.query).pathname,
        contentType: contentTypeOf(request),
        body: request.body,
      }),
    );

    app.post("/blob/mpu", options, async (request) => {
      const headers = blobMpuHeadersSchema.parse(request.headers);
      return receiveBlobUpload.mpu({
        authorization: request.headers.authorization,
        pathname: blobPathnameQuerySchema.parse(request.query).pathname,
        contentType: contentTypeOf(request),
        action: headers["x-mpu-action"],
        uploadId: headers["x-mpu-upload-id"],
        partNumber: headers["x-mpu-part-number"],
        body: request.body,
      });
    });
  };
}

/**
 * The protocol carries the stored object's type in `x-content-type`; the request's own
 * `content-type` describes the transport and is not what the file should be served as.
 *
 * @param {import('fastify').FastifyRequest} request
 */
function contentTypeOf(request) {
  const declared = request.headers["x-content-type"];
  return typeof declared === "string" && declared ? declared : "application/octet-stream";
}
