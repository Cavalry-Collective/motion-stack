/**
 * POST /settings/tokens/:name/test — the Settings screen's "Test" button
 * (specs/002-wrapper-api/spec.md "Settings").
 *
 * A thin use case on purpose: which URL each provider is probed with is adapter knowledge
 * (../repo/rest-token-tests.js), and whether that adapter is the real one or the stub is a
 * composition-root decision (src/container.js).
 */
export function makeTestToken({ tokenTestPort }) {
  return async function testToken(name) {
    return tokenTestPort.test(name);
  };
}
