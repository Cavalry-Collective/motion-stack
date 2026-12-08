/**
 * The local-dir storage adapter (used whenever `BLOB_READ_WRITE_TOKEN` is unset —
 * every local/test-mode run) answers with a path on the *backend's* `/internal/v1`
 * scope, not something the browser can fetch directly. The Vercel Blob adapter
 * answers with an already-absolute public URL and needs no rewriting. Only the
 * former shape starts with this prefix, so the rewrite is safe to apply
 * unconditionally to whichever URL comes back
 * (apps/lora-studio/api/src/modules/storage/repo/{local-dir,vercel-blob}.storage.js).
 */
const BACKEND_INTERNAL_PREFIX = "/internal/v1";

export function toBrowserFileUrl(url: string): string {
  return url.startsWith(`${BACKEND_INTERNAL_PREFIX}/`)
    ? `/api${url.slice(BACKEND_INTERNAL_PREFIX.length)}`
    : url;
}
