import { notFound } from "../../../shared/utils/errors.js";
import { envPlaintext, toSettingsView } from "../domain/settings.js";
import { isTestMode } from "../../../shared/utils/runtime-mode.js";

export function makeGetSettings({ settingsRepo, tokenCipher, env }) {
  return async function getSettings() {
    const settings = await settingsRepo.find();
    if (!settings) throw notFound("SETTINGS_NOT_FOUND", "Settings have not been initialised.");

    return toSettingsView(settings, tokenCipher.decrypt, envPlaintext(env), { stubbed: isTestMode(env) });
  };
}
