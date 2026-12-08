// Where the outward adapters (storage, Gemini) decide production vs stubbed
// (add-ons/test-mode/README.md; specs/002-wrapper-api/spec.md "test-mode"). Bound at
// boot, in the composition root, rather than per request: this pack's Awilix
// registrations resolve once when routes are registered
// (stacks/vercel-csr/backend.md "Composition"), and a deployment either is or isn't a
// test-mode environment — TEST_MODE_SIGNAL being configured at all is what flips the
// whole instance's outward adapters to their stubs, same as `node --test` always does
// for NODE_ENV=test. Per-request gating (the add-on's general per-request philosophy)
// still applies to the request-shaped affordances layered on top, such as the test-user
// picker, when that is built.
//
// @param {{ NODE_ENV: string, TEST_MODE_SIGNAL?: string }} env
export function isTestMode(env) {
  return env.NODE_ENV === "test" || Boolean(env.TEST_MODE_SIGNAL);
}
