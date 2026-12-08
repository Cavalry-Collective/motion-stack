import { createHash, randomUUID } from "node:crypto";

import { badRequest, notFound, unauthorized } from "../../../shared/utils/errors.js";
import {
  deriveBlobUploadKey,
  pathnameWithinPrefix,
  readBlobUploadToken,
} from "../../../shared/utils/local-blob-token.js";
import { MAX_UPLOAD_BYTES } from "../domain/upload-token-port.js";

// A local deployment runs a handful of GPU jobs at a time, and each job uploads its files
// serially (blob.py `_multipart_upload`), so more than this many open at once means
// abandoned ones are piling up. The oldest is dropped rather than growing without bound.
const MAX_OPEN_UPLOADS = 8;

/**
 * The backend half of the Vercel Blob client-upload protocol, for deployments that have
 * no Blob store (../repo/local-dir.upload-tokens.js). It answers the same two calls
 * apps/lora-studio/workers/common/lorastudio_common/blob.py makes against vercel.com — a single PUT, and
 * the `x-mpu-action` create/upload/complete trio above 100 MB — and writes the bytes
 * through the storage port, so a worker driving a tunnelled local backend behaves exactly
 * as it does in production (apps/lora-studio/workers/CONTRACTS.md "`api_url` — where the protocol is
 * spoken").
 *
 * Only what blob.py actually sends and reads is implemented; this is not a Blob emulator.
 *
 * Multipart parts are held in memory keyed by `uploadId`, not staged on disk: the storage
 * port takes a whole Buffer anyway, so `complete` would have to assemble one regardless,
 * and this way a dropped run leaves no files behind to sweep up. `MAX_UPLOAD_BYTES` caps
 * what one upload can accumulate, and `MAX_OPEN_UPLOADS` caps how many a worker that dies
 * mid-run can leave behind — an upload nobody completes is otherwise held until restart.
 */
export function makeReceiveBlobUpload({ env, storagePort, uploadTokenPort }) {
  const key = deriveBlobUploadKey(env.SESSION_SECRET);
  /** @type {Map<string, { pathname: string, contentType: string, bytes: number, parts: Map<number, Buffer> }>} */
  const staged = new Map();

  /**
   * `mintJobToken` is the local-dir adapter's marker (../domain/upload-token-port.js): a
   * deployment with a real Blob store never signs a token this route could verify, so the
   * mount is simply not there — the same way the files route answers for the adapter that
   * cannot serve it (../controller/routes.js).
   *
   * @param {unknown} authorization
   * @param {unknown} pathname
   */
  function authorise(authorization, pathname) {
    if (typeof uploadTokenPort.mintJobToken !== "function") {
      throw notFound("BLOB_API_NOT_ENABLED", "That endpoint was not found.");
    }

    const presented = /^Bearer\s+(.+)$/i.exec(String(authorization ?? ""))?.[1];
    const claims = readBlobUploadToken(key, presented);
    if (!claims) {
      throw unauthorized("UPLOAD_NOT_AUTHORISED", "This upload is not authorised.");
    }
    if (typeof pathname !== "string" || !pathnameWithinPrefix(claims.prefix, pathname)) {
      throw badRequest(
        "UPLOAD_PATHNAME_NOT_ALLOWED",
        "That pathname is outside this job's upload prefix.",
      );
    }
    return claims;
  }

  /**
   * The reply @vercel/blob returns from a completed write. blob.py ignores it on the
   * single-PUT path, but returning the real shape keeps this an honest stand-in — and the
   * URL is the one a browser can actually load back.
   *
   * @param {{ locator: string }} stored
   * @param {string} pathname
   * @param {string} contentType
   */
  function blobResult(stored, pathname, contentType) {
    const url = storagePort.url(stored.locator, { signed: true });
    return { url, downloadUrl: url, pathname, contentType, contentDisposition: "inline" };
  }

  /** @param {Buffer | undefined} body */
  function bodyBytes(body) {
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw badRequest("UPLOAD_BODY_EMPTY", "That upload had no body.");
    }
    return body;
  }

  /** PUT /internal/v1/blob/?pathname=… — the whole file in one request. */
  async function put({ authorization, pathname, contentType, body }) {
    authorise(authorization, pathname);
    const buffer = bodyBytes(body);
    const stored = await storagePort.put({ pathname, buffer, contentType });
    return blobResult(stored, pathname, contentType);
  }

  /** POST /internal/v1/blob/mpu?pathname=… — `x-mpu-action` selects the step. */
  async function mpu({ authorization, pathname, contentType, action, uploadId, partNumber, body }) {
    authorise(authorization, pathname);

    if (action === "create") {
      const id = randomUUID();
      // Map iterates in insertion order, so the first key is the longest-open upload.
      if (staged.size >= MAX_OPEN_UPLOADS) staged.delete(staged.keys().next().value);
      staged.set(id, { pathname, contentType, bytes: 0, parts: new Map() });
      // blob.py reads exactly these two and echoes `key` back as `x-mpu-key`.
      return { key: pathname, uploadId: id };
    }

    const upload = staged.get(String(uploadId));
    if (!upload || upload.pathname !== pathname) {
      throw badRequest("UPLOAD_NOT_STARTED", "That multipart upload is not open.");
    }

    if (action === "upload") {
      if (!Number.isInteger(partNumber) || partNumber < 1) {
        throw badRequest("UPLOAD_PART_INVALID", "That part number is not valid.");
      }
      const buffer = bodyBytes(body);
      if (upload.bytes + buffer.length > MAX_UPLOAD_BYTES) {
        staged.delete(String(uploadId));
        throw badRequest("UPLOAD_TOO_LARGE", "That upload is larger than this deployment allows.");
      }
      upload.bytes += buffer.length - (upload.parts.get(partNumber)?.length ?? 0);
      upload.parts.set(partNumber, buffer);
      // Blob's etags are opaque to the client — blob.py only stores them and hands them
      // back on complete — so a content hash both satisfies that and lets complete check
      // it is reassembling the bytes it was given.
      return { etag: createHash("md5").update(buffer).digest("hex") };
    }

    if (action === "complete") {
      staged.delete(String(uploadId));
      const parts = completedParts(body);
      const ordered = parts.map(({ partNumber: number, etag }) => {
        const part = upload.parts.get(number);
        if (!part || createHash("md5").update(part).digest("hex") !== etag) {
          throw badRequest("UPLOAD_PART_MISSING", `Part ${number} was never uploaded.`);
        }
        return part;
      });
      const stored = await storagePort.put({
        pathname,
        buffer: Buffer.concat(ordered),
        contentType: upload.contentType,
      });
      return blobResult(stored, pathname, upload.contentType);
    }

    throw badRequest("UPLOAD_ACTION_UNKNOWN", `x-mpu-action "${action}" is not supported.`);
  }

  return { put, mpu };
}

/**
 * The complete body blob.py sends: `[{partNumber, etag}, …]`, ascending. It arrives as a
 * Buffer because this route parses every content type as raw bytes
 * (../controller/blob-routes.js) — one parser, so the upload path never has to care what
 * `content-type` a worker happened to send.
 *
 * @param {Buffer | undefined} body
 */
function completedParts(body) {
  let parsed;
  try {
    parsed = JSON.parse(bodyText(body));
  } catch {
    parsed = null;
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw badRequest("UPLOAD_PARTS_INVALID", "That multipart completion listed no parts.");
  }
  return parsed
    .map((part) => ({ partNumber: Number(part?.partNumber), etag: String(part?.etag ?? "") }))
    .sort((left, right) => left.partNumber - right.partNumber);
}

/** @param {Buffer | undefined} body */
function bodyText(body) {
  return Buffer.isBuffer(body) ? body.toString("utf8") : "";
}
