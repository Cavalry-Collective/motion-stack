import { del, list, put } from "@vercel/blob";

import { badGateway } from "../../../shared/utils/errors.js";

// The production StoragePort adapter (../domain/storage-port.js). A thin wrapper over
// the Vercel Blob server SDK (specs/002-wrapper-api/spec.md "chunk B scope").
//
// Two shapes of locator reach this adapter, and `url()` has to answer for both:
//   - what this adapter itself stored — the absolute public URL `put` handed back;
//   - what a *worker* stored — a bare pathname, because job outputs carry pathnames only
//     (apps/lora-studio/workers/CONTRACTS.md "Files out"), and those pathnames are written verbatim onto
//     item versions, run files, and preview renders by the webhook.
// Treating the second kind as a URL is what makes a Blob deployment hand the browser a
// relative path and a worker an app-origin 404, so a bare pathname is resolved against
// the store's own public host here.

// The URL the SDK itself constructs for a pathname
// (@vercel/blob `constructBlobUrl`); the store id is the fourth `_`-separated segment of
// the read/write token (`parseStoreIdFromReadWriteToken`), and is not otherwise exposed.
const BLOB_PUBLIC_HOST_SUFFIX = "public.blob.vercel-storage.com";

/** @param {string} token */
function storeIdFrom(token) {
  const storeId = String(token ?? "").split("_")[3];
  if (!storeId) {
    throw badGateway(
      "BLOB_TOKEN_MALFORMED",
      "BLOB_READ_WRITE_TOKEN is not a Vercel Blob read/write token, so no store id could be read from it.",
    );
  }
  return storeId;
}

/** @param {{ env: { BLOB_READ_WRITE_TOKEN: string }, fetchImpl?: typeof fetch }} deps */
export function makeVercelBlobStorage({ env, fetchImpl = fetch }) {
  const token = env.BLOB_READ_WRITE_TOKEN;
  const publicBaseUrl = `https://${storeIdFrom(token)}.${BLOB_PUBLIC_HOST_SUFFIX}`;

  /** @param {string} locator */
  function url(locator) {
    if (/^https?:\/\//i.test(locator)) return locator;
    return `${publicBaseUrl}/${String(locator).replace(/^\/+/, "")}`;
  }

  return {
    async put({ pathname, buffer, contentType }) {
      const result = await put(pathname, buffer, {
        access: "public",
        contentType,
        // Re-uploads to the same logical pathname (e.g. re-generating a slot) must not
        // collide with the still-referenced previous object.
        addRandomSuffix: true,
        token,
      });
      return { locator: result.url, url: result.url };
    },

    async remove(locator) {
      // `del` takes a URL or a pathname, so either locator shape works unchanged.
      await del(locator, { token });
    },

    async removeFolder(prefix) {
      let cursor;
      do {
        const page = await list({ prefix, cursor, limit: 1000, token });
        if (page.blobs.length > 0) await del(page.blobs.map((blob) => blob.url), { token });
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
    },

    url,

    /**
     * Whether an object is stored, without downloading it. A 404 is "no"; anything else
     * that is not a success is an unclear outcome, never a "no".
     *
     * @param {string} locator
     */
    async exists(locator) {
      const response = await fetchImpl(url(locator), { method: "HEAD" });
      if (response.status === 404) return false;
      if (!response.ok) {
        throw badGateway("BLOB_READ_FAILED", `Blob responded with ${response.status} for a stored object.`);
      }
      return true;
    },

    /**
     * Blob objects are stored with `access: "public"`, so reading one back is a plain GET
     * of the same URL the browser loads — the server SDK has no download helper. A 404
     * means the object is gone (null); anything else is an unclear outcome and must not
     * be reported as an empty file (apps/lora-studio/api/CLAUDE.md "Unclear outcomes").
     *
     * @param {string} locator
     */
    async read(locator) {
      const response = await fetchImpl(url(locator));
      if (response.status === 404) return null;
      if (!response.ok) {
        throw badGateway(
          "BLOB_READ_FAILED",
          `Blob responded with ${response.status} for a stored object.`,
        );
      }
      return {
        buffer: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
      };
    },
  };
}
