import { badRequest, notFound } from "../../../shared/utils/errors.js";
import { withRecommendedDefaults } from "../domain/recommended-defaults.js";
import { envPlaintext, mergeSection, mergeTokens, saveEveryProblems, toSettingsView } from "../domain/settings.js";
import { isTestMode } from "../../../shared/utils/runtime-mode.js";

export function makeUpdateSettings({ settingsRepo, tokenCipher, env }) {
  return async function updateSettings(patch) {
    const settings = await settingsRepo.find();
    if (!settings) throw notFound("SETTINGS_NOT_FOUND", "Settings have not been initialised.");

    const defaults = patch.defaults ? mergeSection(settings.defaults, patch.defaults) : null;
    if (defaults) {
      const problems = saveEveryProblems(withRecommendedDefaults(defaults), Object.keys(patch.defaults));
      if (problems.length > 0) throw badRequest("VALIDATION_FAILED", "save_every must not exceed epochs.", problems);
    }

    const updated = await settingsRepo.update({
      tokensEncrypted: patch.tokens
        ? mergeTokens(settings.tokensEncrypted, patch.tokens, tokenCipher.encrypt)
        : null,
      endpoints: patch.endpoints ? mergeSection(settings.endpoints, patch.endpoints) : null,
      defaults,
    });

    return toSettingsView(updated, tokenCipher.decrypt, envPlaintext(env), { stubbed: isTestMode(env) });
  };
}
