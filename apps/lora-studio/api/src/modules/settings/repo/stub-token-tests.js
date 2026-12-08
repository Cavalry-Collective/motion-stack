import { badRequest } from "../../../shared/utils/errors.js";
import { missingTokenResult, TESTABLE } from "../domain/token-tests.js";

// The test-mode TokenTestPort adapter (../domain/token-tests.js): no network, no account,
// no spend (specs/002-wrapper-api/spec.md "test-mode").
//
// It still answers honestly about *our own* state — a provider with no saved token comes
// back `ok: false`, exactly as the real adapter would — so the Settings screen's two
// outcomes are both reachable locally without a real key
// (add-ons/test-mode/README.md "Stub the side effect, don't skip the flow").

/**
 * @param {{ settingsRepo: { find: () => Promise<{ tokensEncrypted: Record<string, object> } | null> } }} deps
 */
export function makeStubTokenTests({ settingsRepo }) {
  return {
    async test(name) {
      if (!TESTABLE.includes(name)) {
        throw badRequest("TOKEN_NOT_TESTABLE", `There is no test for "${name}".`);
      }

      const settings = await settingsRepo.find();
      const present = Boolean(settings?.tokensEncrypted?.[name]);

      return present
        ? { ok: true, detail: `test-mode: ${name} token accepted without calling out.` }
        : missingTokenResult(name);
    },
  };
}
