// Pure, stateless helpers — no I/O, no framework (apps/lora-studio/api/CLAUDE.md "Folder layout").

/**
 * Resolves a possibly-relative URL against the app's public origin. The storage port's
 * `url()` returns an absolute CDN URL under vercel-blob but a relative `/internal/v1/files/…`
 * path under local-dir; a worker only ever gets an https URL it can fetch
 * (apps/lora-studio/workers/CONTRACTS.md "Files in"), so every outbound URL goes through here.
 *
 * @param {string} baseUrl APP_BASE_URL
 * @param {string} value
 */
export function absoluteUrl(baseUrl, value) {
  return new URL(value, baseUrl).toString();
}
