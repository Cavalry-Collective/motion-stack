// The token-test port and its pure rules (apps/lora-studio/api/CLAUDE.md "Dependency rule").
// Settings → "Test" answers one shape for every provider: `{ ok, detail }`, plus a
// `reason` when it did not pass, so the client words the outcome in the reader's
// language instead of showing the provider's status code (see unreachableResult).
//
// @typedef {Object} TokenTestPort
// @property {(name: string) => Promise<{ ok: boolean, detail: string, reason?: string }>} test
//   Never throws for a *credential* problem — a bad token is a result (`ok: false`) with a
//   readable reason, not an error the user has to decode. It throws only when the request
//   itself could not be made.

/**
 * A test result never quotes the response body: an upstream error can contain the token
 * that was sent, and nothing may echo a secret back (apps/lora-studio/api/CLAUDE.md "Security
 * baseline").
 *
 * @param {{ status: number, provider: string, okDetail: string }} input
 */
export function describeProbe({ status, provider, okDetail }) {
  if (status >= 200 && status < 300) return { ok: true, detail: okDetail };
  if (status === 401 || status === 403) {
    return { ok: false, reason: "rejected", detail: `${provider} rejected the token (HTTP ${status}).` };
  }
  if (status === 404) {
    return { ok: false, reason: "unexpected", detail: `${provider} answered 404 — check the id this test probes.` };
  }
  return { ok: false, reason: "unexpected", detail: `${provider} answered HTTP ${status}.` };
}

/**
 * `reason` says why a test did not pass. Only `rejected` says anything about the key itself; the
 * others mean the test could not reach a verdict, and the user must not be told to
 * replace a key that may be fine.
 *   rejected    the provider refused the key (401/403)
 *   unreachable the provider could not be reached at all
 *   unexpected  the provider answered, but with a status that is no verdict on the key
 *   missing     no key is saved, so there was nothing to test
 *
 * @param {string} provider
 * @param {Error} cause
 */
export function unreachableResult(provider, cause) {
  return { ok: false, reason: "unreachable", detail: `${provider} could not be reached: ${cause.message}` };
}

/** @param {string} provider */
export function missingTokenResult(provider) {
  return { ok: false, reason: "missing", detail: `No ${provider} token is saved yet.` };
}

/** The names Settings can test — the same list the tokens themselves use. */
export const TESTABLE = ["runpod", "gemini", "xai", "civitai", "tensorart"];
