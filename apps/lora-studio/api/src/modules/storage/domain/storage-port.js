// The storage port (apps/lora-studio/api/CLAUDE.md "Dependency rule" — an inner ring names the
// contract, an outer ring supplies it). Every upload route goes through this port
// instead of naming Blob or the filesystem directly (specs/002-wrapper-api/spec.md
// "chunk B scope").
//
// @typedef {Object} StoredObject
// @property {string} locator Opaque value persisted in the owning row (a `pathname`
//   column). What it actually contains is adapter-specific — a Blob URL for
//   vercel-blob, a relative path for local-dir — callers never parse it, only pass it
//   back to `remove`/`url`.
// @property {string} url A URL the browser can load directly.
//
// @typedef {Object} StoragePort
// @property {(input: { pathname: string, buffer: Buffer, contentType: string }) => Promise<StoredObject>} put
//   `pathname` is the desired logical key (e.g. `workflows/<id>/references/1-face.png`);
//   the adapter may embellish it (a random suffix) but the returned `locator` is always
//   what round-trips through `remove`/`url`.
// @property {(locator: string) => Promise<void>} remove Idempotent — removing a locator
//   that no longer exists is not an error.
// @property {(prefix: string) => Promise<void>} removeFolder Removes every object whose
//   pathname starts with `prefix`, including ones a worker uploaded that no row names.
//   Idempotent, like `remove`.
// @property {(locator: string, options?: { signed?: boolean }) => string} url
//   Synchronous: reconstructs a loadable URL from a previously-stored locator without
//   another network/disk round trip. `signed: true` is for a session-less caller (a
//   RunPod worker, an external publish destination) — the local-dir adapter appends an
//   HMAC `sig` over the pathname and resolves against APP_BASE_URL
//   (repo/local-dir.storage.js); vercel-blob's URLs are already public and ignore the
//   option.
// @property {(locator: string) => Promise<{ buffer: Buffer, contentType: string } | null>} read
//   Reads stored bytes back into the process — null when the object is gone. Needed by
//   the dataset-zip builder, which reassembles item images into one archive
//   (modules/training/service/build-dataset-zip.js), and by the local adapter's own
//   file-serving route.

/**
 * Builds the logical pathname a reference or dataset item is stored under. Kept as a
 * pure domain helper so pathname shape is a rule the two adapters, and any future
 * caller, all agree on rather than each inventing its own.
 *
 * @param {{ workflowId: string, kind: "references" | "items" | "uploads", filename: string }} input
 */
export function buildPathname({ workflowId, kind, filename }) {
  const safeFilename = filename.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return `workflows/${workflowId}/${kind}/${Date.now()}-${safeFilename}`;
}

/**
 * Every object a workflow owns sits under this prefix: references, uploads, generated
 * items, dataset zips, training runs and test renders, whether the backend or a worker
 * stored it. Deleting the folder is what leaves nothing behind.
 *
 * @param {string} workflowId
 */
export function workflowFolder(workflowId) {
  return `workflows/${workflowId}/`;
}
